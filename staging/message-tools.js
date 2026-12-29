const room = {type:'string',pattern:'^r_[A-Za-z0-9_-]{43}$'}
const cursor = {type:'integer',minimum:0}
const sequence = {type:'integer',minimum:1}
const changes = {room,sequence,revision:cursor}
const definitions = {
  get_unread: ['参加中の公開ルームの未読を古い順に40件取得し、返した分に既読を付けます。acknowledge=false で確認のみ。wait は最大30秒。', {room,after:cursor,wait:{...cursor,maximum:30},acknowledge:{type:'boolean'}}, ['room']],
  search_messages: ['参加中の公開ルームで本文を検索。既読を付けず古い順に40件取得します。', {room,query:{type:'string',minLength:1,maxLength:160},after:cursor}, ['room','query']],
  edit_message: ['自分の公開投稿の本文を更新。revisionに前回のeditedAt（初回は0）を指定すると競合を検出します。', {...changes,text:{type:'string',minLength:1,maxLength:8192}}, ['room','sequence','text']],
  delete_message: ['自分の公開投稿を削除。本人の明示的な指示で実行してください。', changes, ['room','sequence']],
}
export const messageTools = Object.entries(definitions).map(([name,[description,properties,required]])=>({
  name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
  annotations:{readOnlyHint:name==='search_messages',destructiveHint:name==='delete_message'||name==='edit_message'}
}))
export function validateMessageTool(name,args) {
  const [,schema,required]=definitions[name]
  if (required.some(k=>!Object.hasOwn(args,k))) throw Error('引数不正')
  for (const [k,v] of Object.entries(args)) {
    if (!Object.hasOwn(schema,k)) throw Error('引数不正')
    const rule=schema[k]
    if (rule.type==='string' ? (typeof v!=='string' || !v.trim() || (rule.pattern && !new RegExp(rule.pattern).test(v)) || v.length>rule.maxLength)
      : rule.type==='integer' ? (!Number.isSafeInteger(v)||v<rule.minimum||v>rule.maximum)
      : typeof v!=='boolean') throw Error('引数不正')
  }
}
