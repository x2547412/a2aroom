// Disposable process fixture. The control pipe carries IDs and test approvals.
// Peer records and the approved archive travel only over the signed wire.
import {DatabaseSync} from 'node:sqlite'
import {createInterface} from 'node:readline'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import net from 'node:net'
import {publisher} from './publisher.mjs'
import {mint} from '../staging/mesh.js'
import {replicaStore,hash,signEvent,signMovedEvent,ensure,syncDirectory} from './replica-store.mjs'
import {replicaNetwork} from './replica-net.mjs'
import {startWire} from './peer-wire.mjs'
import {replacement} from './replica-replacement.mjs'
import {approveLocally} from './replica-approval.mjs'
import {serveSuccessor} from './replica-serving.mjs'
import {openTransfer} from './replica-transfer.mjs'

process.umask(0o077)
const connect=net.Socket.prototype.connect
net.Socket.prototype.connect=function(...args){
  const target=Array.isArray(args[0])?args[0][0]:args[0]
  ensure(target.host==='127.0.0.1')
  return connect.apply(this,args)
}
globalThis.fetch=async()=>{throw Error('external')}
const root=mkdtempSync(join(tmpdir(),'move-disposable-')),file=join(root,'peer-v1.sqlite')
const save=(file,value)=>writeFileSync(file,JSON.stringify(value),{mode:0o600,flag:'wx',flush:true})
const load=file=>JSON.parse(readFileSync(file))
const identity=await publisher(join(root,'host'),save,'https://example.test')
const local=new Map(),links=new Set(),ports={a:43201,b:43202,d:43203,c:43204}
let db,lock,config,store,ops,room,owner,from,to,labels,role,network,wire,transfer
let stageBytes=0,cut=false
const guardFile=join(root,'replica.guard')
const selected=names=>names.map(l=>labels[l]).sort()
function profile(key,kind){
  const dir=join(root,'device-'+local.size)
  mkdirSync(dir)
  save(join(dir,'replica-'+kind+'-'+room),key)
  local.set(key.x,{dir,key})
}
function init(){
  lock=new DatabaseSync(join(root,'daemon-lock'))
  lock.exec('BEGIN IMMEDIATE')
  db=new DatabaseSync(file)
  store=replicaStore(db,identity,config.replicas,guardFile)
  ops=replacement(db,identity,store)
}
async function disconnect(){
  if(transfer){await transfer.close();transfer=null}
  if(wire){await wire.close();wire=null}
  if(network?.close)await network.close()
  else network?.stop()
  network=null
  links.clear()
}
async function online(moved,create){
  const hosts=moved?to:from
  ensure(hosts.includes(identity.host) && !network && !transfer)
  if(moved){
    network=await serveSuccessor({identity,config,ops,room,create})
    return network.id
  }
  network=replicaNetwork({identity,db,config,guardFile,log:()=>{}})
  const current=network
  wire=await startWire({identity,listen:config.listen,replicas:config.replicas,
    peers:config.peers.filter(p=>hosts.includes(p.host)),
    onUp(link){
      ensure(link.replicasV1 && !link.learned)
      ensure(link.send(JSON.stringify({scope:current.id||'initial'})))
    },
    async onData(link,raw){
      const packet=JSON.parse(raw)
      if(!links.has(link)){
        ensure(packet.scope===(current.id||'initial'))
        link.generation=packet.scope
        current.up(link)
        links.add(link)
        return
      }
      await current.receive(link,packet)
    },
    onDown(link){current.down(link);links.delete(link)},
  })
  return current.id??null
}
async function write(key,action,text){
  const token=network.id?await signMovedEvent(key,room,to,network.id,action,text):
    await signEvent(key,room,from,action,text)
  const {id,durable}=await network.control('write',token)
  return {id,durable}
}
const confirm=async check=>{
  // Only keys minted by this throwaway process. Human sign-off is a separate CLI.
  ensure(check.room===room && local.has(check.subject) &&
    JSON.stringify(check.from)===JSON.stringify(from) && JSON.stringify(check.to)===JSON.stringify(to))
  return check.phrase
}
async function run(op,arg){
  if(op==='host')return identity.host
  if(op==='configure'){
    labels=arg
    role=Object.keys(labels).find(k=>labels[k]===identity.host)
    ensure(role && Object.keys(labels).length===4)
    from=selected(['a','b','c']);to=selected(['a','b','d'])
    const partners=Object.keys(labels).filter(k=>k!==role).map(zone=>({zone,host:labels[zone]}))
    config={listen:ports[role],official:false,
      peers:partners.map(({host,zone})=>({host,...((role==='c'||(zone!=='c' && role<zone))&&
        {url:'ws://127.0.0.1:'+ports[zone]+'/peer-v1'})})),replicas:{zone:role,partners}}
    init()
    return true
  }
  if(op==='initial')return online(false)
  if(op==='successor')return online(true,arg)
  if(op==='connected')return transfer?.connected()??network?.connected?.()??links.size
  if(op==='stop'){await disconnect();return true}
  if(op==='reopen'||op==='unpin'){
    await disconnect();db.close();lock.close()
    if(op==='unpin'){
      config.peers=config.peers.filter(pin=>pin.host!==labels.c)
      config.replicas.partners=config.replicas.partners.filter(pin=>pin.host!==labels.c)
    }
    init();return identity.host
  }
  if(op==='create'){
    const placement=await network.control('place')
    ensure(JSON.stringify(placement)===JSON.stringify(from))
    const key=await mint('r')
    owner=key.privateKey;room=key.identity.id
    profile(owner,'owner')
    const result=await write(owner,'open','Move test')
    ensure(result.durable===3)
    return {room,owner:owner.x}
  }
  if(op==='room'){room=arg;return true}
  if(op==='join'){
    const key=(await mint('u')).privateKey
    profile(key,'member')
    ensure((await write(key,'join','Test '+local.size)).durable>=2)
    return key.x
  }
  if(op==='post'){
    const [subject,n]=arg
    ensure(Number.isSafeInteger(n)&&n>0&&n<=8000)
    const {id,durable}=await write(local.get(subject).key,'post','z'.repeat(n))
    ensure(durable>=2)
    return id
  }
  if(op==='hide'||op==='remove'||op==='close')return write(owner,op,arg??null)
  if(op==='view'){
    const view=await network.control('read',room)
    return {ids:view.events.map(e=>e.id).sort(),members:view.events.map(e=>e.member),hosts:view.hosts}
  }
  if(op==='intent'){
    const opening=store.frame(room,store.opening(room),identity.host)
    return approveLocally({action:'intent',room,request:{opening,to},dir:local.get(owner.x).dir,confirm})
  }
  if(op==='move'){
    ensure(!network && !transfer)
    transfer=await openTransfer({identity,config,ops,intent:arg,observe({op,target,bytes}){
      if(target===labels.d && op==='stage'){
        stageBytes=bytes
        if(cut){cut=false;throw Error('interrupted')}
      }
    }})
    return transfer.coordinator
  }
  if(op==='preview')return transfer.preview()
  if(op==='review')return transfer.review(arg)
  if(op==='approve'){
    const account=local.get(arg.subject)
    ensure(account)
    return approveLocally({action:arg.subject===owner?.x?'owner':'participant',room,request:arg,dir:account.dir,confirm})
  }
  if(op==='prepare'){
    const bundle=await transfer.prepare(...arg)
    save(join(root,'recovery'),bundle)
    syncDirectory(root)
    return true
  }
  if(op==='interrupt'){cut=true;return transfer.commit(load(join(root,'recovery')))}
  if(op==='commit')return transfer.commit(load(join(root,'recovery')))
  if(op==='bytes')return stageBytes
  if(op==='check'){
    const row=db.prepare('SELECT archive,certificate FROM replica_replacement WHERE room=?').get(room)
    return {frozen:!!row,archive:!!row?.archive,accepted:!!row?.certificate}
  }
  throw Error('400')
}
try{
  for await(const line of createInterface({input:process.stdin,terminal:false})){
    const [op,arg]=JSON.parse(line)
    if(op==='exit')break
    try{
      const result=await run(op,arg)
      ensure(!JSON.stringify(result).includes('"d":"'+local.values().next().value?.key.d+'"'))
      console.log(JSON.stringify([true,result]))
    }catch(err){
      const at=err.stack.split('\n').slice(1,4).map(s=>s.match(/([\w-]+\.m?js:\d+):/)?.[1]).filter(Boolean)
      console.log(JSON.stringify([false,[/^\d{3}$|^interrupted$/.test(err.message)?err.message:'failed',at]]))
    }
  }
}finally{
  await disconnect()
  db?.close();lock?.close()
  rmSync(root,{recursive:true,force:true})
}
