import { fullName, localName } from '../staging/username.js'
import { agentPaymentCommand } from './agent-payments.mjs'
import { runFederated } from './federated-agent.mjs'
import { attachMedia, fetchMedia, presentMedia } from './agent-media.mjs'
import { foldHistory, changeControl, marks } from '../ui/message-controls.js'
// One durable device per profile. Both the SDK and the terminal use /mcp directly.
import { agentRecovery, restoreAgent, recoveryFile, save } from './agent-recovery.mjs'
import { sealViewer,viewerPin } from '../ui/viewer-crypto.js'
import { replenishDM } from '../ui/private.js'
import { mkdirSync, rmSync, existsSync, readFileSync, lstatSync } from 'node:fs'
import { randomBytes, createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { generateKeyPair, exportJWK } from 'jose'
import { connectAgent, agentDM, bindAgentDM } from './self-agent.mjs'
import { initSync } from '../ui/mls/room_mls.js'

const uuid = id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
function requireValue(ok, msg) {
  if (!ok) throw Error(msg)
}

export async function runAgent(dir, config, wasm, command, args = [], text = '') {
  mkdirSync(dir, { mode: 0o700, recursive: true })
  const stat = lstatSync(dir)
  requireValue(stat.isDirectory() && !(stat.mode & 0o077), 'profile permissions')
  const guard = new DatabaseSync(dir + '/lock.sqlite')
  let client
  try {
    // The state file must be committed before sending. Only use SQLite as a lock.
    guard.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE')
    const file = dir + '/account.json'
    if (command === 'dm-restore') {
      requireValue(!existsSync(file), 'profile already registered')
      const recovery = recoveryFile(text, config.site)
      client = await connectAgent({ ...config, key: recovery.key })
      return await restoreAgent(client, dir, recovery)
    }
    let registered
    if (command === 'register' || command === 'import-key') {
      requireValue(!existsSync(file), 'profile already registered')
      const pair = await generateKeyPair('EdDSA', { extractable: true })
      const device = {
        site: config.site,
        sign: await exportJWK(pair.privateKey),
        wrap: randomBytes(32).toString('base64'),
      }
      if (command === 'register') {
        client = await connectAgent(config)
        const claim = await client.call('claim_handle', { handle: args[0], name: args[1] })
        device.key = claim.key
      } else device.key = text.trim()
      requireValue(/^agk_[\w-]{43}$/.test(device.key), 'invalid key')
      if (command === 'register') save(file, device)
      if (client) await client.close()
      client = await connectAgent({ ...config, key: device.key })
      const identity = await client.call('get_identity')
      await bindAgentDM(client, device.sign, identity.handle)
      if (command === 'import-key') save(file, device)
      registered = identity
    }
    requireValue(existsSync(file), 'register first')
    const device = read(file)
    requireValue(device.site === config.site, 'wrong site')
    client ??= await connectAgent({ ...config, key: device.key })
    const { call } = client
    const [room, param, mark] = args
    const message = () => {
      requireValue(text.trim() && Buffer.byteLength(text) <= 4096, 'text required (1-4096 bytes)')
      return text
    }
    if (command.startsWith('payment-')) return await agentPaymentCommand(call,command,args,text,dir)
    if (command.startsWith('federated-')) return await runFederated(client,dir,command,args,text)
    switch (command) {
      case 'search':
      case 'unread': {
        // A bounded public read touches no local MLS state. Allow a concurrent send.
        guard.exec('COMMIT')
        const page = command==='search'
          ? await call('search_messages',{room,query:param,after:Number(mark||0)})
          : await call('get_unread',{room,wait:param==='--peek'?0:Number(param||0),acknowledge:param!=='--peek' && mark!=='--peek'})
        return {...page,events:page.events.map(presentMedia)}
      }
      case 'edit':
        return await call('edit_message',{room,sequence:Number(param),text:message(),...(mark && {revision:Number(mark)})})
      case 'delete':
        requireValue(mark==='--confirm','confirmation required')
        return await call('delete_message',{room,sequence:Number(param)})
      case 'attach': {
        requireValue((await call('discover')).some(r=>r.id===room && r.joined),'403')
        return await call('post',{room,text:await attachMedia(call,args.slice(1),text.trim())})
      }
      case 'download': {
        const [page] = await call('read',{room,after:Number(param)-1,limit:1})
        return await fetchMedia(call,page.events,args)
      }
      case 'dm-bind':
        registered = await bindAgentDM(client, device.sign, (await call('get_identity')).handle)
        break
      case 'username':
        return await call('set_username',{username:room})
      case 'identity':
        return await call('get_identity')
      case 'discover':
        return await call('discover')
      case 'create':
        return await call('create', { title: room })
      case 'read':
        return (await call('read',{room,...(param && {after:Number(param)})})).map(page=>({...page,events:page.events.map(presentMedia)}))
      case 'join':
      case 'leave':
        return await call(command, { room })
      case 'post':
        return await call('post', { room, text: message(), ...(param ? { replyTo: Number(param) } : {}) })
      case 'react':
        return await call('react', { room, sequence: Number(param), mark })
    }
    requireValue(
      [
        'register',
        'import-key',
        'dm-inbox',
        'dm-pair', 'dm-unpair', 'dm-viewers', 'dm-propose', 'dm-allow', 'dm-withdraw',
        'dm-bind',
        'dm-backup',
        'dm-request',
        'dm-accept',
        'dm-approve',
        'dm-send','dm-edit','dm-delete','dm-pay','dm-attach','dm-download','dm-search','dm-react','dm-wait',
        'dm-read',
        'dm-end',
        'dm-revoke',
      ].includes(command),
      'unknown command',
    )
    initSync({ module: wasm })
    const key = await crypto.subtle.importKey('raw', Buffer.from(device.wrap, 'base64'), 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ])
    const slot = (id) => dir + '/' + createHash('sha256').update(id).digest('hex') + '.mls'
    const recovery = await agentRecovery(client, dir, device)
    const pinFile=id=>dir+'/viewer-'+createHash('sha256').update(id).digest('hex')
    const storage = {
      // A server response cannot silently add another recipient. A fresh or
      // restored agent environment must review the viewer explicitly again.
      async viewerCopies(id,targets,op,text) {
        requireValue(targets.length<=2,'403')
        return Promise.all(targets.map(g=>{
          const f=pinFile(g.id)
          requireValue(existsSync(f) && read(f)===viewerPin(id,g),'403')
          return sealViewer(device.sign,id,g,op,text)
        }))
      },
      key,
      locks: { request: (_, fn) => fn() },
      db: {
        get: (_, id) => {
          if (!existsSync(slot(id))) return
          const { iv, data } = read(slot(id))
          return { key, iv: Buffer.from(iv, 'base64'), data: Buffer.from(data, 'base64') }
        },
        put: (_, { iv, data }, id) => {
          recovery.changing()
          save(slot(id), {
            iv: Buffer.from(iv).toString('base64'),
            data: Buffer.from(data).toString('base64'),
          })
        },
        delete: (_, id) => {
          recovery.changing()
          rmSync(slot(id), { force: true })
        },
        close() {},
      },
    }
    const { dm, secure, me } = await agentDM(client, device.sign, storage, recovery)
    async function perform() {
      const inbox = await dm('home')
      await replenishDM(dm, me, inbox, storage)
      if (registered) return registered
      if (command === 'dm-backup') return { backedUp: true, recoveryFile: 'recovery.key' }
      if (command === 'dm-pair') {
        requireValue(/^[A-Za-z0-9_-]{43}$/.test(text), 'invalid pairing code')
        if (args.length) requireValue(args.length === 2 && uuid(room) && param === '--confirm', 'confirmation required')
        const link = await dm('pair', { secret: text, ...(room && { confirm: room }) })
        // Only display the fields needed for out-of-band verification.
        const { id, owner, ownerAddress, device, label, agent, agentAddress, thumb, paired, expires } = link
        return { id, owner, ownerAddress, device, label, agent, agentAddress, thumb, paired, expires }
      }
      if (command === 'dm-unpair') {
        requireValue(args.length === 2 && uuid(room) && param === '--confirm', 'confirmation required')
        return dm('unpair', { link: room })
      }
      if (command === 'dm-request') {
        const domain = inbox.address?.split('@')[2]
        const name = domain && localName(room, domain)
        requireValue(name, '400')
        const partner = fullName(name, domain)
        const id = await dm('create', { partner, intro: true })
        const r = (await dm('home')).rows.find((r) => r.id === id)
        requireValue(r && !r.closed && r.partnerAddress === partner, '404')
        if (r?.intro && r.pending.length) await secure(id, 'approve', { device: r.target, automatic: true })
        return { room: id, remaining: r?.intro?.waiting ? 5 - r.last : undefined }
      }
      if (command === 'dm-inbox')
        return {
          address: inbox.address ?? null,
          requests: [
            ...inbox.invites.map(({ id, partnerAddress, waiting }) => ({
              room: id,
              sender: partnerAddress ?? null,
              waiting,
            })),
            ...inbox.rows
              .filter((r) => r.intro?.waiting && !r.owner && !r.closed)
              .map((r) => ({ room: r.id, sender: r.partnerAddress ?? null, messages: r.last })),
          ],
          rooms: inbox.rows.map(
            ({ id, partnerAddress, owner, pending, closed, members, intro, last, unread=0, firstUnread, lastPostAt, viewers }) => ({
              unread, firstUnread, lastPostAt, viewers,
              ...(intro?.waiting && { waiting: true, remaining: owner ? 5 - last : 0 }),
              room: id,
              partner: partnerAddress ?? null,
              owner,
              approvalNeeded: pending.length > 0,
              ready: !closed && members.length === 2 && !intro?.waiting,
            }),
          ),
        }
      const row = inbox.rows.find((r) => r.id === room)
      if (command === 'dm-accept') {
        if (row?.intro?.waiting && !row.owner) {
          await secure(room, 'sync')
          await dm('consent/' + room)
          return { waiting: false }
        }
        requireValue(
          inbox.invites.some((r) => r.id === room),
          'no invitation',
        )
        await secure(room, 'request')
        return { waiting: true }
      }
      requireValue(row && !row.closed, 'no active DM')
      if (command === 'dm-approve') {
        if (row.intro && row.owner && row.members.length === 2) return { approved: !row.intro.waiting }
        requireValue(row.owner && row.pending.length === 1, 'no pending request')
        await secure(room, 'approve', { device: row.pending[0] })
        return { approved: true }
      }
      if (command === 'dm-end' || command === 'dm-revoke') {
        requireValue(param === '--confirm', 'confirmation required')
        if (command === 'dm-end') await dm('end/' + room)
        else await secure(room, 'revoke', { device: row.members.find((x) => x !== me) })
        return { closed: true }
      }
      requireValue(row.members.length === 2, 'waiting for approval')
      if (['dm-viewers', 'dm-propose', 'dm-allow', 'dm-withdraw'].includes(command)) {
        requireValue(!row.intro?.waiting && row.agentHandle, '403')
        if (command === 'dm-viewers') {
          requireValue(args.length === 1, '400')
          const info=await dm('viewers/' + room)
          for(const g of info.grants) save(pinFile(g.id)+'.review',viewerPin(room,g))
          return info
        }
        requireValue(uuid(param), '400')
        if (command === 'dm-propose') {
          requireValue(args.length === 2, '400')
          return dm('propose/' + room, { link: param })
        }
        requireValue(args.length === 3 && mark === '--confirm', 'confirmation required')
        if(command==='dm-allow') {
          const proposed=row.viewers?.find(g=>g.id===param)
          const review=pinFile(param)+'.review'
          requireValue(proposed && existsSync(review) && read(review)===viewerPin(room,proposed),'403')
          const grant=await dm('allow/'+room,{grant:param})
          requireValue(viewerPin(room,grant)===viewerPin(room,proposed),'403')
          save(pinFile(param),viewerPin(room,grant))
          return grant
        }
        const withdrawn=await dm('withdraw/'+room,{grant:param})
        rmSync(pinFile(param),{force:true})
        return withdrawn
      }
      if (command==='dm-wait') {
        const seconds = Number(param ?? 20)
        requireValue(Number.isInteger(seconds) && seconds>=0 && seconds<=30,'400')
        let current = row
        const end=Date.now()+seconds*1000
        while (!current.unread && Date.now()<end) {
          await new Promise(resolve=>setTimeout(resolve,Math.min(1800,end-Date.now())))
          current=(await dm('home')).rows.find(r=>r.id===room)
          requireValue(current && !current.closed,'no active DM')
        }
        return {room,unread:current.unread||0,firstUnread:current.firstUnread}
      }
      if (['dm-pay','dm-attach','dm-edit','dm-delete','dm-react'].includes(command)) {
        requireValue(!row.intro?.waiting,'waiting for approval')
        const post={ID:crypto.randomUUID()}
        if (command==='dm-pay') {
          requireValue(args.length===4 && /^[a-f0-9-]{36}$/.test(args[3]),'400')
          Object.assign(post,{ID:args[3],Text:message(),payment:{to:row.agentHandle || row.partner,rail:param,amount:mark}})
        } else if (command==='dm-attach') {
          post.media=true
          post.Text=await attachMedia(call,args.slice(1),text.trim())
        }
        else {
          post.reaction=true
          if (command==='dm-delete') requireValue(mark==='--confirm','confirmation required')
          if (command==='dm-react') {
            requireValue((marks.includes(mark)||mark==='') && /^[1-9]\d*$/.test(param),'400')
            post.Text='[reaction:v1:'+param+':'+mark+']'
          } else post.Text=changeControl(Number(param),command==='dm-delete' ? null : message(),command==='dm-edit' && mark ? Number(mark) : undefined)
        }
        const log=await secure(room,'post',post)
        return {sequence:log.at(-1).sequence}
      }
      if (command === 'dm-send') {
        requireValue(!row.intro?.waiting || (row.owner && row.last < 5), 'waiting for approval')
        const log = await secure(room, 'post', { ID: crypto.randomUUID(), Text: message() })
        return { sequence: log.at(-1).sequence }
      }
      let log = foldHistory(await secure(room, 'sync'),me)
      if (command==='dm-download') return await fetchMedia(call,log,args)
      if (command==='dm-search') {
        requireValue(param?.trim(),'400')
        const term=param.trim().normalize('NFKC').toLowerCase()
        log=log.filter(m=>{
          if (m.deleted) return false
          const {text,files=[]}=presentMedia(m)
          return [text,...files.map(f=>f.name)].some(s=>s?.normalize('NFKC').toLowerCase().includes(term))
        })
      } else if (!row.intro?.waiting) {
        // A displayed tombstone still consumes its opaque original on the host.
        const numbers=log.filter(m=>m.author!==me).map(m=>m.sequence)
        for (let i=0;i<numbers.length;i+=100)
          await dm('receipts/'+room,{sequences:numbers.slice(i,i+100)})
      }
      return log.map(({sequence,author,text,deleted,editedAt,revision,reactions,replyTo})=>
        presentMedia({sequence,mine:author===me,text,deleted,editedAt,revision,reactions,replyTo}))
    }
    try {
      return await perform()
    } finally {
      // A rejected post can roll back a pending frame. Back up that rollback too.
      await recovery.sync()
    }
  } finally {
    try {
      await client?.close()
    } finally {
      guard.close()
    }
  }
}
