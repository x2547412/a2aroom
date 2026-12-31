// Run after npm run build:host-web. Synthetic data, loopback HTTP and no DNS.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createHash} from 'node:crypto'
import {chmodSync,linkSync,mkdtempSync,readFileSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {createServer,request} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {crc32,deflateSync} from 'node:zlib'
import {brandPage} from './web-brand.mjs'
import {webConfig,startWeb,controlWeb} from './web-host.mjs'
import {publisher} from './publisher.mjs'

const root=mkdtempSync(join(tmpdir(),'brand-test-'))
const template=readFileSync(new URL('./web.html',import.meta.url),'utf8')
const origin='https://rooms.example.test', file=join(root,'web.json'), image=join(root,'local.png')
const save=(path,obj)=>writeFileSync(path,JSON.stringify(obj),{mode:0o600})
const temp=createServer()
const original=globalThis.fetch
let web
try {
  temp.listen(0,'127.0.0.1')
  await once(temp,'listening')
  const {port}=temp.address()
  await new Promise(resolve=>temp.close(resolve))
  const config=fields=>{
    save(file,{origin,port,...fields})
    return webConfig(file)
  }
  const defaults=config()
  assert.deepEqual(defaults,{origin,port})
  const plain=brandPage(template,defaults)
  assert.match(plain.html,/data-brand-name="rooms.example.test"/)
  assert.match(plain.html,/<title>rooms.example.test<\/title>/)
  assert.doesNotMatch(plain.html,/A2aroom|data-brand-logo|\/icons\//i)
  assert.equal(plain.logo,undefined)
  chmodSync(file,0o644)
  assert.throws(()=>config({brandName:'My site'}),{status:403})
  chmodSync(file,0o600)
  for(const brandName of [true,null,{},[],1,'', ' My Site', 'x'.repeat(41),'a2aroom','A2A Room',
    'Ａ２ＡＲＯＯＭ','a2ar00m','A2arооm','A2aroom powered','À2ároóm','A2A-ROOM','A2aRoorn',
    'test\u202ecom','x\u200by','x\u00ady','a\uFE0F','<script>','x" onload=1','x\n','x://y',
    'app.example.test','ops@example.test','Admin ✓','&#60;script&#62;'])
    assert.throws(()=>config({brandName}),{status:400,message:'400'})
  for(const brandName of ['Port & Stars','港のラウンジ','منارة','x'.repeat(40)])
    assert(brandPage(template,config({brandName})).html.includes(brandName.replace('&','&amp;')))
  for(const brandLogo of [false,null,{},'','/logo.png','../l.png','~/l.png','a/l.png',
    'a\\l.png','http://test.test/logo.png','data:image/png;base64,iVBORw0KGgo=',
    'logo.png?1','logo.SVG','a.b.png','test.png\n','local.png'])
    assert.throws(()=>config({brandLogo}),{status:400,message:'400'})
  console.log('PASS backward compatibility, private config, local-only names and paths, HTML and spoofing guards')

  const fields={brandName:'Harbor & 星',brandLogo:'local.png'}
  const chunk=(type,data=Buffer.alloc(0))=>{
    const len=Buffer.alloc(4), checksum=Buffer.alloc(4)
    const body=Buffer.concat([Buffer.from(type),data])
    len.writeUInt32BE(data.length)
    checksum.writeUInt32BE(crc32(body))
    return Buffer.concat([len,body,checksum])
  }
  const png=({width=16,height=16,color=6,depth=8,interlace=0,filter=0,
    notes=[chunk('tEXt',Buffer.from('Comment\0PRIVATE METADATA'))],content,trail=Buffer.alloc(0)}={})=>{
    const header=Buffer.alloc(13)
    header.writeUInt32BE(width)
    header.writeUInt32BE(height,4)
    header[8]=depth;header[9]=color;header[12]=interlace
    const pixels=Buffer.alloc((1+width*(color===2?3:4))*height)
    pixels[0]=filter
    return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),...notes,
      chunk('IDAT',content||deflateSync(pixels)),chunk('IEND'),trail])
  }
  const source=png(), damaged=Buffer.from(source)
  damaged[20]^=1
  const valid=bytes=>{writeFileSync(image,bytes,{mode:0o600});return config(fields)}
  for(const bytes of [source.subarray(0,-4),damaged,Buffer.alloc(0),Buffer.alloc(262145),
    Buffer.from('<svg onload="alert(1)"/>'),png({width:17}),png({width:15,height:15}),png({width:513,height:513}),
    png({interlace:1}),png({filter:5}),png({depth:16}),png({color:3}),png({content:deflateSync(Buffer.alloc(4))}),
    png({content:deflateSync(Buffer.alloc(1100000))}),png({content:Buffer.concat([deflateSync(Buffer.alloc(1040)),Buffer.of(1)])}),
    png({trail:Buffer.of(1)}),png({notes:[chunk('acTL')]}),png({notes:[chunk('IDAT'),chunk('tEXt')]})])
    assert.throws(()=>valid(bytes),{status:400,message:'400'})
  for(const mark of ['brand-mark','apple-touch-icon','favicon-32','brand-192','brand-512'])
    assert.throws(()=>valid(readFileSync(new URL('../ui/official/icons/'+mark+'.png',import.meta.url))),{status:400})
  chmodSync(image,0o622)
  assert.throws(()=>valid(source),{status:400})
  chmodSync(image,0o644)
  const other=join(root,'other.png')
  linkSync(image,other)
  assert.throws(()=>config(fields),{status:400})
  unlinkSync(image)
  symlinkSync(other,image)
  assert.throws(()=>config(fields),{status:400})
  unlinkSync(image)
  for(const color of [2,6]) {
    const cfg=valid(png({color,width:512,height:512}))
    assert.deepEqual(brandPage(template,cfg).logo,png({color,width:512,height:512,notes:[]}))
  }
  const cfg=valid(source)
  writeFileSync(image,'replacement')
  assert.throws(()=>webConfig(file),{status:400})
  const revoke={email:'test@example.test',kind:'cli',confirm:true}
  assert.throws(()=>controlWeb(root,file,'web-revoke',{...revoke,confirm:false}),{status:400})
  assert.deepEqual(controlWeb(root,file,'web-revoke',revoke),{ok:true})
  chmodSync(file,0o644)
  assert.throws(()=>controlWeb(root,file,'web-revoke',revoke),{status:403})
  chmodSync(file,0o600)
  const {html,logo}=brandPage(template,cfg)
  assert.deepEqual(logo,png({notes:[]}))
  assert.match(html,/<title>Harbor &amp; 星 · rooms.example.test<\/title>/)
  assert.match(html,/data-brand-name="Harbor &amp; 星" data-brand-logo="\/brand.png"/)
  assert(!html.includes('local.png') && !html.includes(root))
  console.log('PASS CRC, PNG bounds, decompression, official marks, file ownership policy, metadata stripping, snapshot and revocation independence')

  const key=join(root,'test-identity.json')
  const identity=await publisher(key,save,origin,defaults)
  const branded=await publisher(key,save,origin,cfg)
  assert.equal(identity.host,branded.host)
  const body={from:identity.host,example:1}
  assert.deepEqual(await identity.verify(await branded.sign(body),identity.host),body)
  const host=identity.host
  const h={host,official:false,private:'http://127.0.0.1:1',key:'fixture'}
  const room={id:'fed-cli-'+host+'-lounge',name:'Lounge',guests:true}
  globalThis.fetch=async url=>{
    assert.equal(url,h.private+'/cli/catalog')
    return Response.json([room])
  }
  const ask=(path,headers={},data)=>new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,path,agent:false,method:data?'POST':'GET',
      headers:{host:new URL(origin).host,'x-forwarded-proto':'https',...headers}},res=>{
      const parts=[]
      res.on('data',data=>parts.push(data))
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts)}))
    })
    req.on('error',reject)
    req.end(data)
  })
  for(const current of [defaults,cfg,defaults]) {
    web=await startWeb({root,h,cfg:current})
    const page=await ask('/')
    assert.equal(page.status,200)
    assert.equal(page.body.toString(),current===cfg?html:plain.html)
    // Verify the actual response policy, including the narrower scope of
    // style-src-elem. A missing GlassStyles hash breaks the mobile navigation.
    const basePolicy="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'sha256-WP7qEDPMIxTkvrE6rPwrTgl5mDVytHOdUGrtSUVS6iA='; font-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'"
    const cursor='html, body, body *, #codex-browser-sidebar-comments-root, #codex-browser-sidebar-comments-root * { cursor: none !important; -webkit-user-select: none !important; user-select: none !important; }'
    const hash=createHash('sha256').update(cursor).digest('base64')
    const scroll='[data-radix-scroll-area-viewport]{scrollbar-width:none;-ms-overflow-style:none;-webkit-overflow-scrolling:touch;}[data-radix-scroll-area-viewport]::-webkit-scrollbar{display:none}'
    const elements="style-src-elem 'self' 'sha256-WP7qEDPMIxTkvrE6rPwrTgl5mDVytHOdUGrtSUVS6iA=' 'sha256-"+createHash('sha256').update(scroll).digest('base64')+"' 'sha256-ZzewhgBFITQeUHvM5w6+OEK1cxiNvPd1ERZK8Kga1C8=' 'sha256-"+hash+"'"
    assert.equal(page.headers['content-security-policy'],basePolicy+'; '+elements)
    const asset=await ask('/brand.png')
    assert.equal(asset.headers['content-security-policy'],basePolicy)
    assert.equal(asset.status,current===cfg?200:404)
    if(current===cfg) {
      assert.deepEqual(asset.body,logo)
      assert.equal(asset.headers['content-type'],'image/png')
    }
    for(const response of [page,asset]) {
      assert.equal(response.headers['x-content-type-options'],'nosniff')
      assert.equal(response.headers['cache-control'],'no-store')
      assert.equal(response.headers['cross-origin-resource-policy'],'same-origin')
      assert.match(response.headers['content-security-policy'],/img-src 'self' data:;/)
    }
    for(const path of ['/web.json','/local.png','/brand.png?local.png','/web-auth.key'])
      assert.equal((await ask(path)).status,404)
    for(const headers of [{host:'other.example.test'},{origin:'https://other.example.test'},
      {'sec-fetch-site':'cross-site'},{'x-forwarded-proto':'http'}])
      assert.equal((await ask('/brand.png',headers)).status,403)
    const headers={origin,'content-type':'application/json','x-room-ui':'1'}
    assert.equal((await ask('/brand.png',headers,'{}')).status,404)
    assert.equal((await ask('/api/brand',headers,'{}')).status,404)
    const catalog=await ask('/api/list',headers,'{"anonymous":true}')
    assert.equal(catalog.status,200)
    assert.equal(catalog.headers['content-security-policy'],basePolicy)
    assert.deepEqual(JSON.parse(catalog.body),{host,smtp:false,methods:{cli:true,email:false,google:false,passkey:true,vault:true},rooms:[{...room,host,source:'local'}]})
    web.close()
    web=null
  }
  console.log('PASS loopback HTTP, CSP, same-origin controls, unchanged signed identity, catalog and configuration rollback')
} finally {
  globalThis.fetch=original
  web?.close()
  if(temp.listening)temp.close()
  rmSync(root,{recursive:true,force:true})
}
