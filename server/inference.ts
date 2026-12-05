import { HttpError, type Bindings } from './types';

const rates = {
  'gpt-5.4-nano': {input:200, output:1250},
  'gpt-5.4-mini': {input:750, output:4500},
} as const; // integer nanodollars per token at standard prices (uncached).
export type Purpose = 'translation' | 'extraction';
export type Model = keyof typeof rates;
export const defaultModel: Model = 'gpt-5.4-nano';
export function inferenceDay(env: Bindings, purpose: Purpose) {
  return [env.PUBLIC_ORIGIN, purpose, new Date().toISOString().slice(0,10)] as const;
}
export async function countRun(env: Bindings, purpose: Purpose) {
  await env.DB.prepare(`INSERT INTO inference_days(environment,purpose,day,runs) VALUES(?,?,?,1)
    ON CONFLICT(environment,purpose,day) DO UPDATE SET runs=runs+1`).bind(...inferenceDay(env,purpose)).run();
}
type Completion = {status?:string; usage?:{input_tokens:number;output_tokens:number};
  output?:{type:string;content?:{type:string;text?:string}[]}[]};
export async function infer(env: Bindings, purpose: Purpose, instructions: string, input: string,
  outputLimit: number, format?:object, evaluationModel?:Model, beforeSend?:()=>Promise<void>) {
  if (!env.OPENAI_API_KEY) throw new HttpError(503,'INFERENCE_UNAVAILABLE','Inference is unavailable.');
  const model = evaluationModel ?? env.OPENAI_MODEL ?? defaultModel;
  if (!Object.hasOwn(rates,model)) throw new HttpError(503,'MODEL_UNAVAILABLE','Unpriced inference model.');
  const price = rates[model as Model];
  const amount = Number(purpose === 'extraction' ? env.EXTRACTION_DAILY_USD ?? 1 : env.TRANSLATION_DAILY_USD ?? 0.04);
  const cap = Math.floor(amount*1e9);
  if (!Number.isSafeInteger(cap) || cap<=0) throw new HttpError(429,'INFERENCE_LIMIT','No inference budget.');
  const payload = JSON.stringify({model,instructions,input,max_output_tokens:outputLimit,store:false,
    reasoning:{effort:'none'},...(format ? {text:{format}} : {})});
  const reservation = (new TextEncoder().encode(payload).length+1024)*price.input + outputLimit*price.output;
  const day = inferenceDay(env,purpose);
  const where = ' WHERE environment=? AND purpose=? AND day=?';
  await env.DB.prepare('INSERT OR IGNORE INTO inference_days(environment,purpose,day) VALUES(?,?,?)').bind(...day).run();
  const held = await env.DB.prepare('UPDATE inference_days SET attempts=attempts+1, reserved_nusd=reserved_nusd+?,charged_nusd=charged_nusd+?,unknown_usage=unknown_usage+1'+where+
    ' AND charged_nusd+?<=? AND (?<>\'translation\' OR attempts<100)').bind(reservation,reservation,...day,reservation,cap,purpose).run();
  if (!held.meta.changes) {
    await env.DB.prepare('UPDATE inference_days SET skipped=skipped+1'+where).bind(...day).run();
    throw new HttpError(429,'INFERENCE_LIMIT','Daily inference limit reached.');
  }
  let usage:Completion['usage'];
  let success=false;
  try {
    await beforeSend?.();
    const response=await fetch('https://api.openai.com/v1/responses',{method:'POST',redirect:'manual',
      headers:{Authorization:'Bearer '+env.OPENAI_API_KEY,'Content-Type':'application/json'},body:payload,signal:AbortSignal.timeout(45000)});
    if (!response.ok) throw new Error('Provider unavailable');
    const completion=await response.json<Completion>();
    const u=completion.usage;
    if (u && Number.isSafeInteger(u.input_tokens) && Number.isSafeInteger(u.output_tokens) && u.input_tokens>=0 && u.output_tokens>=0) usage=u;
    const value=completion.output?.filter(x=>x.type==='message').flatMap(x=>x.content??[]).filter(x=>x.type==='output_text').map(x=>x.text).join('').trim();
    if (completion.status!=='completed' || !value) throw new Error('Incomplete response');
    success=true;
    return value;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(503,'INFERENCE_UNAVAILABLE','A complete response was unavailable.');
  } finally {
    const actual=usage ? usage.input_tokens*price.input + usage.output_tokens*price.output : 0;
    await env.DB.prepare(`UPDATE inference_days SET successes=successes+?, failures=failures+?,unknown_usage=unknown_usage-?,
      estimated_nusd=estimated_nusd+?, charged_nusd=charged_nusd+?,input_tokens=input_tokens+?,output_tokens=output_tokens+?`+where)
      .bind(Number(success),Number(!success),Number(Boolean(usage)),actual,usage?actual-reservation:0,usage?.input_tokens??0,usage?.output_tokens??0,...day).run();
  }
}
