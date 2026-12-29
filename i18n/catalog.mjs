import {readFileSync as read,writeFileSync as write} from 'node:fs'
import {createHash} from 'node:crypto'
import {validCopy} from './static.js'
const json=file=>JSON.parse(read('i18n/'+file+'.json'))
const packs={}, index={site:[],app:[]}
const app=json('ui')
const en={...Object.fromEntries(Object.entries(app).filter(([,v])=>v)),...json('english')}
for(const [area,strings] of Object.entries({site:json('site'),app:Object.keys(app)})){
  let group=[]
  const flush=()=>{
    if(!group.length)return
    const id=createHash('sha256').update(JSON.stringify(group)).digest('hex').slice(0,16)
    if(packs[id])throw Error('duplicate group')
    packs[id]=group
    index[area].push(id)
    group=[]
  }
  for(const key of strings){
    if(group.length>=65 || Buffer.byteLength(JSON.stringify(group))+Buffer.byteLength(key)>4100)flush()
    group.push(key)
  }
  flush()
}
for(const [name,val] of Object.entries({packs,index,base:en}))write('i18n/'+name+'.json',JSON.stringify(val,null,2)+'\n')

// Review new dictionaries before adding them to this allowlist. An incomplete
// translation cannot be selected, even if it is in a saved preference.
const all=[...new Set([...Object.keys(app),...json('site')])]
const enabled=['ja']
for (const [tag,dict] of [['en',en],['zh-Hans',json('zh-Hans')]]) {
  const missing=all.filter(k=>!validCopy(k,dict[k],tag) &&
    !(tag==='en' && ['件','する'].includes(k) && dict[k]===''))
  if(missing.length) {
    console.error('Incomplete '+tag+' labels',missing)
    process.exitCode=1
  } else enabled.push(tag)
}
write('i18n/verified.json',JSON.stringify(enabled)+'\n')
console.log('Verified',all.length,'UI and website labels in',enabled.join(', '))
