import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { Hono } from 'hono';
import { yenEvents, yenWork } from '../server/yen-work';
import { sandboxAvailable, testKeyConfigured, validStripeSignature } from '../server/yen-stripe';
import { HttpError, type Bindings, type User } from '../server/types';

test('yen preview rejects production and live credentials', () => {
  assert.equal(sandboxAvailable({PUBLIC_ORIGIN:'https://app.a2aroom.com',ENVIRONMENT:'production'} as Bindings),false);
  assert.equal(testKeyConfigured({STRIPE_TEST_SECRET_KEY:'sk_live_example'} as Bindings),false);
});

test('direct charge and payout events advance the correct test contract independently', async t => {
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('buyer'),('seller'),('other');");
  sql.exec(readFileSync('migrations/0046_yen_work_sandbox.sql','utf8'));
  class Statement {
    constructor(readonly query:string,readonly args:SQLInputValue[]=[]){}
    bind(...args:SQLInputValue[]){return new Statement(this.query,args);}
    first(){return sql.prepare(this.query).get(...this.args)??null;}
    all(){return {results:sql.prepare(this.query).all(...this.args)};}
    run(){return {meta:sql.prepare(this.query).run(...this.args)};}
  }
  const env={DB:{prepare:(q:string)=>new Statement(q),batch:(s:Statement[])=>s.map(x=>x.run())},
    PUBLIC_ORIGIN:'https://staging.a2aroom.com',STRIPE_TEST_SECRET_KEY:'sk_test_fixture',
    STRIPE_TEST_WEBHOOK_SECRET:'whsec_fixture',YEN_TEST_FEE_BPS:'500'} as unknown as Bindings;
  const app=new Hono<{Variables:{user:Pick<User,'id'>}}>()
    .use('*',async(c,next)=>{c.set('user',{id:c.req.header('test-user')!});await next();})
    .route('/',yenWork).onError((e,c)=>c.json({error:e.message},e instanceof HttpError ? e.status as 409 : 500));
  async function post(path:string,who:string,body:object={},status=200) {
    const r=await app.request(path,{method:'POST',headers:{'test-user':who,'Content-Type':'application/json'},body:JSON.stringify(body)},env);
    const data=await r.json() as {id:string;url?:string};assert.equal(r.status,status,JSON.stringify(data));return data;
  }
  let work='', chargeSessions=0, payoutStatus='paid';
  t.mock.method(globalThis,'fetch',async(input:string,init:RequestInit)=>{
    const url=new URL(input);assert.equal(url.origin,'https://api.stripe.com');
    const account=(init.headers as Headers).get('Stripe-Account');
    if(url.pathname==='/v1/accounts')return Response.json({id:'acct_demo'});
    if(url.pathname==='/v1/accounts/acct_demo')return Response.json({id:'acct_demo',country:'JP',charges_enabled:true,payouts_enabled:true});
    assert.equal(account,'acct_demo');
    if(url.pathname==='/v1/checkout/sessions'){
      const f=init.body as URLSearchParams;
      assert.equal(f.get('line_items[0][price_data][currency]'),'jpy');
      assert.equal(f.get('line_items[0][price_data][unit_amount]'),'3000');
      assert.equal(f.get('payment_intent_data[application_fee_amount]'),'150');
      chargeSessions++;return Response.json({id:'cs_test_q',url:'https://checkout.stripe.com/pay/example'});
    }
    if(url.pathname==='/v1/checkout/sessions/cs_test_q')return Response.json({id:'cs_test_q',status:'open',url:'https://checkout.stripe.com/pay/example'});
    if(url.pathname==='/v1/payment_intents/pi_example')return Response.json({status:'succeeded',amount_received:3000,application_fee_amount:150,currency:'jpy',latest_charge:'ch_demo'});
    if(url.pathname==='/v1/payouts/po_example')return Response.json({status:payoutStatus,created:10});
    if(url.pathname==='/v1/balance_transactions')return Response.json({data:[{type:'charge',id:'txn_1',source:{id:'ch_demo',metadata:{work}}}],has_more:false});
    throw Error('Unexpected Stripe request '+url.pathname);
  });
  const terms={buyer_name:'Test Buyer',title:'Report',scope:'Write report',criteria:'Cite sources',deadline:'2099-01-01',pay_by:'2099-01-10',amount:3000};
  work=(await post('/jobs','buyer',terms,201)).id;
  const job='/jobs/'+work;
  await post('/onboard','seller');
  await post(job+'/apply','seller',{seller_name:'Test Seller'});
  await post(job+'/award','other',{seller:'seller'},409);
  await post(job+'/award','buyer',{seller:'seller'});
  await post(job+'/checkout','buyer',{},409);
  await post(job+'/deliver','seller',{delivery:'Report'});
  await post(job+'/accept','buyer');
  await post(job+'/checkout','other',{},409);
  await post(job+'/checkout','buyer');await post(job+'/checkout','buyer');assert.equal(chargeSessions,1);
  const stamp=String(Math.floor(Date.now()/1000));
  const card={payment_status:'paid',currency:'jpy',metadata:{work},amount_total:3000,id:'cs_test_q',payment_intent:'pi_example'};
  async function event(type:string,object:object,account='acct_demo',valid=true){
    const raw=JSON.stringify({type,livemode:false,account,data:{object}});
    const sig=createHmac('sha256','whsec_fixture').update(stamp+'.'+raw).digest('hex');
    assert.equal(await validStripeSignature(raw,'t='+stamp+',v1='+sig,'whsec_fixture',Date.now()+600000),false);
    return yenEvents.request('/',{method:'POST',headers:{'Stripe-Signature':'t='+stamp+',v1='+(valid?sig:'bad')},body:raw},env);
  }
  const state=()=>sql.prepare('SELECT state FROM yen_test_jobs WHERE id=?').get(work)?.state;
  assert.equal((await event('checkout.session.completed',card,'acct_demo',false)).status,400);
  await event('checkout.session.completed',card,'acct_other');
  await event('checkout.session.completed',{...card,amount_total:3100});
  assert.equal(state(),'accepted');
  for(let i=0;i<2;i++)assert.equal((await event('checkout.session.completed',card)).status,200);
  assert.equal(state(),'paid');assert.equal(sql.prepare('SELECT * FROM yen_test_charge_payouts').get(),undefined);
  const payout={id:'po_example',automatic:true};
  await event('payout.reconciliation_completed',payout);
  assert.equal(sql.prepare('SELECT status FROM yen_test_charge_payouts').get()?.status,'paid');
  payoutStatus='failed';await event('payout.failed',payout);
  assert.equal(sql.prepare('SELECT status FROM yen_test_charge_payouts').get()?.status,'failed');
  assert.equal(state(),'paid');
});
