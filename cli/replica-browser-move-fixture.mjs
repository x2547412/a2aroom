// Local test only. The CLI owns the new public room. Its human participants
// join and approve through the ordinary Web origins, never the operator CLI.
import assert from 'node:assert/strict'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {request} from './link.mjs'
import {approveLocally} from './replica-approval.mjs'
import {replicaCommand} from './replica-command.mjs'
import {operator} from './replica-operator.mjs'
import {roomID} from './replica-store.mjs'
import {eventually} from './web-shared-fixture.mjs'

const save=(path,value)=>writeFileSync(path,JSON.stringify(value),{mode:0o600,flag:'wx'})
const load=path=>JSON.parse(readFileSync(path,'utf8'))
const ownerDir=f=>join(f.hosts.A.root,'production-device-test')
const ids=(f,names)=>names.map(name=>f.hosts[name].host).sort()
const original=['A','B','C'],next=['A','B','D']
export async function createReplica(f,title){
  const {h}=f.hosts.A,hosts=ids(f,original)
  assert(f.pinGroup && !f.hosts.D.worker)
  // Catalog visibility need not imply a direct voter link. Never retry a write.
  await eventually(async()=>{
    try {
      const ready=await request(h.mesh,{action:'replica',room:'place'},{'X-Local-Key':h.key})
      assert.deepEqual(ready,hosts)
      return true
    }catch(e){if(e.message!=='503')throw e;return false}
  })
  const dir=ownerDir(f)
  mkdirSync(dir,{recursive:true,mode:0o700})
  const result=await replicaCommand({h,args:['create',title],dir,save})
  assert.equal(result.durable,3)
  return {...result,hosts}
}

// Only query the synthetic membership binding to route a review to the
// correct origin. Do not read user records, browser storage or keys.
function originFor(f,room,actor,names=['A','B']){
  const origins=names.filter(name=>{
    const db=new DatabaseSync(join(f.hosts[name].root,'web-auth.sqlite'),{readOnly:true})
    try{return db.prepare('SELECT 1 FROM web_replica_members WHERE room=? AND actor=?').get(room,actor)}
    finally{db.close()}
  })
  assert.equal(origins.length,1,'Exactly one synthetic Web origin must be bound to this participant')
  return origins[0]
}

function operatorGroup(f,room,removal){
  const from=ids(f,original),to=ids(f,next)
  const confirm=async item=>{
    const details=item.data??item
    assert.equal(details.room,room)
    if(details.from)assert.deepEqual(details.from,from)
    assert.deepEqual(details.to,to)
    if(item.phase==='remove'){
      assert(removal)
      assert.equal(details.value,removal)
    }
    return item.phrase
  }
  const nodes=next.map(name=>{
    const {root,host}=f.hosts[name]
    const work=join(root,'operator-'+room)
    if(!removal)mkdirSync(work,{mode:0o700})
    return {root,host,work,mesh:join(root,'peers.json'),room,profile:'test',confirm}
  })
  const leader=nodes[0].host<nodes[1].host?nodes[0]:nodes[1]
  const file=name=>join(leader.work,name+'.json')
  const review=(batch,subject)=>load(join(leader.work,batch,'review-'+subject+'.json'))
  const stop=()=>Promise.all(nodes.map(async n=>{
    await n.op?.close()
    n.op=null
  }))
  async function begin(mode){
    for(const n of nodes)n.op=await operator({...n,mode})
    await eventually(async()=>{
      for(const n of nodes){
        const {connected}=await n.op.command('status')
        if(connected!==(mode==='transfer' && n!==leader?1:2))return false
      }
      return true
    })
  }
  return {to,confirm,nodes,leader,file,review,begin,stop}
}

async function restart(f,room,generation){
  for(const name of next)await f.up(name)
  await f.connected()
  await eventually(async()=>{
    for(const name of next){
      const rows=await f.hosts[name].mesh.replicas.list()
      const row=rows.find(r=>r.room===room)
      if(!row)return false
      assert.deepEqual(row.hosts,ids(f,next))
      assert.equal(row.generation,generation)
    }
    return true
  })
  f.assertIsolated()
}

export async function moveReplica(f,room,approve,{beforeActivate}={}){
  assert(roomID(room) && f.pinGroup && typeof approve==='function')
  const {to,confirm,nodes,leader,file,review,begin,stop}=operatorGroup(f,room)
  // C is unavailable. D starts alone to create its own ordinary, empty
  // storage profile. Keep C's original pin on survivors until certification.
  for(const n of ['C','A','B'])await f.down(n)
  f.pinGroup(next)
  await f.up('D')
  await f.down('D')
  f.pinGroup([...original,'D'],['A','B'])
  save(file('hosts'),to)
  const opening=await operator({...leader,mode:'opening'})
  assert(opening.closed)
  const ownerProof=(action,request)=>approveLocally({action,request,dir:ownerDir(f),room,confirm})
  const intent=await ownerProof('intent',load(file('opening')))
  for(const n of nodes)save(join(n.work,'intent.json'),intent)
  let approved
  try{
    await begin('transfer')
    const {batch,owner,participants,digest}=await leader.op.command('review')
    assert(participants.length>0)
    save(file('proof-'+owner),await ownerProof('owner',review(batch,owner)))
    await assert.rejects(leader.op.command('prepare'),err=>err.message==='403')
    await stop()
    // Release the console lock before the original participants inspect
    // and explicitly sign their individual files. Only A and B are online.
    await f.up('B')
    await f.up('A')
    await f.connected()
    for(const actor of participants){
      const name=originFor(f,room,actor)
      const request=review(batch,actor)
      assert.equal(request.root,digest)
      const token=await approve({name,actor,request})
      assert.equal(typeof token,'string')
      save(file('proof-'+actor),token)
    }
    await f.down('A')
    await f.down('B')
    await begin('transfer')
    const fresh=await leader.op.command('review')
    assert.equal(fresh.digest,digest,'Room changed while reviewing. Collect new approvals.')
    assert.equal(fresh.owner,owner)
    assert.deepEqual(fresh.participants,participants)
    assert((await leader.op.command('prepare')).prepared)
    approved=await leader.op.command('commit')
    assert.deepEqual(approved.hosts,to)
    await stop()
    f.pinGroup(next)
    await beforeActivate?.(structuredClone(approved))
    await begin('activate')
    for(const n of nodes){
      const info=await n.op.command('read')
      assert.equal(info.generation,approved.generation)
      assert.deepEqual(info.hosts,to)
    }
  }finally{await stop()}
  await restart(f,room,approved.generation)
  return approved
}

// Ordinary daemon calls cannot exercise the owner's moderation key on the
// successor. Use the real, exclusive operator profile and its current pins.
export async function removeReplicaMember(f,room,actor){
  assert(roomID(room) && f.pinGroup && typeof actor==='string' && /^[\w-]{43}$/.test(actor))
  const name=originFor(f,room,actor,next)
  const browser=f.hosts[name].mesh.replicas
  const {joined,generation}=await browser.read(room,actor)
  const {subject}=browser.membership(room,actor)
  assert(joined && generation && subject)
  const {nodes,begin,stop}=operatorGroup(f,room,subject)
  for(const n of next)await f.down(n)
  try{
    await begin('serve')
    const owner=nodes[0].op
    assert.equal((await owner.command('status')).generation,generation)
    const {durable}=await owner.command('remove',subject)
    assert(durable>=2)
  }finally{await stop()}
  await restart(f,room,generation)
  for(const n of next){
    const status=await f.hosts[n].mesh.replicas.read(room,actor)
    assert(status.removed && !status.joined && status.generation===generation)
  }
}
