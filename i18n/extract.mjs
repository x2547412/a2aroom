// Only compile literal UI copy. Values from the network, drafts, contacts and
// user-generated strings never become translation requests.
import {parse} from '@babel/parser'
import {readFileSync,writeFileSync} from 'node:fs'
import {relative,resolve} from 'node:path'
import {parse as html} from 'parse5'
const japanese=/[ぁ-んァ-ヶ一-龠]/
const strings = new Map()
function source(ja,en) {
  // esbuild loads in parallel. Explicit ui(ja,en) calls keep their own
  // contextual wording. Pick a stable fallback for plain copies.
  const previous=strings.get(ja)
  if(previous===undefined || (en && (!previous || en<previous)))strings.set(ja,en||'')
}
function translate(file) {
  const code=readFileSync(file,'utf8')
  const ast=parse(code,{sourceType:'module',plugins:['jsx','typescript']})
  if(file.endsWith('privacyLabels.ts')) {
    const labels=ast.program.body[0].declaration.declarations[0].init.expression.properties
    for(const entry of labels)source(...entry.value.elements.map(n=>n.value))
    return
  }
  const edits=[]
  function visit(n,p) {
    if(!n || typeof n.type!=='string')return
    // These controls already supply reviewed copy in all three languages.
    // Translating a Chinese literal again would treat it as a Japanese key.
    if(n.type==='CallExpression' && n.arguments.length===3 &&
      (((n.callee.name==='t' || n.callee.name==='authText') &&
        /[/](?:Independent[^/]*|device-service|SignInMethods|Withdrawal|Stage|Username|RoomMembers|OwnerDM|Guest|ConversationFields|ReplicaStorage|ReplicaRoute|ReplicaCreate|IntroDialog|DMSafety)[.]jsx$/.test(file)) ||
       (n.callee.name==='phrase' && file.endsWith('/IndependentDM.jsx'))))return
    if(n.type==='CallExpression' && n.callee.name==='ui') {
      const [a,b]=n.arguments
      if(a?.type==='StringLiteral') {
        const en=b?.type==='ObjectExpression' ? Object.fromEntries(b.properties.map(p=>[p.key.name,p.value.value])) : b?.value
        source(a.value,en)
      }
      return
    }
    if(n.type==='StringLiteral' || n.type==='JSXText') {
      if(file.endsWith('Stickers.tsx') && p.key?.name==='label')return
      const jsx=n.type==='JSXText'
      const val=jsx?n.value.replace(/\s*\n\s*/g,' ').trim():n.value
      if(!japanese.test(val) || val.includes('[添付]') || val.startsWith('[スタンプ') ||
        p.key===n || p.type==='ImportDeclaration' || p.type==='TSLiteralType' ||
        p.type==='RegExpLiteral' || p.type==='JSXAttribute' && !['placeholder','label','aria-label','alt','title','description','message','note','hint','empty','text'].includes(p.name?.name) ||
        /^(スタンプ|添付|削除済み|匿名で参加する|利用規約|プライバシーポリシー)$/.test(val) && file.endsWith('Join.jsx') && !jsx ||
        (p.type==='CallExpression' && ['startsWith','endsWith','includes','split','replace','match'].includes(p.callee.property?.name)) ||
        (p.type==='BinaryExpression' && ['===','!==','==','!='].includes(p.operator)))return
      const t='__copy('+JSON.stringify(val)+')'
      const lead=jsx && /^ +[^\s]/.test(n.value)?' ':''
      const trail=jsx && /[^\s] +$/.test(n.value)?' ':''
      edits.push([n.start,n.end,jsx||p.type==='JSXAttribute'?lead+'{'+t+'}'+trail:t])
      source(val)
    }
    for(const key in n) {
      const child=n[key]
      if(Array.isArray(child))child.forEach(c=>visit(c,n))
      else if(child && typeof child==='object')visit(child,n)
    }
  }
  visit(ast.program)
  let out=code
  for(const [a,b,v] of edits.sort((a,b)=>b[0]-a[0]))out=out.slice(0,a)+v+out.slice(b)
  if(edits.length)out='import {ui as __copy} from '+JSON.stringify(resolve('ui/language.ts'))+';\n'+out
  return {contents:out,loader:file.split('.').pop()}
}
export const hostCopyPlugin={name:'static-copy',setup(builder){
  builder.onLoad({filter:/\/ui\/([^/]+\/)?[^/]+\.(jsx|tsx|ts|js)$/},({path})=>{
    if(!/^(ui\/(parity\/)?[^/]+\.(jsx|tsx)|ui\/(language|parity\/privacyLabels)\.ts|ui\/(room-order|service-documents)\.js)$/.test(relative(process.cwd(),path)))return
    return translate(path)
  })
}}
export const copyPlugin={name:'static-copy',setup(builder){
  hostCopyPlugin.setup(builder)
  builder.onEnd(({errors})=>{
    if(!errors.length)writeFileSync('i18n/ui.json',JSON.stringify(Object.fromEntries([...strings].sort(([a],[b])=>a<b?-1:1)),null,2)+'\n')
  })
}}
export function siteCatalog(pages){
  const keys = new Set()
  function walk(n){
    if(['script','svg','style','template'].includes(n.tagName))return
    const value=n.value?.trim()
    if(value && japanese.test(value))keys.add(value)
    for(const a of n.attrs || [])if(['aria-label','alt','content'].includes(a.name) && japanese.test(a.value))keys.add(a.value)
    for(const c of n.childNodes||[])walk(c)
  }
  pages.forEach(page=>walk(html(page)))
  for(const v of ['アニメーションを一時停止','コピーしました','選択した文字を手動でコピーしてください'])keys.add(v)
  writeFileSync('i18n/site.json',JSON.stringify([...keys],null,2)+'\n')
}
