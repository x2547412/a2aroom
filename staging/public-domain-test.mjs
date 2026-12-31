// Only synthetic DNS answers. No network access.
import assert from 'node:assert/strict'
import {domainVerifier,publicDomain} from './public-domain.js'
const domain='room.example.net',host='b'.repeat(32),other='a'.repeat(32)
const txt='"a2aroom-host-v1='+host+';'+domain+'"'
let time=10000000, requests=0, allowed=true
const now=()=>time
function resolver(change=()=>{}) {
  return async (href,opts)=>{
    requests++
    const u=new URL(href)
    if(u.origin!=='https://cloudflare-dns.com'||u.pathname!=='/dns-query'||opts.redirect!=='manual'||
        opts.credentials!=='omit'||opts.cache!=='no-store'||!opts.signal||opts.headers.accept!=='application/dns-json')allowed=false
    const name=u.searchParams.get('name'),kind=u.searchParams.get('type')
    const type={TXT:16,A:1,AAAA:28}[kind]
    const data={TXT:txt,A:'93.184.216.34',AAAA:'2606:4700::1111'}[kind]
    const doc={Status:0,TC:false,CD:false,Question:[{name:name+'.',type}],Answer:[{name,type,data,TTL:3600}]}
    const special=await change(doc,kind)
    return special instanceof Response?special:new Response(JSON.stringify(doc),{headers:{'Content-Type':'application/dns-json; charset=utf-8'}})
  }
}
const verify=domainVerifier({request:resolver(), now})
const bad=[null,{},1,'','localhost','10.0.0.1.nip.io','a.localhost','a.home','staging.a2aroom.com','a2aroom.com','a2aroom.com.other.net',
  'h.xn--abc.com','例.net','HTTPS://foo.net','a.b\n','a.internal','a.corp','a.lan','a.local','[::1]','127.1',
  '0x7f000001','192.168.0.2','169.254.169.254','2130706433','010.0.0.1','a.arpa','a.invalid','a.onion',
  'a.test','a.alt','a..net','a.-b.net','_label.foo.net','foo.NET','foo.net.','a@b.net','a%2eb.net','a.net:443',
  'a.net/?q=1','a.net#x','foo.net&name=d.org','a'.repeat(64)+'.net', ('a.'.repeat(95))+'net']
for (const d of bad) {
  assert.equal(publicDomain(d),null,String(d))
  assert.equal(await verify(host,d),null)
}
assert.equal(await verify(host+'x',domain),null)
assert.equal(requests,0)
console.log('PASS',bad.length,'invalid/unsafe names; no requests')
const all=await Promise.all(Array.from({length:24},()=>verify(host,domain)))
assert(all.every(x=>x.name===domain && x.until===time+300000))
assert.equal(await verify(other,domain),null)
assert.equal(requests,3)
time+=300000
assert.equal((await verify(host,domain)).until,time+300000)
assert.equal(requests,6)
let owner=host
const move=domainVerifier({request:resolver((d,k)=>{
  if (k==='TXT')d.Answer[0].data=txt.replace(host,owner)
  if (k==='AAAA')d.Answer[0].TTL=2
}),now})
assert.equal((await move(host,domain)).until,time+2000)
owner=other
time+=2000
assert.equal(await move(host,domain),null)
assert.equal((await move(other,domain)).name,domain)
console.log('PASS bound identity, coalescing, shortest TTL, 300s maximum, DNS transfer')
const cases=[
 d=>d.Status=3, d=>d.TC=true,d=>d.CD=true,d=>d.Question[0].type=5,d=>d.Question.push(d.Question[0]),
 d=>d.Question[0].name='wrong',d=>d.Answer[0].name='elsewhere',d=>d.Answer[0].type=5,d=>d.Answer[0].TTL=0,
 d=>d.Answer.push({...d.Answer[0]}),d=>d.Answer=[],d=>d.Answer[0].data=txt.replace(domain,'someone.net'),
 d=>d.Answer[0].data=txt.replace(host,other),d=>d.Answer[0].data=txt+' ', d=>d.Answer[0].data=txt.slice(1,-1),
 (d,k)=>{if (k!=='TXT')d.Answer=[]},(d,k)=>{if(k==='AAAA')d.Status=2},
 ()=>new Response(null,{status:302,headers:{location:'https://elsewhere.invalid/'}}),
 ()=>new Response('{}'),()=>new Response(' '.repeat(16385),{headers:{'content-type':'application/dns-json'}}),
 ()=>{throw Error('DNS service offline')},
]
for(const ip of ['0.0.0.0','10.0.0.1','100.64.0.2','127.0.0.1','127.1','000.000.000.001','169.254.169.254',
 '168.63.129.16','172.16.0.255','192.168.0.2','192.0.2.1','198.18.0.1','203.0.113.1','224.0.0.1','255.255.255.255',
 '::','::1','fc00::1','fe80::1','::ffff:127.0.0.1','2001:db8::1','2002:7f00:1::1','2001:2::1','3fff::1','ff00::1',
 '64:ff9b::1','2606:4700::1111%en0'])cases.push((d,k)=>{
  if (k===(ip.includes(':')?'AAAA':'A'))d.Answer.push({...d.Answer[0],data:ip})
})
for(const change of cases){
  const test=domainVerifier({request:resolver(change),now})
  assert.equal(await test(host,domain),null)
  const n=requests
  assert.equal(await test(host,domain),null)
  assert.equal(requests,n)
}
let flip=false
const rebind=domainVerifier({request:resolver((d,k)=>{
  if(k==='A'){d.Answer[0].TTL=1;if(flip)d.Answer[0].data='10.0.0.1'}
}),now})
assert((await rebind(host,domain)).name===domain)
flip=true
time+=1000
assert.equal(await rebind(host,domain),null)
assert(allowed)
console.log('PASS',cases.length,'DNS/address/transport rejections, negative cache, rebind, fixed endpoint')
const start=requests
const limit=domainVerifier({request:resolver(()=>{throw Error('offline')}),now})
for(let i=0;i<100;i++)assert.equal(await limit(host,'room'+i+'.example.net'),null)
assert.equal(requests-start,64)
time+=60000
assert.equal(await limit(host,'room99.example.net'),null)
assert.equal(requests-start,65)
const concurrent=domainVerifier({request:resolver(()=>{throw Error('offline')}),now})
await Promise.all(Array.from({length:50},(_,i)=>concurrent(host,'room'+i+'.example.net')))
assert.equal(requests-start,69)
console.log('PASS active checks <=4, fresh lookups <=64/minute and bounded recovery')
