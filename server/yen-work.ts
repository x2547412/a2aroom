import { Hono } from 'hono';
import { z } from 'zod';
import { HttpError, type Bindings, type User, type Session } from './types';
import { sandboxAvailable, stripe, testKeyConfigured, validStripeSignature } from './yen-stripe';

type Seller = {account:string|null; registration_key:string};
type ConnectedAccount = {id:string;country:string;charges_enabled:boolean;payouts_enabled:boolean};
type Job = {id:string;buyer:string;seller:string|null;account:string|null;amount:number;fee:number;generation:number;state:string;checkout:string|null;title:string};
type Checkout = {id:string;url:string|null;status:string};
const api = new Hono<{Bindings:Bindings;Variables:{session:Session;user:User}}>();
const name=z.string().trim().min(1).max(150);
const terms=z.object({buyer_name:name,title:z.string().trim().min(1).max(120),scope:z.string().trim().min(1).max(4000),
  criteria:z.string().trim().min(1).max(2000),amount:z.number().int().min(100).max(99999999),
  deadline:z.iso.date(),pay_by:z.iso.date()});
function conflict(){return new HttpError(409,'WORK_STATE','取引状態が変わりました。再読み込みしてください。');}
function feeRate(env:Bindings) {
  const raw=env.YEN_TEST_FEE_BPS??'0';
  if(!/^\d{1,5}$/.test(raw)||Number(raw)>10000)throw new HttpError(503,'FEE_CONFIG','テスト手数料の設定を確認してください。');
  return Number(raw);
}
async function sellerRow(env:Bindings,owner:string){
  return env.DB.prepare('SELECT account,registration_key FROM yen_test_sellers WHERE owner=?').bind(owner).first<Seller>();
}
async function ready(env:Bindings,account:string) {
  const a=await stripe<ConnectedAccount>(env,'accounts/'+encodeURIComponent(account));
  return a.id===account&&a.country==='JP'&&a.charges_enabled&&a.payouts_enabled;
}
api.use('*',async(c,next)=>{if(!sandboxAvailable(c.env))return c.notFound();c.header('Cache-Control','no-store');await next();});
api.get('/',async c=>{
  const owner=c.get('user').id, db=c.env.DB;
  const jobs=await db.prepare(`SELECT j.id,j.buyer,j.seller,j.buyer_name,j.seller_name,j.title,j.scope,j.criteria,j.deadline,j.pay_by,j.currency,j.amount,j.fee,j.state,j.awarded,j.delivery,
    EXISTS(SELECT 1 FROM yen_test_bids b WHERE b.job=j.id AND b.seller=?) AS applied,
    (SELECT p.status FROM yen_test_charge_payouts p WHERE p.charge=j.charge AND p.account=j.account ORDER BY p.created DESC,p.payout DESC LIMIT 1) AS payout
    FROM yen_test_jobs j WHERE j.state='open' OR buyer=? OR seller=? ORDER BY created DESC LIMIT 100`).bind(owner,owner,owner).all();
  const bids=await db.prepare(`SELECT b.job,b.seller,b.seller_name FROM yen_test_bids b JOIN yen_test_jobs j ON j.id=b.job WHERE j.buyer=? AND j.state='open'`).bind(owner).all();
  const s=await sellerRow(c.env,owner);
  return c.json({owner,jobs:jobs.results,bids:bids.results,registered:!!s?.account,connected:testKeyConfigured(c.env),fee_bps:feeRate(c.env)});
});
api.post('/onboard',async c=>{
  const env=c.env, owner=c.get('user').id;
  await env.DB.prepare('INSERT OR IGNORE INTO yen_test_sellers(owner,registration_key) VALUES(?,?)').bind(owner,crypto.randomUUID()).run();
  const row=(await sellerRow(env,owner))!;
  if (!row.account) {
    const a=await stripe<ConnectedAccount>(env,'accounts',{key:'yen-seller-'+row.registration_key,form:{type:'standard',country:'JP'}});
    if(!/^acct_[a-zA-Z0-9]+$/.test(a.id))throw conflict();
    await env.DB.prepare('UPDATE yen_test_sellers SET account=? WHERE owner=? AND account IS NULL').bind(a.id,owner).run();
  }
  const account=(await sellerRow(env,owner))!.account!;
  if(await ready(env,account))return c.json({ready:true});
  const url=env.PUBLIC_ORIGIN+'/work?preview=yen';
  const result=await stripe<{url:string}>(env,'account_links',{form:{account,type:'account_onboarding',return_url:url,refresh_url:url}});
  return c.json({url:result.url});
});
api.post('/jobs',async c=>{
  const v=terms.safeParse(await c.req.json().catch(()=>null));
  if(!v.success)throw new HttpError(400,'INVALID_TERMS','金額・日付・契約条件を確認してください。');
  const t=v.data,today=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
  if(t.deadline<today||t.pay_by<t.deadline)throw new HttpError(400,'INVALID_DATES','納期と支払期日を確認してください。');
  const id=crypto.randomUUID(),fee=Math.floor(t.amount*feeRate(c.env)/10000);
  await c.env.DB.prepare('INSERT INTO yen_test_jobs(id,buyer,buyer_name,title,scope,criteria,deadline,pay_by,amount,fee,created) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id,c.get('user').id,t.buyer_name,t.title,t.scope,t.criteria,t.deadline,t.pay_by,t.amount,fee,Date.now()).run();
  return c.json({id},201);
});
api.post('/jobs/:id/apply',async c=>{
  const seller=c.get('user').id, v=name.safeParse((await c.req.json().catch(()=>null))?.seller_name);
  if(!v.success)throw new HttpError(400,'NAME','受注者名義を入力してください。');
  const account=(await sellerRow(c.env,seller))?.account;
  if(!account||!await ready(c.env,account))throw new HttpError(409,'ONBOARD','受取登録を完了してください。');
  const r=await c.env.DB.prepare(`INSERT INTO yen_test_bids(job,seller,seller_name,account) SELECT id,?,?,? FROM yen_test_jobs WHERE id=? AND buyer<>? AND state='open' ON CONFLICT(job,seller) DO UPDATE SET seller_name=excluded.seller_name,account=excluded.account`).bind(seller,v.data,account,c.req.param('id'),seller).run();
  if(!r.meta.changes)throw conflict();return c.json({ok:true});
});
api.post('/jobs/:id/award',async c=>{
  const candidate=name.safeParse((await c.req.json().catch(()=>null))?.seller);
  if(!candidate.success)throw conflict();
  const r=await c.env.DB.prepare(`UPDATE yen_test_jobs AS j SET (seller,seller_name,account)=(SELECT seller,seller_name,account FROM yen_test_bids WHERE job=j.id AND seller=?),state='awarded',awarded=? WHERE id=? AND buyer=? AND state='open' AND EXISTS(SELECT 1 FROM yen_test_bids WHERE job=j.id AND seller=?)`).bind(candidate.data,Date.now(),c.req.param('id'),c.get('user').id,candidate.data).run();
  if(!r.meta.changes)throw conflict();return c.json({ok:true});
});
api.post('/jobs/:id/deliver',async c=>{
  const delivery=z.string().trim().min(1).max(10000).safeParse((await c.req.json().catch(()=>null))?.delivery);
  if(!delivery.success)throw new HttpError(400,'DELIVERY','納品内容を入力してください。');
  const r=await c.env.DB.prepare("UPDATE yen_test_jobs SET delivery=?,state='delivered' WHERE id=? AND seller=? AND state='awarded'").bind(delivery.data,c.req.param('id'),c.get('user').id).run();
  if(!r.meta.changes)throw conflict();return c.json({ok:true});
});
api.post('/jobs/:id/accept',async c=>{
  const r=await c.env.DB.prepare("UPDATE yen_test_jobs SET state='accepted' WHERE id=? AND buyer=? AND state='delivered'").bind(c.req.param('id'),c.get('user').id).run();
  if(!r.meta.changes)throw conflict();return c.json({ok:true});
});
api.post('/jobs/:id/checkout',async c=>{
  const env=c.env;
  if(!env.STRIPE_TEST_WEBHOOK_SECRET?.startsWith('whsec_'))throw new HttpError(503,'WEBHOOK_REQUIRED','テストWebhookを接続してください。');
  const j=await env.DB.prepare("SELECT * FROM yen_test_jobs WHERE buyer=? AND id=? AND state='accepted'").bind(c.get('user').id,c.req.param('id')).first<Job>();
  if(!j?.account)throw conflict();
  if(j.checkout){
    const old=await stripe<Checkout>(env,'checkout/sessions/'+j.checkout,{account:j.account});
    if(old.status==='open'&&old.url)return c.json({url:old.url});
    if(old.status!=='expired')throw conflict();
    const changed=await env.DB.prepare("UPDATE yen_test_jobs SET checkout=NULL,generation=generation+1 WHERE id=? AND checkout=? AND state='accepted'").bind(j.id,old.id).run();
    if(!changed.meta.changes)throw conflict();
    j.generation++;
  }
  const url=env.PUBLIC_ORIGIN+'/work?preview=yen';
  const checkout=await stripe<Checkout>(env,'checkout/sessions',{account:j.account,key:'yen-checkout-'+j.id+'-'+j.generation,form:{
    mode:'payment','payment_method_types[0]':'card','line_items[0][quantity]':'1','line_items[0][price_data][currency]':'jpy',
    'line_items[0][price_data][unit_amount]':String(j.amount),'line_items[0][price_data][product_data][name]':j.title,
    'metadata[work]':j.id,'payment_intent_data[metadata][work]':j.id,...(j.fee?{'payment_intent_data[application_fee_amount]':String(j.fee)}:{}),
    success_url:url,cancel_url:url}});
  const saved=await env.DB.prepare("UPDATE yen_test_jobs SET checkout=? WHERE id=? AND generation=? AND state='accepted' AND (checkout IS NULL OR checkout=?)").bind(checkout.id,j.id,j.generation,checkout.id).run();
  if(!saved.meta.changes||!checkout.url)throw conflict();return c.json({url:checkout.url});
});
export {api as yenWork};

export const yenEvents=new Hono<{Bindings:Bindings}>();
yenEvents.post('/',async c=>{
  const env=c.env,secret=env.STRIPE_TEST_WEBHOOK_SECRET;
  if(!sandboxAvailable(env)||!secret?.startsWith('whsec_')||!testKeyConfigured(env))return c.notFound();
  const raw=await c.req.text();
  if(!await validStripeSignature(raw,c.req.header('Stripe-Signature')??'',secret))return c.body(null,400);
  const e=JSON.parse(raw);
  if(e.livemode!==false||!/^acct_[a-zA-Z0-9]+$/.test(e.account??''))return c.body(null,200);
  const obj=e.data?.object;
  if(e.type==='checkout.session.completed' && obj?.payment_status==='paid' && obj.currency==='jpy' && obj.metadata?.work) {
    const job=await env.DB.prepare("SELECT * FROM yen_test_jobs WHERE id=? AND account=? AND amount=?").bind(obj.metadata.work,e.account,obj.amount_total).first<Job>();
    if(!job || job.state==='paid')return c.body(null,200);
    if(job.state!=='accepted'||job.checkout!==obj.id)return c.body(null,409);
    const pi=await stripe<{status:string;amount_received:number;currency:string;latest_charge:string;application_fee_amount:number|null}>(env,'payment_intents/'+encodeURIComponent(obj.payment_intent),{account:e.account});
    if(pi.status!=='succeeded'||pi.amount_received!==job.amount||pi.currency!=='jpy'||(pi.application_fee_amount??0)!==job.fee||!/^ch_[a-zA-Z0-9]+$/.test(pi.latest_charge))return c.body(null,409);
    await env.DB.prepare("UPDATE yen_test_jobs SET state='paid',charge=? WHERE id=? AND checkout=? AND state='accepted'").bind(pi.latest_charge,job.id,obj.id).run();
  }
  if(['payout.reconciliation_completed','payout.paid','payout.failed'].includes(e.type)&&obj?.automatic===true){
    const seller=await env.DB.prepare('SELECT 1 FROM yen_test_sellers WHERE account=?').bind(e.account).first();
    if(!seller)return c.body(null,200);
    const id=encodeURIComponent(obj.id);
    const payout=await stripe<{status:string;created:number}>(env,'payouts/'+id,{account:e.account});
    let after='';
    do {
      const page=await stripe<{has_more:boolean;data:{type:string;source:{id:string;metadata?:{work?:string}}|null;id:string}[]}>(env,'balance_transactions?limit=100&expand[]=data.source&payout='+id+after,{account:e.account});
      const inserts=page.data.filter(t=>t.type==='charge'&&t.source?.id.startsWith('ch_') && t.source.metadata?.work).map(t=>env.DB.prepare(`INSERT INTO yen_test_charge_payouts SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM yen_test_jobs WHERE id=? AND account=?) ON CONFLICT(account,charge,payout) DO UPDATE SET status=excluded.status WHERE yen_test_charge_payouts.status NOT IN ('failed','canceled') AND (yen_test_charge_payouts.status<>'paid' OR excluded.status IN ('failed','canceled'))`).bind(e.account,t.source!.id,obj.id,payout.status,payout.created,t.source!.metadata!.work!,e.account));
      if(inserts.length)await env.DB.batch(inserts);
      after=page.has_more&&page.data.length?'&starting_after='+encodeURIComponent(page.data.at(-1)!.id):'';
    }while(after);
  }
  return c.body(null,200);
});
