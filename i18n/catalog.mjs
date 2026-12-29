import {readFileSync as read,writeFileSync as write,existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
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
