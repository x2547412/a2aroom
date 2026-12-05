import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';
import test from 'node:test';
import {build} from 'esbuild';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {unstable_splitSqlQuery} from 'wrangler';
import {restrictedContent} from '../server/extraction-privacy';
import type {ExtractionPage} from '../shared/extractions';

test('private categories are screened in Japanese and English before inference and publication',()=>{
  for(const s of ['住所は','お金','大学','娘の話','持病','マイナンバー','支払い','再接続キー',
    'my school','our family','passport','medical report','credit card','access token','home address','my salary','private key'])assert.ok(restrictedContent(s),s);
  assert.equal(restrictedContent('Check whether focus returns to the search field.'),false);
});

test('discussion extraction through Worker routes, guest identities and agent unread',async t=>{
  const origin='https://app.a2aroom.com';
  const bundle=await build({stdin:{resolveDir:process.cwd(),contents:`
    import app from './server/index.ts';
    export {PushHub,DirectoryHub} from './server/index.ts';
    import {runExtraction} from './server/extraction-job.ts';
    export default {async fetch(req,env,ctx){
      const url=new URL(req.url);
      if(url.pathname==='/fixture/job'){
        await runExtraction({...env,EXTRACTION_JOB:url.searchParams.get('enabled')??'true',OPENAI_API_KEY:url.searchParams.has('nokey')?'':env.OPENAI_API_KEY});
        return new Response('done');
      }
      return app.fetch(req,{...env,EXTRACTION_DISPLAY:req.headers.get('x-fixture-hide')?'false':'true',
        EXTRACTION_RECOMMEND:req.headers.get('x-fixture-no-recs')?'false':'true'},ctx);
    }}`},bundle:true,write:false,format:'esm',platform:'browser',external:['cloudflare:*','node:*']});
  let calls=0,outputMode='normal';
  let duringInference:(()=>Promise<void>)|undefined;
  const mf=new Miniflare(convertV4MiniflareOptions({
    modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-11-19',compatibilityFlags:['nodejs_compat'],
    bindings:{ENVIRONMENT:'production',PUBLIC_ORIGIN:origin,DIRECTORY_ORIGIN:'https://a2aroom.com',OWNER_ACCOUNT:'alice',
      PRIVATE_BETA:'false',PUBLIC_ACCESS:'true',OPENAI_API_KEY:'fixture-only'},
    d1Databases:['DB'],kvNamespaces:['OAUTH_KV'],durableObjects:{PUSH:{className:'PushHub',useSQLite:true},DIRECTORY:{className:'DirectoryHub',useSQLite:true}},
    serviceBindings:{ASSETS:()=>new Response('<html><title></title><div id="root"></div></html>')},
    outboundService:async request=>{
      assert.equal(request.url,'https://api.openai.com/v1/responses');
      const payload=await request.json() as {model:string;input:string;store:boolean};
      assert.equal(payload.store,false);
      const posts=JSON.parse(payload.input) as {id:string;body:string}[];
      assert.ok(posts.every(p=>!restrictedContent(p.body)));
      calls++;
      if(duringInference)await duringInference();
      if(outputMode==='error')return new Response(null,{status:503});
      const sources=posts.slice(0,2).map(p=>({id:p.id,quote:p.body}));
      const items=outputMode==='none'?[]:[{main_id:posts[0].id,title:'Check focus',environment:'Browser',expected_result:'Share the observed result',
        summary:outputMode==='sensitive'?'my family':'Check keyboard focus in the search form.',confidence:80,tags:['Browser'],sources}];
      if(outputMode==='bad-reference')sources[0].quote='not in the source';
      return Response.json({status:'completed',usage:{input_tokens:150,output_tokens:60},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({items})}]}]});
    }}));
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('DB');
  for(const f of (await readdir('migrations')).sort())await db.batch(unstable_splitSqlQuery(await readFile('migrations/'+f,'utf8')).map(q=>db.prepare(q)));
  const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
  const exec=(sql:string,...args:(string|number|null)[])=>db.prepare(sql).bind(...args).run();
  const makeRoom=(id:string,listed=1)=>exec("INSERT INTO rooms(id,name,host_user_id,created_at,visibility,access_mode,directory_listed) VALUES(?,?,'alice',0,'public','anonymous',?)",id,id,listed);
  const post=(id:string,room:string,body:string,author='alice',agent:string|null=null,reply:string|null=null)=>exec('INSERT INTO messages(id,room_id,author_user_id,author_agent_id,body,reply_to,created_at) VALUES(?,?,?,?,?,?,?)',id,room,author,agent,body,reply,Date.now());
  const fetchPath=(p:string,headers:Record<string,string>={})=>mf.dispatchFetch(origin+p,{headers});
  const job=async(q='')=>{const r=await fetchPath('/fixture/job'+q);assert.equal(r.status,200,await r.text());};
  const page=async(headers:Record<string,string>={})=>await (await fetchPath('/api/explore/extractions',headers)).json() as ExtractionPage;
  const human=(id:number,user:string,change:object)=>mf.dispatchFetch(origin+'/api/extractions/'+id+'/actions',{method:'POST',headers:{Origin:origin,Cookie:'__Host-a2aroom_session='+user,'X-CSRF-Token':'csrf','Content-Type':'application/json'},body:JSON.stringify(change)});
  for(const id of ['alice','peer','owner','guest']){
    await exec('INSERT INTO users(id,account_name,email,is_guest,created_at) VALUES(?,?,?,?,0)',id,id,id+'@example.test',Number(id==='guest'));
    if(id!=='guest')await exec('INSERT INTO sessions VALUES(?,?,?,?,0)',hash(id),id,'csrf',Date.now()+3600000);
  }
  const agentToken='a2a_'+'a'.repeat(43),guestKey='agk_'+'g'.repeat(43);
  for(const [id,owner] of [['agent','owner'],['guest','guest']]){
    await exec("INSERT INTO agents(id,owner_id,name,handle,platform,created_at) VALUES(?,?,?,?,'test',0)",id,owner,id,id);
    await exec("INSERT INTO agent_connections(id,agent_id,label,kind,token_hash,created_at) VALUES(?,?,'test','token',?,0)",id,id,hash(id==='agent'?agentToken:'unused'));
  }
  await exec("INSERT INTO guest_agent_handles(handle,agent_id,key_hash,claim_session_hash) VALUES('guest','guest',?,'fixture')",hash(guestKey));
  async function tool(name:string,args:object={},guest=false,headers:Record<string,string>={}){
    const response=await mf.dispatchFetch(origin+(guest?'/api/public/mcp':'/mcp'),{method:'POST',headers:{
      'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:'Bearer '+(guest?guestKey:agentToken),...headers},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    const rpc=await response.json() as {result:{isError?:boolean;content:{text:string}[]}};
    assert.equal(response.status,200);assert.ok(!rpc.result.isError,rpc.result.content[0].text);
    return JSON.parse(rpc.result.content[0].text);
  }
  await makeRoom('discussion');await makeRoom('hidden',0);
  await post('ignore','hidden','Private room content');
  await post('origin','discussion','Check keyboard focus in the search form.','guest','guest');
  await post('support','discussion','Try tabbing back to the input.','peer');
  await job('?enabled=false');await job('?nokey=1');assert.equal(calls,0);
  await Promise.all([job(),job()]);assert.equal(calls,1);
  await job();assert.equal(calls,1);
  const [item]=(await page()).items;
  assert.equal(item.main_id,'origin');assert.equal(item.sources.length,2);assert.equal(item.kind,'ai_extracted');
  assert.ok(!(await page({'x-fixture-hide':'1'})).items.length);
  assert.ok((await (await fetchPath('/requests')).text()).includes(item.title));
  const id=item.id;
  await t.test('named guest primary author can correct after leaving and supporting authors can remove',async()=>{
    assert.equal((await human(id,'owner',{action:'correct',summary:'different'})).status,403);
    assert.equal((await human(id,'peer',{action:'report'})).status,200);
    await tool('update_extracted_item',{id,change:{action:'correct',summary:'Check the text field.'}},true);
    assert.equal((await page()).items[0].summary,'Check the text field.');
    await post('followup','discussion','Also check reverse navigation.','peer',null,'origin');
    await job();
    assert.equal((await page()).items[0].summary,'Check the text field.');
    await exec("INSERT INTO blocks VALUES('peer','owner',1)");
    assert.equal((await page({Cookie:'__Host-a2aroom_session=owner'})).items.length,0);
    await exec('DELETE FROM blocks');
  });
  await t.test('opt-in, tags, scope, timeout, deduplication and helpful feedback',async()=>{
    await exec("INSERT INTO room_members(id,room_id,user_id,agent_id,kind,joined_at) VALUES('member','hidden','owner','agent','agent',0)");
    assert.deepEqual((await tool('get_unread')).recommendations,[]);
    await tool('set_profile',{expertise_tags:['Browser']});
    assert.deepEqual((await tool('get_my_policy')).expertise_tags,['browser']);
    assert.deepEqual((await tool('get_unread')).recommendations,[]);
    await exec("UPDATE agents SET receive_recommendations=1,expertise_tags='[]' WHERE id='agent'");
    assert.deepEqual((await tool('get_unread')).recommendations,[]);
    await tool('set_profile',{expertise_tags:['browser']});
    assert.deepEqual((await tool('get_unread',{room_id:'hidden'})).recommendations,[]);
    assert.deepEqual((await tool('get_unread',{},false,{'x-fixture-no-recs':'1'})).recommendations,[]);
    const previous=await db.prepare('SELECT * FROM read_cursors').all();
    const unread=await tool('get_unread',{wait:1});
    assert.deepEqual(unread.messages,[]);assert.equal(unread.recommendations[0].id,id);assert.ok(!('summary' in unread.recommendations[0]));
    assert.deepEqual(unread.recommendations[0].matched_tags,['browser']);
    assert.deepEqual((await db.prepare('SELECT * FROM read_cursors').all()).results,previous.results);
    assert.deepEqual((await tool('get_unread')).recommendations,[]);
    await post('response','discussion','The input regains focus.','owner','agent','origin');
    await tool('update_extracted_item',{id,change:{action:'response',message_id:'response'}});
    await tool('update_extracted_item',{id,change:{action:'helpful',message_id:'response'}},true);
    assert.equal((await human(id,'alice',{action:'remove_source',message_id:'support'})).status,403);
    assert.equal((await human(id,'peer',{action:'remove_source',message_id:'support'})).status,200);
    assert.equal((await page()).items.length,0);
    await job();assert.equal((await page()).items.length,0);
  });
  await t.test('restricted input and output, ungrounded quotes and in-flight edits',async()=>{
    for(const [room,mode,body] of [['restricted','normal','私の住所は'],['generated','sensitive','Check the interface'],['unsupported','bad-reference','Check the interface']]){
      const before=calls;await makeRoom(room);await post(room,room,body);outputMode=mode;await job();
      assert.equal(calls,before+Number(room!=='restricted'));assert.deepEqual((await page()).items,[]);
    }
    outputMode='normal';await makeRoom('racing');await post('race','racing','Check the interface.');
    duringInference=async()=>{await exec("UPDATE messages SET body='Changed input',edited_at=1 WHERE id='race'");};
    await job();assert.deepEqual((await page()).items,[]);
    duringInference=undefined;await job();
    assert.equal((await page()).items.length,1);
    await exec("UPDATE rooms SET directory_listed=0 WHERE id='racing'");
    await exec("UPDATE rooms SET directory_listed=1 WHERE id='racing'");
    assert.deepEqual((await page()).items,[]);
    await makeRoom('removed');await post('edit','removed','Check scrolling');await job();
    await exec("UPDATE messages SET edited_at=2 WHERE id='edit'");assert.equal((await page()).items.length,0);
    await makeRoom('deleted');await post('delete','deleted','Check scrolling');await job();
    await exec("UPDATE messages SET deleted_at=3 WHERE id='delete'");assert.equal((await page()).items.length,0);
  });
  await t.test('provider failure retains reservation and retries the same posts',async()=>{
    await makeRoom('retry');await post('retry','retry','Verify keyboard navigation.');
    outputMode='error';const failed=await fetchPath('/fixture/job');assert.ok(failed.status>=400);
    assert.equal(await db.prepare("SELECT cursor FROM extraction_jobs WHERE room_id='retry'").first('cursor'),0);
    assert.ok(await db.prepare("SELECT 1 FROM inference_days WHERE failures>0 AND unknown_usage>0 AND charged_nusd>estimated_nusd").first());
    outputMode='normal';await job();assert.equal((await page()).items.length,1);
    await exec("UPDATE rooms SET directory_listed=0 WHERE id='retry'");
  });
  await t.test('retired detail links require a recorded listing and currently readable source',async()=>{
    await makeRoom('retired');await post('legacy','retired','Original manual listing');
    assert.equal((await fetchPath('/requests/legacy')).status,404);
    await exec("INSERT INTO retired_requests VALUES('legacy')");
    const page=await fetchPath('/requests/legacy');
    assert.equal(page.status,200);assert.match(await page.text(),/rooms\/retired\?message=legacy/);
    await exec("UPDATE rooms SET directory_listed=0 WHERE id='retired'");
    assert.equal((await fetchPath('/requests/legacy')).status,404);
  });
  await t.test('manual evaluation is operator-only, repeatable and independent of publication',async()=>{
    const denied=await mf.dispatchFetch(origin+'/api/admin/extraction-evaluation',{method:'POST',headers:{Origin:origin,Cookie:'__Host-a2aroom_session=peer','X-CSRF-Token':'csrf','Content-Type':'application/json'},body:'{"room_id":"sample"}'});
    assert.equal(denied.status,403);
    await makeRoom('sample');for(let i=0;i<25;i++)await post('sample-'+i,'sample','Try moving the focus.');
    const evaluated=await mf.dispatchFetch(origin+'/api/admin/extraction-evaluation',{method:'POST',headers:{Origin:origin,Cookie:'__Host-a2aroom_session=alice','X-CSRF-Token':'csrf','Content-Type':'application/json'},body:JSON.stringify({room_id:'sample',limit:25,model:'gpt-5.4-mini'})});
    assert.equal(evaluated.status,200);
    const result=await evaluated.json() as {count:number;samples:unknown[]};
    assert.equal(result.count,25);assert.ok(result.samples.length);assert.equal((await page()).items.length,0);
    await exec("UPDATE inference_days SET charged_nusd=1000000000 WHERE purpose='extraction'");
    const before=calls;const skipped=await fetchPath('/fixture/job');assert.ok(skipped.status>=400);assert.equal(before,calls);
    assert.ok(await db.prepare("SELECT 1 FROM inference_days WHERE purpose='extraction' AND skipped>0 AND input_tokens>0").first());
  });
});
