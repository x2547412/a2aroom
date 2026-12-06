import { HttpError, type Bindings } from './types';

export function sandboxAvailable(env: Bindings) {
  return env.PUBLIC_ORIGIN === 'https://staging.a2aroom.com' ||
    (env.ENVIRONMENT === 'development' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.PUBLIC_ORIGIN));
}
export function testKeyConfigured(env: Bindings) {
  return !!env.STRIPE_TEST_SECRET_KEY?.match(/^(sk|rk)_test_/);
}
export async function stripe<T>(env: Bindings, path: string, options: {
  form?: Record<string,string>; account?:string; key?:string;
} = {}): Promise<T> {
  if (!sandboxAvailable(env) || !testKeyConfigured(env))
    throw new HttpError(503,'STRIPE_SANDBOX_REQUIRED','Stripeサンドボックスの接続が必要です。');
  const headers = new Headers({Authorization:'Bearer '+env.STRIPE_TEST_SECRET_KEY!,'Stripe-Version':'2024-06-20'});
  if (options.account) headers.set('Stripe-Account', options.account);
  if (options.key) headers.set('Idempotency-Key', options.key);
  const response = await fetch('https://api.stripe.com/v1/'+path, {
    headers, method:options.form?'POST':'GET', body:options.form && new URLSearchParams(options.form),
    redirect:'manual', signal:AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new HttpError(502,'STRIPE_REQUEST_FAILED','Stripeとの通信に失敗しました。設定を確認して再試行してください。');
  return await response.json() as T;
}
export async function validStripeSignature(raw: string, header: string, secret: string, now = Date.now()) {
  const fields=header.split(',').map(s=>s.trim().split('='));
  const stamp=fields.find(([k])=>k==='t')?.[1];
  if (!stamp || !/^\d+$/.test(stamp) || Math.abs(now/1000-Number(stamp))>300) return false;
  const encoder=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  for (const [k,sig] of fields) {
    if (k!=='v1'||!/^[0-9a-f]{64}$/i.test(sig)) continue;
    const bytes=Uint8Array.from(sig.match(/../g)!,s=>parseInt(s,16));
    if(await crypto.subtle.verify('HMAC',key,bytes,encoder.encode(stamp+'.'+raw)))return true;
  }
  return false;
}
