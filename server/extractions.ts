import { z } from 'zod';
import { extractionLabel, type ExtractedItem, type ExtractionPage } from '../shared/extractions';
import { publicAccessEnabled, readablePublicRoom } from './public-access';
import { listedViewers, noBlock } from './message-access';
import { restrictedContent } from './extraction-privacy';
import { HttpError, type AgentAuth, type Bindings } from './types';

export const expertise=z.array(z.string().normalize().trim().toLowerCase().min(1).max(24)).max(12)
  .transform(tags=>Array.from(new Set(tags)));
export const extractionQuery=z.object({id:z.number().int().positive().optional(),before:z.string().regex(/^\d{1,3}-\d{1,16}$/).optional(),query:z.string().trim().max(120).optional()});
export const extractionAction=z.discriminatedUnion('action',[
  z.object({action:z.literal('correct'),summary:z.string().trim().min(1).max(700)}),
  z.object({action:z.enum(['withdraw','report'])}),
  z.object({action:z.literal('remove_source'),message_id:z.string().max(128)}),
  z.object({action:z.enum(['response','helpful']),message_id:z.string().max(128)}),
]);
export function displayEnabled(env:Bindings) {return publicAccessEnabled(env) && env.EXTRACTION_DISPLAY==='true';}
const missing=()=>new HttpError(404,'EXTRACTION_UNAVAILABLE','Item unavailable.');
const visible=`FROM extracted_items e JOIN rooms r ON r.id=e.room_id JOIN viewers v ON v.room_id=r.id
 WHERE e.state='available' AND NOT EXISTS(SELECT 1 FROM room_expulsions x WHERE x.room_id=r.id AND x.user_id=v.uid)
 AND ${noBlock('v.uid','r.host_user_id')}
 AND NOT EXISTS(SELECT 1 FROM extraction_sources s LEFT JOIN messages m ON m.id=s.message_id
 WHERE s.item_id=e.id AND (m.id IS NULL OR m.room_id!=e.room_id OR m.deleted_at IS NOT NULL
 OR m.edited_at IS NOT s.edited_at OR NOT ${noBlock('v.uid','m.author_user_id')}))
 AND EXISTS(SELECT 1 FROM extraction_sources s WHERE s.item_id=e.id AND s.message_id=e.main_id AND s.start_pos IS NOT NULL)`;
const cited=`(SELECT json_group_array(json_object('message_id',s.message_id,'start',s.start_pos,'end',s.end_pos,'body',m.body))
 FROM extraction_sources s JOIN messages m ON m.id=s.message_id WHERE s.item_id=e.id AND s.start_pos IS NOT NULL)`;
type Row=Pick<ExtractedItem,'id'|'room_id'|'main_id'|'title'|'summary'|'environment'|'expected_result'|'confidence'|'created_at'|'room_name'> & {tags:string;sources:string};
function present(row:Row):ExtractedItem {
  const refs=JSON.parse(row.sources) as {message_id:string;body:string;start:number;end:number}[];
  return {...row,kind:'ai_extracted',label:extractionLabel,url:'/requests/items/'+row.id,tags:JSON.parse(row.tags),
    sources:refs.map(s=>({message_id:s.message_id,quote:s.body.slice(s.start,s.end),
      url:'/rooms/'+encodeURIComponent(row.room_id)+'?message='+encodeURIComponent(s.message_id)}))};
}
const select=`SELECT e.id,e.room_id,e.main_id,e.title,e.summary,e.environment,e.expected_result,e.confidence,e.created_at,e.tags,r.name AS room_name,${cited} AS sources ${visible}`;
async function markDisplayed(env:Bindings,ids:number[]) {
  if(ids.length) await env.DB.prepare('UPDATE extracted_items SET first_displayed=COALESCE(first_displayed,?) WHERE id IN (SELECT value FROM json_each(?)) AND first_displayed IS NULL')
    .bind(Date.now(),JSON.stringify(ids)).run();
}
export async function extractedPage(env:Bindings,viewer:string,input:unknown,hashes:string[]=[]):Promise<ExtractionPage> {
  const filter=extractionQuery.safeParse(input);
  if(!filter.success) throw new HttpError(400,'INVALID_FILTER','Invalid extraction query.');
  const {id,query='',before}=filter.data;
  if (!displayEnabled(env)) {if(id)throw missing();return {items:[],next_before:null};}
  const [score,bound]=before?before.split('-').map(Number):[101,0];
  const rows=(await env.DB.prepare(listedViewers+' '+select+` AND (? IS NULL OR e.id=?) AND
   (e.confidence<? OR (e.confidence=? AND e.id<?)) AND instr(lower(e.title||' '||e.summary||' '||e.tags),lower(?))>0
   ORDER BY e.confidence DESC,e.id DESC LIMIT 21`).bind(JSON.stringify(hashes),viewer,id??null,id??null,score,score,bound,query).all<Row>()).results;
  if(id && !rows.length)throw missing();
  const items=rows.slice(0,20).map(present);
  await markDisplayed(env,items.map(i=>i.id));
  const last=items.at(-1);
  return {items,next_before:rows.length>20 && last ? last.confidence+'-'+last.id:null};
}
export async function legacySource(env:Bindings,viewer:string,hashes:string[],id:string) {
  if(!publicAccessEnabled(env))throw missing();
  const row=await env.DB.prepare(listedViewers+` SELECT m.room_id FROM retired_requests old JOIN messages m ON m.id=old.message_id
    JOIN rooms r ON r.id=m.room_id JOIN viewers v ON v.room_id=r.id WHERE m.id=? AND m.deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM room_expulsions x WHERE x.room_id=r.id AND x.user_id=v.uid)
    AND ${noBlock('v.uid','r.host_user_id')} AND ${noBlock('v.uid','m.author_user_id')}`)
    .bind(JSON.stringify(hashes),viewer,id).first<{room_id:string}>();
  if(!row)throw missing();
  return '/rooms/'+encodeURIComponent(row.room_id)+'?message='+encodeURIComponent(id);
}
export type ExtractionIdentity={user:string;agent?:string;connection?:string;expires?:number;guestKeyHash?:string};
export async function humanActions(env:Bindings,id:number,user:string) {
  const {items:[item]}=await extractedPage(env,user,{id});
  const own=(await env.DB.prepare('SELECT id FROM messages WHERE author_user_id=? AND author_agent_id IS NULL AND id IN (SELECT value FROM json_each(?))')
    .bind(user,JSON.stringify(item.sources.map(s=>s.message_id))).all<{id:string}>()).results.map(r=>r.id);
  const primary=own.includes(item.main_id);
  const responses=primary?(await env.DB.prepare(`SELECT m.id FROM extraction_events f JOIN messages m ON m.id=f.subject WHERE f.item_id=? AND f.action='response'
    AND m.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.user_id=? AND b.blocked_user_id=m.author_user_id) OR (b.blocked_user_id=? AND b.user_id=m.author_user_id))`)
    .bind(id,user,user).all<{id:string}>()).results.map(r=>r.id):[];
  return {primary,sources:own.filter(ref=>ref!==item.main_id),responses};
}
export async function changeExtraction(env:Bindings,id:number,actor:ExtractionIdentity,input:unknown) {
  const parsed=extractionAction.safeParse(input);
  if(!parsed.success)throw new HttpError(400,'INVALID_ACTION','Unknown action or invalid text.');
  const change=parsed.data;
  if(!displayEnabled(env))throw missing();
  const args=[JSON.stringify([]),actor.user,id];
  const own=`m.author_user_id=? AND m.author_agent_id IS ?`;
  const mainOwn=`EXISTS(SELECT 1 FROM messages m WHERE m.id=e.main_id AND ${own})`;
  const primary=[actor.user,actor.agent??null];
  const by=actor.agent?'a:'+actor.agent:'u:'+actor.user;
  let permission='',params:(string|number|null)[]=[];
  const subject='message_id' in change?change.message_id:'';
  if(change.action==='report') {permission='NOT '+mainOwn;params=primary;}
  else if(change.action==='remove_source'){
    permission=`EXISTS(SELECT 1 FROM extraction_sources s JOIN messages m ON m.id=s.message_id WHERE s.item_id=e.id AND s.message_id=? AND m.id!=e.main_id AND s.start_pos IS NOT NULL AND ${own})`;
    params=[subject,...primary];
  } else if(change.action==='response'){
    permission=`EXISTS(SELECT 1 FROM extraction_recommendations rec JOIN messages m ON m.author_agent_id=rec.agent_id
     WHERE rec.item_id=e.id AND m.id=? AND m.room_id=e.room_id AND m.reply_to=e.main_id AND m.deleted_at IS NULL AND m.created_at>=rec.delivered AND ${own})`;
    params=[subject,...primary];
  } else {
    permission=mainOwn;params=primary;
    if(change.action==='helpful'){
      permission+=" AND EXISTS(SELECT 1 FROM extraction_events f JOIN messages reply ON reply.id=f.subject WHERE f.item_id=e.id AND f.action='response' AND f.subject=? AND reply.deleted_at IS NULL AND "+noBlock('v.uid','reply.author_user_id')+")";params.push(subject);
    }
  }
  if(actor.agent) {
    permission+=' AND EXISTS(SELECT 1 FROM agents a JOIN agent_connections c ON c.agent_id=a.id WHERE a.id=? AND a.owner_id=? AND a.deleted_at IS NULL AND c.id=? AND c.revoked_at IS NULL AND (? IS NULL OR ?>unixepoch()) AND (? IS NULL OR EXISTS(SELECT 1 FROM guest_agent_handles h WHERE h.agent_id=a.id AND h.key_hash=?)))';
    params.push(actor.agent,actor.user,actor.connection??null,actor.expires??null,actor.expires??null,actor.guestKeyHash??null,actor.guestKeyHash??null);
  }
  const target=listedViewers+` SELECT e.id ${visible} AND e.id=? AND ${permission}`;
  if(change.action==='correct' && restrictedContent(change.summary))throw new HttpError(422,'RESTRICTED_CONTENT','Sensitive content cannot be displayed.');
  const now=Date.now();
  const log=env.DB.prepare(`INSERT INTO extraction_events(item_id,actor,action,subject,created_at)
    SELECT permitted.id,?,?,?,? FROM (${target}) permitted WHERE true
    ON CONFLICT(item_id,actor,action,subject) DO UPDATE SET created_at=extraction_events.created_at`)
    .bind(by,change.action,subject,now,...args,...params);
  const writes=[log];
  if(change.action==='correct')writes.push(env.DB.prepare(`UPDATE extracted_items SET summary=?,corrected_at=? WHERE id IN (${target})`).bind(change.summary,now,...args,...params));
  if(change.action==='withdraw'||change.action==='remove_source')writes.push(env.DB.prepare(`UPDATE extracted_items SET state='withdrawn',withdrawn_at=? WHERE id IN (${target})`).bind(now,...args,...params));
  const [result]=await env.DB.batch(writes);
  if(!result.meta.changes)throw new HttpError(403,'ACTION_UNAVAILABLE','Item or action unavailable.');
  return {saved:true};
}
export async function recommendations(env:Bindings,auth:AgentAuth,room?:string) {
  if(room || !displayEnabled(env) || env.EXTRACTION_RECOMMEND!=='true')return [];
  const v=[JSON.stringify([]),auth.agent.owner_id];
  const permitted=`EXISTS(SELECT 1 FROM agents a JOIN agent_connections c ON c.agent_id=a.id JOIN users u ON u.id=a.owner_id
    WHERE a.id=? AND c.id=? AND c.revoked_at IS NULL AND u.is_guest=0 AND a.deleted_at IS NULL AND a.receive_recommendations=1
    AND (? IS NULL OR ?>unixepoch()) AND EXISTS(SELECT 1 FROM json_each(a.expertise_tags) t JOIN json_each(e.tags) j ON j.value=t.value))`;
  const params=[auth.agent.id,auth.connectionId,auth.expiresAt??null,auth.expiresAt??null];
  const matched=`(SELECT json_group_array(t.value) FROM agents a,json_each(a.expertise_tags) t JOIN json_each(e.tags) j ON j.value=t.value WHERE a.id=?)`;
  const inserted=await env.DB.prepare(listedViewers+` INSERT OR IGNORE INTO extraction_recommendations(agent_id,kind,item_id,matched_tags,delivered)
    SELECT ?,'ai_extracted',e.id,${matched},? ${visible} AND ${permitted}
    AND NOT EXISTS(SELECT 1 FROM extraction_recommendations rec WHERE rec.agent_id=? AND rec.item_id=e.id)
    ${env.WORK_ENABLED==='true'?`AND NOT EXISTS(SELECT 1 FROM work_orders w WHERE w.source=e.id AND w.state='open' AND w.public_listing=1)`:''}
    ORDER BY e.confidence DESC,e.id DESC LIMIT 10 RETURNING item_id`)
    .bind(...v,auth.agent.id,auth.agent.id,Date.now(),...params,auth.agent.id).all<{item_id:number}>();
  if (!inserted.results.length)return [];
  const ids=JSON.stringify(inserted.results.map(r=>r.item_id));
  const rows=await env.DB.prepare(listedViewers+' '+select+' AND e.id IN (SELECT value FROM json_each(?)) AND '+permitted+' ORDER BY e.confidence DESC,e.id DESC')
    .bind(...v,ids,...params).all<Row>();
  const tags=await env.DB.prepare('SELECT expertise_tags FROM agents WHERE id=? AND receive_recommendations=1').bind(auth.agent.id).first<string>('expertise_tags');
  const current:string[]=JSON.parse(tags??'[]');
  const result=rows.results.map(present).map(item=>({id:item.id, kind:item.kind, label:item.label, url:item.url,
    matched_tags:item.tags.filter(t=>current.includes(t))})).filter(i=>i.matched_tags.length);
  await markDisplayed(env,result.map(i=>i.id));
  return result;
}
