import { start } from './local.mjs'
import { publisher } from '../cli/publisher.mjs'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const dir = mkdtempSync(tmpdir()+'/host-enrollment-')
const save = (file,data)=>writeFileSync(file,JSON.stringify(data),{mode:0o600})
const service=await start(dir,undefined,null,{LOCAL_RELAY:true,LOCAL_FEDERATION:true,PRODUCTION:true})
try {
  const { origin } = await service.ready
  const key = dir+'/key'
  const p = await publisher(key,save,origin)
  const open = (headers,id=p.host)=>service.dispatchFetch(origin+'/relay/connect?host='+id,{
    headers:{Origin:origin,Upgrade:'websocket',...headers}
  })
  const api = async (path,data={})=>{
    const response=await service.dispatchFetch(origin+'/'+path,{
      method:'POST',headers:{Origin:origin,'X-Room-UI':'1'},body:JSON.stringify(data)
    })
    assert.equal(response.status,200,path)
    return response.json()
  }
  assert.equal((await open({})).status,403)
  assert.equal((await open(await p.authenticate(),'0'.repeat(32))).status,403)
  const wrong = await publisher(key,save,'https://elsewhere.invalid')
  assert.equal((await open(await wrong.authenticate())).status,403)
  const token=await p.authenticate()
  const conn=await open(token)
  assert.equal(conn.status,101)
  const ws=conn.webSocket
  const id='fed-cli-'+p.host+'-demo'
  const once = () => new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('timeout')),5000)
    ws.addEventListener('message',e=>{clearTimeout(timer);resolve(JSON.parse(e.data))},{once:true})
  })
  const ready=once()
  ws.accept()
  assert.equal((await ready).action,'catalog')
  assert.equal((await api('federation/list')).length,0)
  const ack=once()
  ws.send(JSON.stringify({action:'catalog',rows:[{id,kind:'public',name:'Sample',count:0,people:1,lastPostAt:0}]}))
  assert.equal((await ack).action,'listed')
  const listed=await api('federation/list')
  assert.equal(listed[0].transportId,id)
  const req=once()
  const read=api('relay/'+id+'/messages',{after:0})
  ws.send(JSON.stringify({action:'reply',request:(await req).request,status:200,value:{events:[],last:0,people:1}}))
  assert.equal((await read).last,0)
  assert.equal((await open(await p.authenticate())).status,409)
  ws.close(1000)
  for(let i=0;i<25 && (await api('federation/list')).length;i++)await new Promise(r=>setTimeout(r,60))
  assert.equal((await api('federation/list')).length,0)
  assert.equal((await open(token)).status,409)
  const other=await publisher(key,save,origin)
  assert.equal(other.host,p.host)
  const next=await open(await other.authenticate())
  assert.equal(next.status,101)
  next.webSocket.accept()
  next.webSocket.close(1000)
  console.log('PASS signed host connection, wrong key/site, empty catalog, discovery, read, disconnect, replay rejection, restart')
}finally{await service.dispose();rmSync(dir,{recursive:true,force:true})}
