// Exercise failures that are intentionally not injected into the remote DO.
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {peerIdentity} from '../cli/publisher.mjs'
import {mint} from '../staging/mesh.js'
import {replicaNetwork} from '../cli/replica-net.mjs'
import {hash,signEvent} from '../cli/replica-store.mjs'
import {replicaDB} from './sql.mjs'

const [self,a,b]=await Promise.all([0,1,2].map(async()=>peerIdentity((await mint('h')).privateKey)))
const ids=[self.host,a.host,b.host].sort()
const partners=[{host:a.host,zone:'a'},{host:b.host,zone:'b'}]
const config={replicas:{zone:'c',partners},peers:partners}
const {identity,privateKey}=await mint('r')
const at=Date.now()
const token=await signEvent(privateKey,identity.id,ids,'open','Test',randomUUID(),at)
const copies=await Promise.all([self,a,b].map(p=>p.signCopy(hash(token),at)))
const input={endorse:token,copy:{token,copies}}

for(const op of ['endorse','copy'])for(const outcome of ['ok','flush','rollback','expired']){
  const sqlite=new DatabaseSync(':memory:')
  const gate=Promise.withResolvers(),entered=Promise.withResolvers()
  const storage={
    sql:{exec(query,...args){
      if(!args.length && query.trimStart().startsWith('CREATE'))return sqlite.exec(query)
      const stmt=sqlite.prepare(query)
      if(stmt.columns().length)return {toArray:()=>stmt.all(...args)}
      stmt.run(...args)
    }},
    transactionSync(fn){
      sqlite.exec('BEGIN')
      try {
        const result=fn()
        if(outcome==='rollback')throw Error('commit error')
        sqlite.exec('COMMIT')
        return result
      } catch(e){sqlite.exec('ROLLBACK');throw e}
    },
    async sync(){
      entered.resolve()
      await gate.promise
    },
  }
  const db=replicaDB(storage,at+(outcome==='expired'?-1:60000))
  const net=replicaNetwork({db,identity:self,config,log:()=>{}})
  try {
    const out=[]
    const link={host:a.host,replicasV1:true,send(raw){out.push(JSON.parse(raw).replicaV1);return true}}
    net.up(link)
    net.up({host:b.host,replicasV1:true})
    const id=randomUUID()
    let during
    const inspect=(op,data)=>net.receive(link,{replicaV1:[randomUUID(),op,data]})
    const call=net.receive(link,{replicaV1:[id,op,input[op]]})
    if(outcome==='ok'||outcome==='flush'){
      await Promise.race([entered.promise,call.then(()=>assert.fail('Returned before sync'))])
      assert.equal(out.length,0)
      if(op==='copy'){
        during=inspect('inventory',identity.id)
        await new Promise(resolve=>setImmediate(resolve))
        assert.equal(out.length,0,'unconfirmed copy visible during flush')
      }
      if(outcome==='flush')gate.reject(Error('simulated failure'))
      else gate.resolve()
    }
    await call
    await during
    assert.equal(out.length,during?2:1)
    if(during){
      out.sort((x,y)=>Number(y[0]===id)-Number(x[0]===id))
      if(outcome==='ok')assert.deepEqual(out[1].slice(1),[200,[hash(token)]])
      else {
        assert.deepEqual(out[1].slice(1),[503,null])
        // A later successful sync must never resurrect a failed write in
        // this object, including on another link or after reconnection.
        storage.sync=async()=>{}
        await inspect('roster',null)
        await inspect('inventory',identity.id)
        await inspect('get',{room:identity.id,id:hash(token)})
        await inspect('copy',input.copy)
        for(const packet of out.slice(2))assert.deepEqual(packet.slice(1),[503,null])
        assert.equal(out.length,6)
      }
    }
    if(outcome==='ok'){
      assert.equal(out[0][0],id)
      assert.equal(out[0][1],200)
      if(op==='copy')assert.equal(out[0][2],hash(token))
      else assert.equal(typeof out[0][2],'string')
    } else assert.deepEqual(out[0],[id,503,null])
    if(outcome==='rollback'||outcome==='expired'){
      for(const table of ['replica_events','replica_votes','replica_used'])
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM '+table).get().n,0)
    }
  } finally {net.stop();sqlite.close()}
}
console.log('PASS vote and copy wait for persistence, failed flush withholds proof and concurrent/later inventory, rollback and expiry leave no rows')
