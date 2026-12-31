// Keep the same device vault as direct messages, with disjoint room aliases.
// Never include private titles, links or group IDs in directory or relay calls.
import {privateRoom} from '../ui/private.js'

const id=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const alias=/^g_[\w-]{43}$/
function check(ok){ if(!ok)throw Error('403') }

export function invitation(value,origin) {
  let code=value.trim()
  if(code.includes('#join=')) {
    check(code.startsWith(origin+'/#join='))
    code=code.slice(origin.length+7)
  }
  const parts=code.split('.')
  check(parts.length===2 && id.test(parts[0]) && parts[1].length===72 &&
    id.test(parts[1].slice(0,36)) && id.test(parts[1].slice(36)))
  return {id:parts[0],code:parts[1]}
}

export function groupClient(api,account) {
  async function call(path,body={}) {
    try {
      const result=await api('dm',{path:'group/'+path,body})
      if(path.startsWith('read/')) {
        check(result.kind==='invite' && !result.viewerTargets && Array.isArray(result.events) &&
          result.events.length<=50 && Number.isSafeInteger(result.last) && result.last>=body.after &&
          (result.last===body.after || result.events.length))
        for (const e of result.events) {
          check(alias.test(e.author) && (e.action==='post' ? typeof e.cipher==='string' :
            ['approve','revoke'].includes(e.action) && alias.test(e.device) && typeof e.commit==='string'))
        }
      }
      return result
    }catch(e){throw Error(String(e.status||e.message))}
  }
  async function secure(room,action='preview',args={}) {
    check(id.test(room.id) && alias.test(room.self))
    const storage={dbName:'independent-dm-mls:'+account,localInvite:true,
      verifyRoster(data,status,change,device){
        const roster=data.members.slice()
        check(roster.length && roster.length<=8 && roster.every(v=>alias.test(v)) &&
          roster.includes(room.self) && (room.owner===(roster[0]===room.self)))
        if(change==='approve')roster.push(device)
        if(change==='revoke'){
          check(roster.indexOf(device)>0)
          roster.splice(roster.indexOf(device),1)
        }
        roster[0]='owner'
        check(status.active && status.memberCount===roster.length &&
          Object.keys(status.members).length===roster.length &&
          new Set(roster.map(v=>status.members[v]?.public).filter(Boolean)).size===roster.length)
      },
      async readDMReceipt(id,body){
        const e=(await call('read/'+id,{after:body.after})).events[0]
        return e?.action==='post' && e.sequence===body.after+1 && e.author===room.self &&
          e.op===body.ID && e.cipher===body.cipher && !!e.reaction===!!body.reaction
          ? {sequence:e.sequence,postedAt:e.postedAt}:null
      }}
    return privateRoom(call,room.self,room,action,args,storage)
  }
  return {
    list:()=>call('list'),
    async create(name){
      const room=await call('create',{name})
      await secure(room,'sync')
      return room
    },
    async issue(room){
      const code=crypto.randomUUID()+crypto.randomUUID()
      await call('invite/'+room.id,{code})
      return room.id+'.'+code
    },
    cancel:room=>call('cancel-invite/'+room.id),
    async preview(input,origin){
      const {id,code}=invitation(input,origin)
      const {name,self}=await call('preview/'+id,{code})
      check(alias.test(self) && typeof name==='string')
      return {name,id,code,self,owner:false}
    },
    request:room=>secure(room,'request',{code:room.code}),
    manage:(room,action,device)=>secure(room,action,{device}),
    read:room=>secure(room),
    send:(room,Text,ID=crypto.randomUUID(),reaction=false)=>secure(room,'post',{Text,ID,reaction}),
  }
}
