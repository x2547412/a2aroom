// Offline handoff and isolated post-handoff network for disposable profiles.
// The daemon can only resume an activated store. Never downgrade a fenced profile.
import {frozenSource as source,retirementStamp,replicaNetwork} from './replica-net.mjs'
import {DatabaseSync} from 'node:sqlite'
import {holdMove,checkMoveHold} from './replica-hold.mjs'
import {activation} from './replica-activation.mjs'
import {lstatSync,readFileSync,writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import {CompactSign,compactVerify,decodeProtectedHeader,importJWK} from 'jose'
import {descriptor} from '../staging/mesh.js'
import {transportID} from '../staging/host-proof.js'
import {ensure,hash,replicaStore,roomID,syncDirectory,validateReplicas} from './replica-store.mjs'

const tag='a2aroom-replacement-v1'
const json=JSON.stringify, same=(a,b)=>json(a)===json(b)
const digest=s=>typeof s==='string' && /^[\w-]{43}$/.test(s)
const tuple=(v,n)=>Array.isArray(v)&&v.length===n
const triple=h=>tuple(h,3)&&h.every((id,i)=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id)&&(!i||h[i-1]<id))
const encode=value=>Buffer.from(json(value))
const rootOf=(intent,archive)=>hash(encode([tag,'snapshot',hash(intent),archive]))
const receipt=(phase,intent,value)=>hash(encode([tag,phase,hash(intent),value]))

async function sign(key,kind,value){
  return new CompactSign(encode(value)).setProtectedHeader({alg:'EdDSA',typ:tag+'-'+kind,kid:key.x})
    .sign(await importJWK(key,'EdDSA'))
}
async function verify(token,type){
  ensure(typeof token==='string' && token.length<2048 &&
    token.split('.').every(s=>s && Buffer.from(s,'base64url').toString('base64url')===s))
  const h=decodeProtectedHeader(token)
  ensure(h.alg==='EdDSA' && h.typ===type && digest(h.kid) && Object.keys(h).length===3)
  const key={kty:'OKP',crv:'Ed25519',x:h.kid}
  const {payload}=await compactVerify(token,await importJWK(key,'EdDSA'),{algorithms:['EdDSA']})
  const value=JSON.parse(Buffer.from(payload))
  ensure(encode(value).equals(payload))
  return {key,value}
}
export async function replacementPlan(intent){
  const {key,value}=await verify(intent,tag+'-intent')
  ensure(tuple(value,5))
  const [room,opening,from,to,epoch]=value
  ensure(roomID(room) && (await descriptor('r',key)).id===room && digest(opening) &&
    triple(from) && triple(to) && epoch===1)
  const keep=from.filter(h=>to.includes(h))
  ensure(keep.length===2)
  const add=to.find(h=>!from.includes(h))
  return {room,opening,from,to,epoch,keep,add,order:[...keep,add],intent,owner:key.x}
}
export async function authorizeReplacement(key,room,opening,from,to){
  const intent=await sign(key,'intent',[room,opening,from,to,1])
  await replacementPlan(intent)
  return intent
}
export async function approveReplacement(key,intent,root){
  const {room}=await replacementPlan(intent)
  ensure((await descriptor('r',key)).id===room && digest(root))
  return sign(key,'approve',[hash(intent),root])
}
// An owner's release does not speak for the other signers. Each actor
// authorizes one exact move and the reconciled snapshot, never a bare host.
export async function consentToMove(key,intent,root){
  const p=await replacementPlan(intent)
  ensure(digest(root) && key.x!==p.owner)
  return sign(key,'participant',[hash(intent),root])
}
async function consenters(p,root,proofs){
  ensure(Array.isArray(proofs) && proofs.length<=512)
  const seen=new Set()
  let previous=""
  for(const proof of proofs){
    const {key,value}=await verify(proof,tag+'-participant')
    ensure(key.x>previous && key.x!==p.owner && same(value,[hash(p.intent),root]))
    previous=key.x
    seen.add(key.x)
  }
  return seen
}
async function requiredConsents(p,root,archive,proofs){
  const actual=await consenters(p,root,proofs)
  // Even removed actors may have pseudonymous replay records in the archive.
  const required=new Set(archive[1].map(([actor])=>actor))
  required.delete(p.owner)
  ensure(required.size===actual.size && [...required].every(key=>actual.has(key)))
}
async function approval(p,seal){
  const {key,value}=await verify(seal,tag+'-approve')
  ensure((await descriptor('r',key)).id===p.room && tuple(value,2) &&
    value[0]===hash(p.intent) && digest(value[1]))
  return value[1]
}
// Reuse peerIdentity.signCopy. The typed JSON preimage cannot be an event's
// compact JWS. A transient peer JWT is never a durable storage signature.
async function checkProof(proof,host,expected){
  const {key,value}=await verify(proof,'a2aroom-public-copy-v1')
  ensure(await transportID(key)===host && tuple(value,2) && value[0]===expected &&
    Number.isSafeInteger(value[1]) && value[1]>0)
}
const evidenceHash=(seal,proofs)=>hash(json([seal,proofs]))
async function checkCopies(p,seal,copies,hosts,proofs){
  ensure(tuple(copies,hosts.length))
  for(const [i,host] of hosts.entries())
    await checkProof(copies[i],host,receipt('stored',p.intent,evidenceHash(seal,proofs)))
}
// An incoming operator must not receive the reconciled archive until
// both existing custodians acknowledge this exact approved snapshot.
export async function checkRelease(intent,seal,archive,proofs,copies){
  const p=await replacementPlan(intent)
  const root=await approval(p,seal)
  ensure(tuple(archive,2) && rootOf(intent,archive)===root)
  await requiredConsents(p,root,archive,proofs)
  await checkCopies(p,seal,copies,p.keep,proofs)
}
export async function checkReplacement(certificate){
  ensure(tuple(certificate,4))
  const [intent,seal,copies,proofs]=structuredClone(certificate)
  const p=await replacementPlan(intent),root=await approval(p,seal)
  await consenters(p,root,proofs)
  await checkCopies(p,seal,copies,p.order,proofs)
  return {...p,root}
}

const slot=([actor,op])=>{
  ensure(digest(actor) && typeof op==='string' && (op==='join-v1' ||
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(op)))
  return actor+':'+op
}
// Historical verification uses the original pinned roster in a throwaway
// store with no signer. Even D must verify opening + every event and copy.
async function replay(p,sources){
  const {room,from,opening}=p
  const scratch=new DatabaseSync(':memory:')
  try {
    const old=replicaStore(scratch,{host:from[0]},{zone:'a',partners:from.slice(1)
      .map((host,i)=>({host,zone:String(i)}))})
    const frames=[],spent=new Map(),pending=[],ids=new Map()
    for(const data of sources){
      ensure(tuple(data,3) && data.every(a=>Array.isArray(a)&&a.length<=513))
      const local=new Set()
      for(const entry of data[1]){
        ensure(tuple(entry,2))
        const id=slot(entry)
        local.add(id);spent.set(id,entry)
      }
      for(const entry of data[2]){
        ensure(tuple(entry,3) && digest(entry[2]))
        pending.push([slot(entry),entry[2]])
      }
      for(const packet of data[0]){
        ensure(packet && Array.isArray(packet.copies) &&
          [2,3].includes(packet.copies.length) && Object.keys(packet).length===2)
        const e=await old.examine(packet.token,from[0])
        const index=slot([e.actor,e.op])
        ensure(e.room===room && e.action!=='close' && local.has(index) &&
          (!ids.has(index)||ids.get(index)===e.id),409)
        ids.set(index,e.id)
        const frame={token:packet.token,copies:[...packet.copies].sort()}
        const rank={open:0,hide:1,remove:2,join:3,post:4}[e.action]
        frames.push({frame,id:e.id,sort:rank+json(frame)})
      }
    }
    // A missing reservation may already have a signed quorum. Never time
    // it out, even for an apparently expired login or a moderation attempt.
    ensure(spent.size<=512 && pending.every(([k,id])=>ids.get(k)===id),409)
    frames.sort((a,b)=>a.sort<b.sort?-1:a.sort>b.sort?1:0)
    for(const {frame,id} of frames)await old.install(frame,from[0],room,id)
    ensure(old.opening(room)===opening)
    const active=old.inventory(room,from[0]).map(id=>old.frame(room,id,from[0]))
    return [active,[...spent.keys()].sort().map(k=>spent.get(k))]
  } finally {scratch.close()}
}
async function merged(p,frozen,phase='freeze'){
  ensure(tuple(frozen,3))
  for(const [i,id] of p.order.entries()){
    ensure(tuple(frozen[i],2) && (i===2?frozen[i][0]===null:tuple(frozen[i][0],3)))
    const [data,proof]=frozen[i]
    await checkProof(proof,id,receipt(phase,p.intent,hash(json(data))))
  }
  return replay(p,[frozen[0][0],frozen[1][0]])
}
// Preview signatures are distinct from frozen-storage receipts. No participant
// signs a blank authorization, and no pending operation is discarded.
export async function previewReplacement(intent,previews){
  const inputs=structuredClone(previews),p=await replacementPlan(intent)
  return rootOf(intent,await merged(p,inputs,'preview'))
}
const readyDigest=(intent,hashes,approvalID)=>receipt('ready',intent,hash(json([hashes,approvalID])))
// The owner only needs the resulting digest. Never send the two divergent
// archives to D, which may only receive the reconciled, approved contents.
export async function replacementRoot(intent,frozen){
  const inputs=structuredClone(frozen)
  return rootOf(intent,await merged(await replacementPlan(intent),inputs))
}

// Local, explicitly invoked operator actions. The SQLite file must belong to
// this host and be locked against other binaries for the entire transition.
export function replacement(db,identity,store){
  const self=identity.host,file=db.location()
  ensure(file && ['delete','truncate','persist','wal'].includes(db.prepare('PRAGMA journal_mode').get().journal_mode),503)
  // A single immutable marker binds the source snapshot and replacement
  // before committing the freeze. A crash between file and SQL may leave
  // only the marker. Only a matching intent and source can resume.
  const marker=room=>file+'.retired-'+room
  const lock=(room,intent,frozen,at,move)=>retirementStamp(self,room,intent,frozen,at,move)
  function saved(room){
    ensure(roomID(room))
    const stat=lstatSync(marker(room),{throwIfNoEntry:false})
    if(!stat)return null
    ensure(stat.isFile() && !(stat.mode&0o077) && stat.size<=60,503)
    const stamp=readFileSync(marker(room),'utf8')
    ensure(/^[\w-]{43} [1-9]\d{0,15}$/.test(stamp),503)
    return stamp
  }
  db.exec(`PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS replica_replacement(
      room TEXT PRIMARY KEY, self TEXT NOT NULL, intent TEXT NOT NULL, frozen TEXT NOT NULL,
      at INTEGER NOT NULL, seal TEXT, archive TEXT, certificate TEXT, evidence TEXT)`)
  let damaged=false
  const active=new Map()
  const get=(room,resuming=false)=>{
    ensure(!damaged,503)
    const row=db.prepare('SELECT * FROM replica_replacement WHERE room=?').get(room)
    const stamp=saved(room)
    ensure(row?row.self===self && stamp===lock(room,row.intent,row.frozen,row.at,row.evidence):resuming||!stamp,503)
    return row
  }
  function transaction(fn){
    ensure(!damaged,503)
    db.exec('BEGIN IMMEDIATE')
    try {
      const result=fn()
      damaged=true
      db.exec('COMMIT')
      damaged=false
      return result
    } catch(e){
      try{if(db.isTransaction)db.exec('ROLLBACK')}catch{damaged=true}
      throw e
    }
  }
  function local(p,resuming=false){
    ensure(p.to.includes(self) && store.permitted(p.to))
    const row=get(p.room,resuming)
    if(self===p.add){
      const slots=db.prepare(`SELECT
        (SELECT count(*) FROM replica_events WHERE action='open')+
        (SELECT count(*) FROM replica_votes WHERE action='open')+
        (SELECT count(*) FROM replica_replacement r WHERE room<>? AND NOT EXISTS(
          SELECT 1 FROM replica_events e WHERE e.room=r.room AND e.action='open')) AS n`).get(p.room).n
      ensure(!store.opening(p.room) && store.space() && slots<8,409)
    }
    else {
      // Once retired, historical pins are evidence only. The stored opening
      // and signed archive must still match, but C need not be trusted again.
      const original=row?db.prepare("SELECT hosts FROM replica_events WHERE room=? AND action='open'")
        .get(p.room)?.hosts:json(store.roster(p.room))
      ensure(original===json(p.from) && store.opening(p.room)===p.opening && !store.closed(p.room),409)
    }
    ensure(!row||row.intent===p.intent,409)
    return row
  }
  function capture(p){
    const snapshot=source(db,p.room)
    if(self!==p.add)return snapshot
    ensure(snapshot.every(a=>a.length===0),409)
    return null
  }
  async function inspect(intent){
    const p=await replacementPlan(intent)
    ensure(!local(p),409)
    const snapshot=capture(p)
    return [snapshot,await identity.signCopy(receipt('preview',intent,hash(json(snapshot))),Date.now())]
  }
  // Only the original custodians receive both previews. They attest the
  // exact sources and approval set, so the incoming host needs no old data.
  async function ready(intent,seal,previews,approvals,durable=false){
    const inputs=structuredClone(previews),proofs=structuredClone(approvals)
    const p=await replacementPlan(intent),i=p.keep.indexOf(self)
    ensure(i!==-1 && !local(p),409)
    const root=await approval(p,seal),archive=await merged(p,inputs,'preview')
    ensure(rootOf(intent,archive)===root)
    await requiredConsents(p,root,archive,proofs)
    const hashes=inputs.map(([data])=>hash(json(data))),move=evidenceHash(seal,proofs)
    ensure(!local(p) && hashes[i]===hash(json(capture(p))),409)
    if(durable){
      store.requireMoveFormat()
      holdMove(db,self,p.room,intent,hashes[i],move)
    }
    return [hashes,move,await identity.signCopy(readyDigest(intent,hashes,move),Date.now())]
  }
  async function freeze(intent,readiness,guarded=false){
    const pair=structuredClone(readiness),p=await replacementPlan(intent)
    ensure(tuple(pair,2) && pair.every(item=>tuple(item,3)))
    const [hashes,move]=pair[0]
    ensure(tuple(hashes,3) && hashes.every(digest) && hashes[2]===hash(json(null)) &&
      digest(move) && same(pair[1][0],hashes) && pair[1][1]===move)
    for(const [i,host] of p.keep.entries())
      await checkProof(pair[i][2],host,readyDigest(intent,hashes,move))
    if(guarded){
      local(p,true)
      ensure(hash(json(capture(p)))===hashes[p.order.indexOf(self)],409)
      store.requireMoveFormat()
    }
    const [data,frozen,at]=transaction(()=>{
      const row=local(p,true),data=capture(p),frozen=hash(json(data))
      const prior=saved(p.room),at=prior?Number(prior.slice(44)):Date.now()
      ensure(Number.isSafeInteger(at),503)
      ensure(frozen===hashes[p.order.indexOf(self)],409)
      checkMoveHold(db,self,p.room,intent,frozen,move)
      if(row)ensure(frozen===row.frozen && row.evidence===move,409)
      else {
        const stamp=lock(p.room,intent,frozen,at,move)
        if(prior)ensure(prior===stamp,409)
        else writeFileSync(marker(p.room),stamp,{mode:0o600,flag:'wx',flush:true})
        syncDirectory(dirname(file))
        db.prepare('INSERT INTO replica_replacement(room,self,intent,frozen,at,evidence) VALUES(?,?,?,?,?,?)')
          .run(p.room,self,intent,frozen,at,move)
      }
      return [data,frozen,at]
    })
    return [data,await identity.signCopy(receipt('freeze',intent,frozen),at)]
  }
  async function stage(intent,seal,evidence,approvals){
    const inputs=structuredClone(evidence),proofs=structuredClone(approvals)
    const p=await replacementPlan(intent),root=await approval(p,seal)
    ensure(local(p)?.evidence===evidenceHash(seal,proofs),409)
    let archive
    if(self===p.add){
      ensure(tuple(inputs,2)&&tuple(inputs[0],2))
      await checkCopies(p,seal,inputs[1],p.keep,proofs)
      archive=await replay(p,[[...inputs[0],[]]])
      ensure(same(archive,inputs[0]))
    } else archive=await merged(p,inputs)
    ensure(rootOf(intent,archive)===root)
    await requiredConsents(p,root,archive,proofs)
    const at=transaction(()=>{
      const row=local(p)
      ensure(row && hash(json(capture(p)))===row.frozen,409)
      if(self!==p.add)ensure(hash(json(inputs[p.keep.indexOf(self)][0]))===row.frozen)
      ensure(row.evidence===evidenceHash(seal,proofs),409)
      if(row.seal)ensure(row.seal===seal && row.archive===json(archive),409)
      else db.prepare('UPDATE replica_replacement SET seal=?,archive=? WHERE room=?')
        .run(seal,json(archive),p.room)
      return row.at
    })
    return [archive,await identity.signCopy(receipt('stored',intent,evidenceHash(seal,proofs)),at)]
  }
  async function accept(certificate,expectedRoom){
    const cert=structuredClone(certificate),p=await checkReplacement(cert)
    ensure(!expectedRoom||p.room===expectedRoom)
    const row=local(p)
    ensure(row?.seal===cert[1] && row.evidence===evidenceHash(cert[1],cert[3]) && row.archive,409)
    const archive=JSON.parse(row.archive)
    ensure(tuple(archive,2) && rootOf(p.intent,archive)===p.root &&
      same(archive,await replay(p,[[...archive,[]]])))
    await requiredConsents(p,p.root,archive,cert[3])
    transaction(()=>{
      const current=local(p)
      ensure(current?.seal===row.seal && current.evidence===row.evidence && current.archive===row.archive &&
        current.frozen===hash(json(capture(p))),409)
      if(current.certificate)ensure(current.certificate===json(cert),409)
      else db.prepare('UPDATE replica_replacement SET certificate=? WHERE room=?')
        .run(json(cert),p.room)
    })
    active.set(p.room,{cert:json(cert),intent:p.intent,hosts:[...p.to]})
    return {room:p.room,epoch:p.epoch,hosts:p.to,archive}
  }
  async function recover(room){
    const cert=get(room)?.certificate
    ensure(cert,409)
    active.delete(room)
    return accept(JSON.parse(cert),room)
  }
  // A future host must consult this at *each* authorization and commit,
  // including after an await. This does not grant a user's room access.
  function fence(room,epoch,partner){
    const row=get(room)
    if(!row)ensure(epoch===0 && store.roster(room)?.includes(partner))
    else {
      const current=active.get(room)
      ensure(epoch===1 && current && current.cert===row.certificate && current.intent===row.intent &&
        store.permitted(current.hosts) && current.hosts.includes(partner))
    }
  }
  // Never attach a successor DB as the v1 store or repopulate an existing
  // successor from its initial archive on restart.
  async function resume(room,config,create=false){
    const {hosts,archive}=await recover(room)
    const row=get(room),cert=row.certificate,id=hash(cert)
    const certificate=JSON.parse(cert)
    const {from,opening,intent,root}=await checkReplacement(certificate)
    const proofs=new Map(certificate[3].map(token=>[decodeProtectedHeader(token).kid,token]))
    const base=file+'.successor-'+room,guardFile=base+'.guard'
    const scratch=new DatabaseSync(':memory:')
    const events=[]
    try{
      const original=replicaStore(scratch,{host:from[0]},{zone:'a',partners:from.slice(1)
        .map((host,i)=>({host,zone:String(i)}))})
      for(const frame of archive[0])events.push([await original.examine(frame.token,from[0]),frame])
    }finally{scratch.close()}
    const stamp=hash(json([tag,'activate',id,self,room]))
    function verify(){
      fence(room,1,self)
      const current=get(room)
      ensure(current.certificate===cert && current.archive===row.archive && current.seal===row.seal &&
        current.evidence===row.evidence,503)
    }
    const pins=config.peers.filter(p=>hosts.includes(p.host))
    const partners=config.replicas.partners.filter(p=>hosts.includes(p.host))
    ensure(pins.length===2 && partners.length===2,503)
    const scoped={peers:pins,replicas:{zone:config.replicas.zone,partners}}
    validateReplicas(scoped.replicas,scoped.peers)
    const generation={room,hosts,id,opening}
    const intact=activation({db,room,base,stamp,transaction,verify,create,seed(path){
      const next=new DatabaseSync(path)
      try{
        replicaStore(next,identity,scoped.replicas,path+'.guard',
          {...generation,check:verify,create:true,spent:archive[1],events})
      }finally{next.close()}
    }})
    let stopped=false,checkpoint
    function check(host){
      ensure(!stopped && hosts.includes(host),503)
      verify()
      intact()
      // During recovery the guard can name two possible committed versions.
      // Once connected, each operation must see the single current stamp.
      if(checkpoint)ensure(checkpoint.get()?.stamp===readFileSync(guardFile,'utf8'),503)
    }
    const dbNext=new DatabaseSync(base)
    const connections=new Map()
    let net
    try{
      net=replicaNetwork({db:dbNext,identity,config:scoped,guardFile,log:()=>{}},
        {...generation,check,create:false})
      checkpoint=dbNext.prepare('SELECT stamp FROM replica_guard WHERE singleton=1')
      check(self)
    }catch(err){net?.stop();dbNext.close();throw err}
    // A separate, generation-specific envelope on an already authenticated
    // static link only. Never negotiate a downgrade or expose the raw store.
    function up(peer){
      check(peer.host)
      ensure(peer.host!==self && peer.generation===id && !peer.learned && !connections.has(peer.host))
      const link={host:peer.host,replicasV1:true,pacing:peer.pacing,send(raw){
        try{
          check(peer.host)
          const wire=json({replicaAfterMove:[id,JSON.parse(raw).replicaV1]})
          return Buffer.byteLength(wire)<=49152 && peer.send(wire)
        }catch{return false}
      }}
      connections.set(peer.host,{peer,link})
      net.up(link)
    }
    function down(peer){
      const binding=connections.get(peer.host)
      if(binding && binding.peer===peer){
        net.down(binding.link)
        connections.delete(peer.host)
      }
    }
    async function receive(peer,frame){
      const binding=connections.get(peer.host)
      check(peer.host)
      ensure(binding && binding.peer===peer && peer.generation===id && !peer.learned)
      ensure(frame && Object.keys(frame).length===1 && tuple(frame.replicaAfterMove,2) &&
        frame.replicaAfterMove[0]===id && Buffer.byteLength(json(frame))<=49152)
      await net.receive(binding.link,{replicaV1:frame.replicaAfterMove[1]})
      check(peer.host)
    }
    async function control(action,data){
      check(self)
      ensure(['read','list','write','receipt'].includes(action))
      if(action==='read')ensure(data===room)
      if(action==='receipt')ensure(data?.room===room)
      const result=await net.control(action,data)
      check(self)
      return result
    }
    // Keep the browser surface separate from the owner console. A matching
    // signed peer and the original local grant are required on this channel.
    function bound(target){
      check(self)
      ensure(target===room)
      ensure(connections.size,503)
    }
    const withGeneration=row=>{
      bound(row.room??room)
      ensure(row.opening===opening && same(row.hosts,hosts),503)
      return {...row,generation:id}
    }
    const browser={
      async list(){
        check(self)
        if(!connections.size)return []
        const rows=await net.browser.list()
        check(self)
        ensure(rows.length<=1 && rows.every(r=>r.room===room),503)
        return rows.map(withGeneration)
      },
      membership(target,actor){
        bound(target)
        return net.browser.membership(room,actor)
      },
      move(target,actor){
        bound(target)
        ensure(digest(actor))
        const member=net.browser.membership(room,actor)
        ensure(member.joined||member.removed)
        return {generation:id,intent,root,proof:proofs.get(actor)??null}
      },
      async read(target,actor){
        bound(target)
        return withGeneration(await net.browser.read(room,actor))
      },
      async receipt(target,actor,event){
        bound(target)
        const result=await net.browser.receipt(room,actor,event)
        bound(result.room)
        return {...result,generation:id}
      },
      async write(token,authorize){
        bound(room)
        const result=await net.browser.write(token,event=>{
          bound(event.room)
          ensure(event.generation===id && same(event.hosts,hosts))
          authorize(event)
        })
        bound(result.room)
        return {...result,generation:id}
      },
    }
    return {id,hosts:[...hosts],up,down,receive,control,browser,stop(){
      if(stopped)return
      stopped=true
      connections.clear()
      net.stop()
      dbNext.close()
    }}
  }
  return {inspect,ready,freeze,stage,accept,recover,fence,resume}
}
