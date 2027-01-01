import {isAccount} from './account-kind.js'
import { currentPrincipal, sharedList, retireIdentity, verifyWithdrawal, withdraw, continueWithdrawal } from './withdrawal'
import { changeMessage } from './message-changes'
import { paymentMentions } from '../ui/payment-recipients.js'
import { mediaRequest } from './media'
import { inboxSummary, publicEvent, currentAgent, queryPublic, wakeReaders } from './inbox'
import { readAgentArchive } from './agent-archive'
import { readReceipts } from './read-receipts'
import {tenantDispatch,tenantList} from './tenant-store.js'
import {operate} from './catalog-store.js'
import {endpoint} from './catalog.js'
import { address, externalRefs, enroll, mint, placement as makeHost, stable } from './mesh.js'
import { configure, notifications, receive } from './notifications.js'
import { chatCards, payment, onStripeEvent, checkTransfers } from './payments'
import * as relay from './relay'
import { mailbox } from './support'
import { direct } from './direct'
import { dmAddresses } from './dm-addresses.js'
import { linkDevice,side } from './device-link.js'
import { memberPage, roomPreview, mentionCandidates } from './room-members'
import { visiblePost, react, reactionSummary } from './reactions'
import { acceptsGuest, guestRequest, hostGuests, directPublic } from './guest'
import { publicKey, proof, syncSite, visibleSites, scheduleSync, refreshDirectory } from './federation'
import { agentPath } from './display'
import { mcp } from './mcp'
import { managedAgent } from './managed-agent'
import { processRealm } from './realm'
import {prepareViewer,expireViewerGeneration,expireViewerDevice} from './viewers'
import {verifyDevice,revokeDevice} from './device-settings'
import { vault } from './vault'
import { socialProfile } from './social'
import { origin, customOrigin } from './access'
import {assignName,localName,fullName,siteName,addressed,mentioned} from './username.js'
const domain=siteName(customOrigin)
import { providers, begin, finish } from './oauth'
import { DurableObject } from 'cloudflare:workers'
const placement = room => room.host
const isShared = room => !!(room?.guestCreated || room?.directCreated)
const uuid = () => crypto.randomUUID()
const check = (condition, status = 400) => {
  if (!condition) throw new Response(null, { status })
}
function field(x, n, required = true) {
  check(typeof x === 'string' && x.length <= n && (!required || x.trim()))
  return x.trim()
}
function wire(x) {
  check(
    typeof x === 'string' && x.length <= 120000 && /^[A-Za-z0-9+/]+={0,2}$/.test(x) && atob(x).length > 32,
  )
  return x
}
const json = (data, headers = {}) =>
  Response.json(data, { headers: { 'Cache-Control': 'no-store', ...headers } })
const token = () => uuid() + uuid()
async function hash(s) {
  return btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))),
    ),
  )
}
export class RoomHost extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS records(k TEXT PRIMARY KEY,v TEXT);
      CREATE TABLE IF NOT EXISTS post_reads(room TEXT,seq INTEGER,reader TEXT,PRIMARY KEY(room,seq,reader));
      CREATE TABLE IF NOT EXISTS events(room TEXT,seq INTEGER,op TEXT,body TEXT,PRIMARY KEY(room,seq),UNIQUE(room,op));`)
  }
  googlePrincipal(subject,started) { return currentPrincipal(this,subject,started) }
  withdrawalRooms(owner) { return sharedList(this,owner) }
  retireIdentity(job) { return retireIdentity(this,job) }
  retiredMember(id) { return !!(this.get('retired-member:'+id) || this.get('browser-dm:'+id) || this.get('principal:'+id)) }
  projectRooms(rows) {return externalRefs(this,rows)}
  async localHost(slot='primary',name='alpha') {
    return {...await makeHost(this,slot,name),local:true,operator:'A2aroom 運営'}
  }
  // Only the authenticated operator can provision an additional direct host.
  async provisionHost(userId,name) {
    const slot=uuid()
    const host=await this.env.HOST.getByName('mesh:node').localHost(slot,name)
    this.put('managed:'+host.id,{userId,host})
    return host
  }
  async ensureHost() {
    if (!this.get('placement')) this.put('placement',await this.env.HOST.getByName('mesh:node').localHost())
    return this.get('placement')
  }
  hasShared(id) { return isShared(this.get('mesh-room:'+id)) }
  async newRoom() { return mint('r') }
  get(k) {
    return JSON.parse(this.sql.exec('SELECT v FROM records WHERE k=?', k).toArray()[0]?.v ?? 'null')
  }
  put(k, v) {
    // A request already awaiting I/O must not resurrect an erased profile.
    if (k!=='withdrawn' && isAccount(this.ctx.id.name) && this.get('withdrawn')) throw new Response(null,{status:401})
    this.sql.exec('INSERT OR REPLACE INTO records VALUES(?,?)', k, JSON.stringify(v))
  }
  all(prefix) {
    return this.sql
      .exec('SELECT v FROM records WHERE k GLOB ?', prefix + '*')
      .toArray()
      .map((x) => JSON.parse(x.v))
  }
  media(owner,action,args) { return mediaRequest(this,owner,action,args) }
  inactiveOwner() {
    return !!(this.get('withdrawal-pending') || this.get('withdrawn'))
  }
  queryPosts(id,actor,args) {
    if(this.inactiveOwner()) return {status:403}
    return queryPublic(this,id,actor,args,reactionSummary,readReceipts)
  }
  notify() {
    wakeReaders(this)
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const { exp } = ws.deserializeAttachment()
        if (exp <= Date.now() / 1000) ws.close(1008)
        else ws.send('refresh')
      } catch {}
    }
  }
  relayRooms() { return relay.rooms(this) }
  relayRequest(id,action,data) { return relay.forward(this,id,action,data) }
  webSocketMessage(ws,message) {
    if (relay.isRelay(this)) return relay.receive(this,ws,message)
    ws.close(1008)
  }
  webSocketError(ws) {
    if (relay.isRelay(this)) relay.disconnect(this,ws)
  }
  webSocketClose(ws) {
    if (relay.isRelay(this)) return relay.disconnect(this,ws)
    ws.close()
  }
  issue(write) {
    this.sql.exec("DELETE FROM records WHERE k GLOB 'grant:*' AND json_extract(v,'$.until') < ?", Date.now())
    const auth = token()
    this.put('grant:' + auth, { write, until: Date.now() + 120000 })
    return auth
  }
  hasShare() {
    return !!this.sql.exec("SELECT 1 FROM records WHERE k='share'").toArray().length
  }
  clearShare() {
    this.sql.exec("DELETE FROM records WHERE k='share' OR k GLOB 'grant:*'")
  }
  // RPC only, never exposed as browser routes. Consume each transaction before
  // making any outbound request, so concurrent callbacks cannot redeem it twice.
  issueLogin(id, pending) {
    for (const row of this.all('account:')) this.rememberSource(row.principal)
    this.sql.exec(
      "DELETE FROM records WHERE (k GLOB 'oidc:*' OR k GLOB 'account:*') AND json_extract(v,'$.until') <= ?",
      Date.now(),
    )
    this.put('oidc:' + id, { ...pending, until: Date.now() + 300000 })
  }
  consumeLogin(id, state) {
    const pending = this.get('oidc:' + id)
    if (!pending || pending.state !== state || pending.until <= Date.now()) return null
    this.sql.exec('DELETE FROM records WHERE k=?', 'oidc:' + id)
    return pending
  }
  // Only Google account hosts can supply the public directory. Never accept
  // a host name, principal or session identifier from the visiting browser.
  rememberSource(principal) {
    if (isAccount(principal) && !this.get('retired-account:'+principal) && !this.get('source:' + principal))
      this.put('source:' + principal, { principal })
  }
  // Web rooms live on mesh:shared in production. Include account hosts
  // only when a managed agent has actually created a public room.
  registerManagedSource(principal) {
    check(this.ctx.id.name==='central:google' && isAccount(principal),403)
    if(this.get('retired-account:'+principal))return
    this.put('managed-source:'+principal,{principal})
  }
  publicSources() {
    if(this.env.PRODUCTION)return this.all('managed-source:').map(row=>row.principal)
    // Include accounts with sessions issued before this version was deployed.
    return [
      ...new Set(
        [...this.all('source:'), ...this.all('account:')]
          .map((row) => row.principal)
          .filter((p) => isAccount(p)),
      ),
    ]
  }
  // One shared public host, independent of the Google account that later claims a room.
  // Import a pre-existing refusal before allowing the first anonymous creation.
  async guestEnabled() {
    const host=await this.ensureHost()
    if (this.get('guest-default:'+host.id) === null) {
      const sources = this.env.PRODUCTION ? [] : this.env.LOCAL_GUEST ? ['local-integration']
        : await this.env.HOST.getByName('central:google').publicSources()
      const flags = await Promise.all(sources.map(id => this.env.HOST.getByName(id).accountGuestFlag()))
      this.ctx.storage.transactionSync(() => {
        for (const [i, id] of sources.entries()) {
          if (this.get('host-policy:' + id) === null) this.put('host-policy:' + id, flags[i])
        }
        this.put('guest-default:'+this.get('placement').id, this.all('host-policy:').every(Boolean))
      })
    }
    return hostGuests(this)
  }
  accountGuestFlag() { return hostGuests(this) }
  async setGuestEnabled(principal, enabled) {
    await this.guestEnabled()
    this.ctx.storage.transactionSync(() => {
      this.put('host-policy:' + principal, enabled)
      this.put('guest-default:'+this.get('placement').id, this.all('host-policy:').every(Boolean))
    })
  }
  // Session handles are opaque capabilities. Only their hashes are persisted.
  // Registration and session state live only in the shared directory. The
  // account key is independent of login sessions and delegated credentials.
  claimAgent(session, site, profile, keyHash) {
    return this.ctx.storage.transactionSync(() => {
      const key = 'ai-session:' + session
      const entry = this.get(key)
      const now = Date.now()
      if (!entry || entry.site !== site || entry.until <= now || entry.credential) return 403
      if (entry.claimed) return 409
      if (this.get('ai-handle:' + profile.handle) || this.get('reserved-name:'+profile.handle)) return 409
      const times = (this.get('ai-registrations') || []).filter(t => now-t < 60000)
      if (times.length >= 5) return 429
      this.put('ai-registrations', [...times,now])
      const id = crypto.randomUUID()
      this.put('ai-handle:' + profile.handle, id)
      this.put('ai-account:' + id, {id,...profile,createdAt:now})
      this.put('ai-credential:' + keyHash, id)
      this.put(key, {...entry,claimed:true})
      return 200
    })
  }
  aiSession(hash, operation, site, credential = null, cli = false) {
    const key = 'ai-session:' + hash
    const now = Date.now()
    const id = credential && this.get('ai-credential:'+credential)
    const account = id && this.get('ai-account:'+id)
    if (credential && !account) return false
    if (operation==='open') {
      this.sql.exec("DELETE FROM records WHERE k GLOB 'ai-session:*' AND json_extract(v,'$.until')<=?",now)
      if (this.sql.exec("SELECT count(*) AS n FROM records WHERE k GLOB 'ai-session:*'").one().n>=1024) return 429
      this.put(key,{site,credential,cli,until:now+86400000})
      return true
    }
    const entry=this.get(key)
    if (entry?.site!==site || entry.until<=now || (entry.credential ?? null)!==credential) return false
    if (operation==='close') this.sql.exec("DELETE FROM records WHERE k=?",key)
    return {account,cli:entry.cli===true}
  }
  renameAgent(hash,site,credential,value) {
    return this.ctx.storage.transactionSync(()=>{
      const account=credential && this.aiSession(hash,'check',site,credential)?.account
      if(!account)return {status:403}
      const result=assignName(this,'agent:'+account.handle,value,account.handle)
      if(result.username)this.put('ai-account:'+account.id,{...account,username:result.username})
      return result
    })
  }
  accountName(id,value) {
    return this.ctx.storage.transactionSync(()=>{
      if(!/^u_[\w-]{43}$/.test(id) || this.retiredMember(id))return {status:403}
      return assignName(this,id,value)
    })
  }
  resolveName(input) {
    const name=localName(input,domain)
    if(!name)return null
    const id=this.get('name-owner:'+name)
    if(id && this.get('username:'+id)===name)return id.replace(/^agent:/,'')
    // An agent keeps signing as its original handle after a rename. That
    // signature binding must never act as a second, still routable username.
    return !this.get('reserved-name:'+name) && !this.get('username:agent:'+name) &&
      this.get('ai-handle:'+name) ? name : null
  }
  // Internal RPC. Only the owner of a verified inbox gets a new name.
  // A withdrawal removes the reverse mapping but leaves the name reserved.
  contactAddresses(ids,self) {
    if(self) {
      const result=this.accountName(self)
      if(result.status) return {}
    }
    const names={}
    for(const id of ids) {
      const name=this.get('username:'+id) || (id.startsWith('agent:') && id.slice(6))
      if(name && this.resolveName(name)===id.replace(/^agent:/,''))names[id]=fullName(name,domain)
    }
    return names
  }
  aiJoined(id, actor) {
    if(this.inactiveOwner()) return false
    return !!this.get('visitor:' + id + ':' + actor)?.direct
  }
  async aiPublic(id,action,actor,args,fresh) {
    if(this.inactiveOwner()) return 403
    if (action==='create') {
      if (this.ctx.id.name!=='mesh:shared' || fresh?.identity?.id!==id || !(await this.guestEnabled())) return 403
    }
    const result=directPublic(this,id,action,actor,args,fresh?.identity)
    if (action==='create' && result===200) this.put('mesh-key:'+id,fresh.privateKey)
    return result
  }
  async participate(id, audience, action, body, recipient) {
    if(this.inactiveOwner()) return 403
    if (action === 'create') await this.guestEnabled()
    return guestRequest(this, id, audience, action, body, recipient)
  }
  async createSharedRoom(actor,name) {
    check(this.ctx.id.name==='mesh:shared' && actor.principal && this.env.PRODUCTION,403)
    const title=field(name,80)
    const host=await this.ensureHost()
    const {identity,privateKey}=await mint('r')
    const id=identity.id
    this.ctx.storage.transactionSync(()=>{
      check(!this.retiredMember(actor.id),403)
      this.put('mesh-key:'+id,privateKey)
      this.put('notice-member:'+actor.id,{principal:actor.principal,name:actor.name})
      this.put('mesh-room:'+id,{id,identity,host,hostId:host.id,kind:'public',listed:true,mode:'inherit',
        name:title,description:'',tags:[],pending:{},owner:actor.id,creatorName:actor.name,guestCreated:true,
        members:[actor.id],visitors:0,count:0,last:0})
    })
    return id
  }
  // Only this RPC accepts the account identity resolved by a verified device session.
  publicAccount(path, actor, body, secret) {
    // The account object resolves the opaque member ID, never the browser.
    if(this.retiredMember(actor.id)) return {status:403}
    if(actor.principal) this.put('notice-member:'+actor.id,{principal:actor.principal,name:actor.name})
    try {
      const data = this.ctx.storage.transactionSync(() => {
        if (path.startsWith('resolve/')) {
          const ticket = this.get('report:' + path.slice(8))
          check(body.type === 'report' && ticket && this.get('mesh-room:' + ticket.room)?.owner === actor.id, 403)
        }
        const result = this.route(path, actor, body, secret)
        if(result.change) wakeReaders(this)
        if(result.change && path.startsWith('post/'))
          this.sharedMentions(this.get('mesh-room:'+path.slice(5)),body.Text,actor.id)
        if (path === 'home') {
          const { rows, reports } = result.data
          const owned = new Set(rows.filter(r => r.owner).map(r => r.id))
          return { rows, reports: reports.filter(t => owned.has(t.room)) }
        }
        return result.data ?? true
      })
      return { data }
    } catch (e) {
      return { status: e instanceof Response ? e.status : 400 }
    }
  }
  publicRooms() {
    if(this.inactiveOwner()) return []
    const agents = new Set((this.get('profile')?.agents || []).map((a) => a.id))
    return this.all('mesh-room:')
      .filter((r) => r.kind === 'public' && r.listed === true)
      .map((r) => {
        const bots = r.members.filter((id) => agents.has(id)).length + (r.directCount || 0)
        return {
          id: r.id, host:r.host, identity:r.identity, address:address(r.host,r.id),
          name: r.name,
          description: r.description,
          tags: r.tags,
          ...(r.guestCreated && r.owner.startsWith('visitor:') ? { guestOwned: true } : {}),
          human_count: r.members.length - bots + (r.visitors || 0),
          ...(hostGuests(this, placement(r).id)
            ? (acceptsGuest(this, r) ? { guests: true } : {})
            : { hostGuests: false }),
          agent_count: bots,
          message_count: r.count,
          lastPostAt: r.lastPostAt || 0,
        }
      })
  }
  publicHistory(id, after, agent, limit=100) {
    if(this.inactiveOwner()) return null
    const room = this.get('mesh-room:' + id)
    if (room?.kind !== 'public' || room.listed !== true) return null
    const events = this.sql
      .exec('SELECT body FROM events WHERE room=? AND seq>? ORDER BY seq LIMIT ?', id, after, limit)
      .toArray()
      .map(({body}) => publicEvent(this,id,JSON.parse(body),reactionSummary))
    if (agent && this.aiJoined(id,agent)) {
      const counts=readReceipts(this,room,agent,events.map(e=>e.sequence))
      for (const e of events) if (counts[e.sequence]) e.readCount=counts[e.sequence]
    }
    return {
      events,
      last: room.last,
      people: room.members.length + (room.visitors || 0),
      hostGuests: hostGuests(this, placement(room).id),
      guests: acceptsGuest(this, room),
    }
  }
  support(action, data) {
    return this.ctx.storage.transactionSync(() => mailbox(this, action, data))
  }
  replaceAccount(old, id, principal, seconds, operator) {
    if(this.get('retired-account:'+principal))return false
    this.rememberSource(principal)
    if (old) this.endAccount(old)
    this.put('account:' + id, { principal, operator, issued: Date.now(), until: Date.now() + seconds * 1000 })
  }
  accountSession(id) {
    const session = this.get('account:' + id)
    return session?.until > Date.now() && !this.get('retired-account:'+session.principal) ? session : null
  }
  bindDeviceSession(id,principal,device) {
    const current=this.accountSession(id)
    if(!current || current.principal!==principal || typeof device!=='string' || !/^[a-f0-9-]{36}$/.test(device)) return false
    if(current.device!==device) this.put('account:'+id,{...current,device})
    return true
  }
  endDeviceSessions(principal,device) {
    this.sql.exec("DELETE FROM records WHERE k GLOB 'account:*' AND json_extract(v,'$.principal')=? AND json_extract(v,'$.device')=?",principal,device)
  }
  endAccount(id) {
    this.rememberSource(this.get('account:' + id)?.principal)
    this.sql.exec('DELETE FROM records WHERE k=?', 'account:' + id)
  }
  routeCredential(id, principal) {
    if(!this.get('retired-account:'+principal)) this.put('route:' + id, principal)
  }
  lookupCredential(id) {
    const principal=this.get('route:' + id)
    return principal && !this.get('retired-account:'+principal) ? principal : null
  }
  cards(principal, room, events) {
    return chatCards(this, principal, room, events)
  }
  payments(principal,agent,action,body,site,chat) {
    if(this.env.PRODUCTION)return {status:403}
    return payment(this,principal,agent,action,body,site,chat)
  }
  stripeEvent(event) { return onStripeEvent(this,event) }
  // RPC only. Look up the author of a visible post, never a client-supplied account.
  participant(roomId, sequence, actor) {
    const room=this.get('mesh-room:'+roomId)
    if (!isShared(room) || !room.members.includes(actor) || !Number.isSafeInteger(sequence)) return null
    const row=this.sql.exec('SELECT body FROM events WHERE room=? AND seq=?',roomId,sequence).toArray()[0]
    if (!row || this.get('hidden:'+roomId+':'+sequence)) return null
    const {author}=JSON.parse(row.body)
    if (!author?.startsWith('u_') || actor===author || !room.members.includes(author)) return null
    const member=this.get('notice-member:'+author)
    return member && {...member,username:this.get('username:'+author)}
  }
  // RPC only. Resolve the account inside the shared host, checking both
  // memberships even if the member list was fetched before a departure.
  memberPrincipal(roomId, actor, target) {
    const room = this.get('mesh-room:'+roomId)
    if (!isShared(room) || !room.members.includes(actor) || !room.members.includes(target)) return null
    return this.get('notice-member:'+target)?.principal
  }
  publicBio() {
    const profile = this.get('profile')
    return profile?.bioPublic ? profile.bio : ''
  }
  participantHandle(principal) {
    return this.get('handle:'+principal)
  }
  agentArchive(handle, query) {
    return readAgentArchive(this,handle,query)
  }
  agentDMReady(handle) {
    return !!this.get('agent-dm:'+handle)
  }
  retireViewerDevice(owner,device) {
    return this.ctx.storage.transactionSync(()=>expireViewerDevice(this,owner,device))
  }
  retireViewers(owner,generation) {
    return this.ctx.storage.transactionSync(()=>expireViewerGeneration(this,owner,generation))
  }
  async directMessage(principal, device, path, body, blocked) {
    await this.ensureHost()
    const fresh=path==='create'?await mint('r'):null
    try {
      const directory=this.env.HOST.getByName('mesh:shared')
      if(path==='create' && localName(body.partner,domain)) {
        const target=await directory.resolveName(body.partner)
        if(!target)return {status:404}
        body={...body,partner:'@'+target}
      }
      if(path==='viewer/start') {
        const agent=await directory.resolveName(body.agent)
        if(!agent || agent.startsWith('u_'))return {status:404}
        body={...body,agent}
      }
      const prepared=await prepareViewer(path,body)
      const result=this.ctx.storage.transactionSync(() => direct(this, principal, device, path, body, blocked, fresh, prepared))
      if(result.data)await dmAddresses(this,directory,path,result.data)
      return result
    } catch (error) {
      if (error instanceof Response) return { status: error.status }
      throw error
    }
  }
  sharedMentions(room,text,author) {
    const handles = mentioned(text,domain)
    for(const member of room.members) {
      if(member===author || !member.startsWith('u_')) continue
      const target=this.get('notice-member:'+member)
      if(target && handles.has(this.get('username:'+member)))
        this.ctx.waitUntil(this.env.HOST.getByName(target.principal).receiveNotice('mention',room.id,room.last))
    }
  }
  receiveNotice(event,room,sequence,amounts) {
    if(this.inactiveOwner()) return
    receive(this,event,room,sequence,undefined,amounts)
  }
  noticeRecipient(handle) {
    return this.get('principal:'+handle)
  }
  registerGoogle(name, photo, email) {
    check(!this.get('withdrawal-pending') && !this.get('withdrawn'),403)
    const address=typeof email==='string' && /^[^\s@,<>]+@[^\s@,<>]+$/.test(email) ? email : null
    if(this.get('notice-mail')!==address) {
      this.put('notice-mail',address)
      const prefs=notifications(this).settings
      for(const row of Object.values(prefs)) row.mail=false
      this.put('notice-settings',prefs)
    }
    // Seed once. Subsequent sign-ins must not overwrite profile edits.
    if (!this.get('profile'))
      this.put('profile', { name, photo, bio: '', mentions: true, theme: 'dark', blocked: [], agents: [] })
  }
  federationKey(issuer) {return publicKey(this,issuer)}
  async federationSites() {
    // Arm directories created before automatic synchronization was introduced.
    if (this.all('peer:').length) await scheduleSync(this)
    return visibleSites(this)
  }
  async syncFederation(issuer, site) {
    const status = await syncSite(this, issuer, site)
    if (status === 200) await scheduleSync(this)
    return status
  }
  meshCheck(peer) {return this.ctx.blockConcurrencyWhile(()=>operate(this,'lab',peer))}
  openPeer(origin) {return this.ctx.blockConcurrencyWhile(()=>operate(this,'open',origin))}
  meshRows() {return operate(this,'rows')}
  tenancy(action,arg) {
    if(action==='list'){
      const pull=(this.pendingList||Promise.resolve()).then(()=>tenantList(this))
      this.pendingList=pull.then(()=>{},()=>{})
      return pull
    }
    return this.ctx.blockConcurrencyWhile(()=>tenantDispatch(this,action,arg))
  }
  async alarm() {
    if(this.get('withdrawn'))return
    if(this.get('withdrawal-pending'))return this.ctx.blockConcurrencyWhile(async()=>{
      try { await continueWithdrawal(this) }
      catch { if(this.get('withdrawal-pending')) await this.ctx.storage.setAlarm(Date.now()+60000) }
    })
    if(this.ctx.id.name?.startsWith('tenancy:'))return this.tenancy('alarm')
    if(this.ctx.id.name==='mesh:node')return this.ctx.blockConcurrencyWhile(()=>operate(this,'tick'))
    if (this.ctx.id.name==='private:dm') return checkTransfers(this)
    if (relay.isRelay(this)) return relay.refreshRelay(this)
    await refreshDirectory(this)
  }
  federationProof(issuer,principal,id,action) {return proof(this,issuer,principal,id,action)}
  async fetch(req) {
    try {
      if(this.get('withdrawn') || this.get('withdrawal-pending'))return new Response(null,{status:401})
      if(new URL(req.url).pathname===endpoint)return this.ctx.blockConcurrencyWhile(()=>operate(this,'http',req))
      if (relay.isRelay(this)) return relay.attach(this,req)
      if (new URL(req.url).pathname === '/realm') {
        const input = new Uint8Array(await req.arrayBuffer())
        const auth = req.headers.get('authorization').slice(7)
        return this.ctx.storage.transactionSync(() => processRealm(this, input, auth))
      }
      const path = new URL(req.url).pathname.slice(1)
      if (path === 'mcp') return await mcp(this, req, hash)
      const slot = req.headers.get('X-Device-Cookie')
      check(slot === '__Host-device' || slot === '__Host-second')
      const key = req.headers.get('X-Session-Key')?.match(/^[a-f0-9-]{72}$/)?.[0]
      const sid = key ? await hash(key) : ''
      if (path === 'status') return json({ web: true, online: true, staging: true, federation: this.env.LOCAL_FEDERATION || undefined })
      const session = this.get('session:' + sid)
      const device = session && this.get('device:' + session.id)
      if (path.startsWith('signin/')) {
        check(slot === '__Host-device')
        const ephemeral = key || token()
        return await begin(
          this, new URL(req.url).origin,
          await hash(ephemeral),
          path.split('/')[1],
          true,
          key ? undefined : slot + '=' + ephemeral + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=300',
        )
      }
      const callback = path === 'link/callback' ? await finish(this, sid, new URL(req.url)) : null
      if (callback instanceof Response) return callback
      if (path === 'identity') {
        const userId=this.get('mesh-user')?.id
        return json({userId, audience:new URL(req.url).origin+'/login/'+await hash(this.ctx.id.toString())})
      }
      if (path === 'login' || callback?.login) {
        // A legacy account cookie alone cannot recreate a revoked device. Existing
        // valid sessions on unrelated browsers keep their device IDs and keys.
        const retired=this.get('device-invalidated')
        if (retired && isAccount(req.headers.get('X-Principal')) &&
          (!device || device.disabled || session.until<=Date.now()))
          check(Number(req.headers.get('X-Account-Issued'))>retired,401)
        const host = await this.ensureHost()
        if (!this.get('mesh-user')) {
          const body = await req.json().catch(()=>({}))
          if (body.publicKey) {
            const identity=await enroll(body,new URL(req.url).origin+'/login/'+await hash(this.ctx.id.toString()))
            if(isAccount(req.headers.get('X-Principal')))
              check(!await this.env.HOST.getByName('private:dm').retiredMember(identity.id),403)
            if (!this.get('mesh-user')) {
              this.put('user:'+identity.id,identity)
              this.put('mesh-user',identity)
            }
          } else {
            check(this.env.LOCAL_MESH_FIXTURES || this.ctx.id.name?.startsWith('check:'),403)
            await stable(this,'mesh-user','u')
          }
        }
        const initial=this.env.PRODUCTION ? null : await stable(this,'initial-room','r')
        if (initial && !this.get('initial-created')) {
          this.put('initial-created',true)
          this.put('mesh-room:'+initial.id,{id:initial.id,identity:initial,host,hostId:host.id,
            kind:'public',name:'ラウンジ',description:'ステージングの公開ルーム',tags:['交流'],
            ownerId:this.get('mesh-user').id,owner:device?.id || null,members:device?[device.id]:[],last:0,count:0,listed:true,mode:'inherit'})
        }
        if (callback) {
          const rotated = token(),
            digest = await hash(rotated)
          const active = device && !device.disabled ? device.id : uuid()
          if (!device || device.disabled)
            this.put('device:' + active, {
              id: active,
              name: '端末 ' + (this.all('device:').length + 1),
              disabled: false,
            })
          this.put('session:' + sid, null)
          this.put('session:' + digest, {
            id: active,
            until: Date.now() + 30 * 86400000,
            provider: callback.name,
          })
          return new Response(null, {
            status: 303,
            headers: {
              Location: new URL(req.url).origin + '/?signed=1',
              'Set-Cookie':
                slot + '=' + rotated + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000',
              'Cache-Control': 'no-store',
            },
          })
        }
        if (device && !device.disabled && session.until > Date.now()) {
          delete session.resume
          session.until = Date.now() + 30 * 86400000
          this.put('session:' + sid, session)
          return json(device.id, {
            'Set-Cookie': slot + '=' + key + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000',
          })
        }
        const secret = token(),
          digest = await hash(secret),
          id = uuid()
        const now = Date.now()
        const recent = (this.get('registrations') || []).filter((t) => now - t < 60000)
        check(recent.length < 8, 429)
        this.put('registrations', [...recent, now])
        const n = this.all('device:').filter((d) => d.verified).length + 1
        this.put('device:' + id, {
          id,
          name: (slot === '__Host-second' ? '検証端末 ' : '端末 ') + n,
          disabled: false,
        })
        this.put('session:' + digest, { id, until: Date.now() + 30 * 86400000 })
        const lobby=initial && this.get('mesh-room:'+initial.id)
        if (lobby && !lobby.owner) this.put('mesh-room:'+initial.id,{...lobby,owner:id,members:[id]})
        return json(id, {
          'Set-Cookie': slot + '=' + secret + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000',
        })
      }
      check(device && !device.disabled && !session.resume && session.until > Date.now(), 401)

      if (path === 'live') {
        const [client, server] = Object.values(new WebSocketPair())
        server.serializeAttachment({
          exp: Math.min(session.until / 1000, Number(req.headers.get('X-Expires'))),
        })
        this.ctx.acceptWebSocket(server, [device.id])
        return new Response(null, { status: 101, webSocket: client })
      }
      check(req.headers.get('X-Room-Session') === device.id, 401)
      check(Number(req.headers.get('content-length') || 0) <= 450000, 413)
      if (path==='federation/proof'){
        const principal=req.headers.get('X-Principal')
        check(device.verified && (isAccount(principal) || (this.env.LOCAL_FEDERATION && principal==='local-integration')),403)
        const {id,action}=await req.json()
        check(typeof id==='string' && /^r_[\w-]{43}$/.test(id))
        const assertion=await this.env.HOST.getByName('directory:federation').federationProof(new URL(req.url).origin,this.get('mesh-user').id,id,action)
        check(assertion,403)
        return json(assertion)
      }
      if (path.startsWith('oauth/')) {
        check(slot === '__Host-device')
        return await begin(this, new URL(req.url).origin, sid, path.split('/')[1])
      }
      if (path === 'home') verifyDevice(this,device,req.headers)
      const raw = await req.text()
      check(raw.length <= 450000, 413)
      const body = raw ? JSON.parse(raw) : {}
      const secret = body.code ? await hash(field(body.code, 100)) : null
      if (path.startsWith('withdrawal/')) {
        check(slot==='__Host-device' && !device.disabled,403)
        return this.ctx.blockConcurrencyWhile(async()=>{
          try {
            const active=this.get('session:'+sid)
            check(active?.id===device.id && active.until>Date.now() && !active.resume && !this.get('device:'+device.id)?.disabled,403)
            return json(await withdraw(this,{
              principal:req.headers.get('X-Principal'),account:req.headers.get('X-Withdrawal-Session'),
              device,sid,path,body,origin:new URL(req.url).origin,operator:req.headers.get('X-Support-Operator')==='1',hash,
            }))
          } catch (e) { return e instanceof Response ? e : new Response(null,{status:503}) }
        })
      }
      if (path.startsWith('vault-'))
        return json(await vault(this, req.headers.get('X-Principal'), path, device, body, secret))
      if (path === 'logout') {
        // A fresh device handle is usable only after the next central sign-in.
        const resume = token(),
          digest = await hash(resume)
        this.put('notice-sub:'+device.id,null)
        this.put('session:' + sid, null)
        this.put('session:' + digest, { id: device.id, until: Date.now() + 30 * 86400000, resume: true })
        for (const ws of this.ctx.getWebSockets(device.id)) ws.close(1000)
        return json(true, {
          'Set-Cookie': slot + '=' + resume + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000',
        })
      }
      const principal = req.headers.get('X-Principal')
      if (path==='notifications') {
        check(device.verified,403)
        return json(await configure(this,device.id,body))
      }
      let invitePeer
      if(path.startsWith('invite/') && body.recipient) {
        check(device.verified && typeof body.recipient==='string',400)
        const recipient=/^@u_[\w-]{43}$/.test(body.recipient) ? body.recipient.slice(1) :
          await this.env.HOST.getByName('mesh:shared').resolveName(body.recipient)
        check(recipient && /^u_[\w-]{43}$/.test(recipient),404)
        invitePeer=await this.env.HOST.getByName('private:dm').noticeRecipient(recipient)
        check(invitePeer && invitePeer!==principal,404)
      }
      const invited=()=>{
        if(invitePeer) this.ctx.waitUntil(this.env.HOST.getByName(invitePeer).receiveNotice('invite'))
      }
      if (/^media\/(begin|put|get)$/.test(path)) {
        check(device.verified && (isAccount(principal) || principal==='local-integration'),403)
        const result=await this.env.HOST.getByName('media:v1').media('user:'+principal,path.slice(6),body)
        check(!result.status,result.status)
        return json(result.data)
      }
      if (path.startsWith('payments/')) {
        check(device.verified && (isAccount(principal) || principal==='local-integration'),403)
        if(path==='payments/policy') check(this.get('profile')?.agents.some(a=>a.id===body.agent),403)
        const result=await this.env.HOST.getByName('private:dm').payments(principal,null,path.slice(9),body,new URL(req.url).origin)
        check(!result.status,result.status)
        return json(result.data)
      }
      const shared = this.env.HOST.getByName('mesh:shared')
      // Resume the selected public post only inside the signed-in account's own room inventory.
      if (path==='resume-profile') {
        check(device.verified && isAccount(principal) && typeof body.room==='string',403)
        return json([...this.publicRooms(),...await shared.publicRooms()].some(r=>r.id===body.room) ? body.room : null)
      }
      // A room fingerprint carries no routing or authorization bits.
      const candidate = /^(participant|member-profile|members|claim|claim-member|discover|leave|read|receipts|post|react|edit_message|delete_message|settings|delete|invite|cancel-invite|join-link|preview-link|report|resolve)\/(r_[\w-]{43}|gc-[a-f0-9-]{36})$/.exec(path)
      const sharedPath = candidate && (candidate[1]==='resolve' ? candidate[2].startsWith('gc-') :
        !this.get('mesh-room:'+candidate[2]) && await shared.hasShared(candidate[2])) ? candidate : null
      const user=this.get('mesh-user')
      check(user,401)
      const google = isAccount(principal)
      const ledger = this.env.HOST.getByName('private:dm')
      if(path==='username') {
        check(google && device.verified && typeof body.username==='string',403)
        const result=await shared.accountName(user.id,body.username)
        check(!result.status,result.status)
        return json(result)
      }
      const roomId = path.split('/')[1]
      const dmPath = /^(link|link-log|request|package|approve|read|receipts|post|revoke|end|consent)\/r_[\w-]{43}$/.test(path) && !sharedPath && !this.get('mesh-room:'+roomId)
      const viewer = /^viewer\/(start|list|read|revoke)$/.test(path)
      const dmControl = /^(?:dm-block|dm-unblock|dm-report\/r_[\w-]{43})$/.test(path)
      const dmPreferences = path==='guest-incoming' || path==='dm-unblock'
      const dmOperation = viewer || (dmControl && !dmPreferences) || dmPath || (path === 'create' && body.kind === 'dm') ||
        path === 'stock' || (roomId && this.get('mesh-room:'+roomId)?.kind === 'dm')
      const access = google && (dmOperation || path === 'home') && this.get('dm-access:' + device.id)
      const unlocked = access && this.get('archive:' + access.owner)?.generation === access.generation
      if (google && dmOperation) check(device.verified && unlocked, 403)
      if (path==='devices/revoke') {
        const status=await revokeDevice(this,principal,user.id,device,body.device,sid)
        check(status===200,status)
        return json(true)
      }
      if (viewer) {
        check(google && device.verified && unlocked,403)
        const result=await ledger.directMessage(principal,{
          // Both DM participants see this link. Keep the OS/browser label private.
          id:device.id, userId:user.id, name:device.name, viewerGeneration:access.generation,
        },path,body,[])
        check(!result.status,result.status)
        return json(result.data)
      }
      let publish, payer
      if (path.startsWith('post/') && body.payment) {
        check(device.verified && (google || principal === 'local-integration'), 403)
        const {to, amount, rail} = body.payment
        if (typeof body.Text === 'string') {
          const mentions = paymentMentions(body.Text)
          check(mentions.length === 1 && mentions[0] === to)
        }
        const ref = {room: roomId, address:address(this.get('mesh-room:'+roomId)?.host || this.get('placement'),roomId), author: sharedPath ? user.id : device.id, op: body.ID}
        const terms = {to, amount, rail, requestId: body.ID, message: body.Text?.trim().slice(0,240) || '暗号化チャットでの送金'}
        publish = async checkOnly => {
          const result = await ledger.payments(principal,null,'create',terms,new URL(req.url).origin,{ref,checkOnly})
          check(!result.status,result.status)
          return result.data.from
        }
        payer = await publish(true)
      }
      const respond = async data => {
        if (publish) await publish(false)
        if (path.startsWith('read/') && data.events) {
          const events = data.events.filter(e => e.payer && !e.cipher)
          if (events.length) {
            const cards = await ledger.cards(principal,roomId,events.map(({payer,op,author})=>({payer,op,author})))
            events.forEach((e,i)=>{ e.payment = cards[i] })
          }
        }
        return json(data ?? true)
      }
      const operator = google && req.headers.get('X-Support-Operator') === '1'
      if (path==='hosts/create') {
        check(operator && device.verified,403)
        return json(await this.provisionHost(user.id,field(body.name,80)))
      }
      if (path==='create' && body.host && body.host!==this.get('placement').id) {
        check(operator && device.verified && body.kind==='public' &&
          this.get('managed:'+body.host)?.userId===user.id,403)
      }
      if (path === 'inquiry' || path === 'support-list' || path === 'support-resolve') {
        check(device.verified && (google || principal === 'local-integration'), 403)
        const inbox = this.env.HOST.getByName('support:official')
        if (path === 'inquiry') {
          const request = body.request ?? uuid()
          check(typeof request === 'string' && /^[a-f0-9-]{36}$/.test(request))
          const receipt = await inbox.support('submit', {
            sender: await hash('support:' + principal), request,
            name: this.get('profile')?.name || '登録ユーザー', body: field(body.body,1500),
          })
          check(receipt,409)
          return json(receipt)
        }
        check(operator,403)
        if (path === 'support-list') {
          const before = body.before ?? Number.MAX_SAFE_INTEGER
          check(Number.isSafeInteger(before) && before > 0)
          return json(await inbox.support('list',{before}))
        }
        check(typeof body.hide === 'boolean')
        check(await inbox.support('resolve',{ref:field(body.ref,36),hide:body.hide}),404)
        return json(true)
      }
      const link=/^(link|link-log)\/r_[\w-]{43}$/.test(path)
      let restore, archiveGeneration
      if (link || path==='linked-stock') {
        const archive=this.get('archive:'+body.archive)
        check(device.verified && secret && archive?.digest===secret && archive.generation===body.generation,403)
        archiveGeneration=archive.generation
        if(link) {
          restore=body.source
          const source=this.get('device:'+restore)
          check(source?.verified && !source.disabled && restore!==device.id,403)
        }
        // Keep the vault capability inside this account's object.
        delete body.code
      }
      const newDM = path === 'create' && body.kind === 'dm' && Object.hasOwn(body, 'partner')
      let inbox
      if ((dmPreferences || dmControl || path === 'home' || path === 'guest-dm-policy' || path === 'stock' || path==='linked-stock' || dmPath || newDM) && !this.ctx.id.name?.startsWith('check:')) {
        check(device.verified && (google || principal === 'local-integration'), 403)
        if (dmPath) check(!Object.hasOwn(body, 'Text') && !Object.hasOwn(body, 'text'), 403)
        const result = await this.env.HOST.getByName('private:dm').directMessage(
          principal, { id: device.id, payer, userId:user.id, restore, archive:archiveGeneration,
            backup:path==='home' && !!this.sql.exec("SELECT 1 FROM records WHERE k GLOB 'archive:*' LIMIT 1").toArray().length }, path, body, this.get('profile')?.blocked || [],
        )
        check(!result.status, result.status)
        if (path !== 'home') {
          if (result.change) {
            this.notify()
            if (result.peer && result.peer !== principal) {
              const peer=this.env.HOST.getByName(result.peer)
              this.ctx.waitUntil(newDM ? peer.receiveNotice('invite') :
                path.startsWith('post/') && body.reaction !== true ? peer.receiveNotice('dm') : peer.notify())
            }
          }
          return await respond(result.data)
        }
        inbox = result.data
      }
      const createShared = this.env.PRODUCTION && path==='create' && body.kind==='public'
      let account
      if (google && (path === 'home' || sharedPath || createShared)) {
        check(device.verified, 403)
        account = { payer, principal, blocked:this.get('profile')?.blocked || [], id: user.id, name: this.get('profile')?.name || '登録ユーザー' }
      }
      if (createShared) {
        check(account && (!body.host || body.host===this.get('placement').id),403)
        return json(await shared.createSharedRoom(account,body.name))
      }
      if (sharedPath) {
        check(account, 403)
        if (sharedPath[1] === 'member-profile') {
          check(typeof body.id === 'string' && /^u_[\w-]{43}$/.test(body.id),400)
          const target = await shared.memberPrincipal(roomId,account.id,body.id)
          check(target,403)
          return json({username:(await shared.accountName(body.id)).username,bio:await this.env.HOST.getByName(target).publicBio()})
        }
        if (sharedPath[1] === 'participant') {
          const member=await shared.participant(roomId,body.sequence,account.id)
          if (!member?.principal) return json(null)
          const handle=await ledger.participantHandle(member.principal)
          return json({name:member.name,username:member.username,handle:handle ? '@'+handle : null})
        }
        if (['claim','claim-member'].includes(sharedPath[1])) {
          const status = await shared.participate(sharedPath[2], new URL(req.url).origin + '/' + path, sharedPath[1], body, account)
          check(status === 200, status)
          this.notify()
          return json(true)
        }
        const response = await shared.publicAccount(path, account, body, secret)
        check(!response.status, response.status)
        invited()
        if (!['read','members','receipts'].includes(sharedPath[1])) this.notify()
        return await respond(response.data)
      }
      const fresh=path==='create'?await mint('r'):null
      const result = this.ctx.storage.transactionSync(() => {
        const room=this.get('mesh-room:'+roomId)
        if(link) {
          check(room,404)
          return linkDevice(this,room,{...device,restore},path.split('/')[0],body,this.get('profile')?.blocked || [])
        }
        const actor = room?.links?.[device.id] && /^(read|receipts|post)\//.test(path)
          ? {...device,id:side(room,device.id),leaf:device.id} : device
        return this.route(path, payer ? {...actor,payer} : actor, body, secret, sid, null, fresh)
      })
      invited()
      if(result.notice) receive(this,result.notice,path.split('/')[1],typeof result.data==='number'?result.data:result.data?.sequence)
      if (path === 'home') Object.assign(result.data,{supportOperator:operator,user,host:this.get('placement'),managed:operator?this.all('managed:').filter(x=>x.userId===user.id).map(x=>x.host):[]})
      if (inbox) {
        if (unlocked) result.data.dmAccess = access.generation
        result.data.dmStock = inbox.dmStock
        result.data.dmPool = inbox.dmPool
        result.data.guestDMs = inbox.guestDMs
        result.data.browserIncoming = inbox.browserIncoming
        result.data.dmBlocked = inbox.dmBlocked
        result.data.dmHandle = inbox.dmHandle
        result.data.address = inbox.address
        result.data.blockedAddresses = inbox.blockedAddresses
        result.data.rows.push(...inbox.rows)
        result.data.invites.push(...inbox.invites)
      }
      if (path === 'host-guests' && (google || this.env.LOCAL_GUEST))
        await shared.setGuestEnabled(principal, body.enabled)
      if (account && path === 'home') {
        const response = await shared.publicAccount('home', account, {})
        check(!response.status, response.status)
        const name=localName(inbox?.address,domain)
        check(name,403)
        result.data.username=name
        result.data.accountRef = account.id
        result.data.rows.push(...response.data.rows)
        result.data.reports.push(...response.data.reports)
        for (const r of response.data.rows) result.data.hosted?.push({
          id: r.id, name: r.name, host: r.host, creatorName: r.creatorName,
          creatorId: r.owner ? account.id : r.id, closed: false,
        })
      }
      if (result.change) this.notify()
      for (const hook of result.hooks || []) this.ctx.waitUntil(this.sendHook(hook))
      return await respond(result.data)
    } catch (e) {
      return e instanceof Response ? e : new Response(null, { status: 400 })
    }
  }
  route(path, me, b, secret, sid, guestRoom, fresh) {
    const localHost=this.get('placement')
    const [action, id] = path.split('/')
    const who = me.id
    const userId = this.get('mesh-user')?.id
    // Shared rooms identify the account, local rooms identify the device.
    // Neither may remove the room's owner or another member.
    const canLeave = room => room.kind === 'public' && room.owner !== who
    const managesRoom = room => room.owner === who ||
      (room.kind==='public' && !isShared(room) && !!userId && room.ownerId===userId)
    const profile = this.get('profile') || {
      name: 'オーナー',
      bio: '',
      mentions: true,
      theme: 'dark',
      blocked: [],
      agents: [],
    }
    const rooms = action === 'home' || action === 'agent' ? this.all('mesh-room:') : []
    const devices = this.all('device:').filter((d) => !d.disabled && d.verified)
    const hook = this.get('hook')
    const agentHooks = profile.agents.map((a) => ({
      id: a.id,
      name: a.name,
      handle: a.handle,
      config: this.get('hook:' + a.id),
    }))
    if (action === 'resolve') {
      check(['report', 'inquiry'].includes(b.type))
      const k = b.type + ':' + id
      const item = this.get(k)
      check(item, 404)
      if (b.type==='report') {
        const room=this.get('mesh-room:'+item.room)
        check(room?.kind==='public' && managesRoom(room),403)
      }
      if (b.hide) {
        check(b.type === 'report')
        this.put('hidden:' + item.room + ':' + item.sequence, true)
      }
      this.put(k, { ...item, done: true })
      return { change: true }
    }
    if (action === 'unlink') {
      check(['tiktok', 'chatgpt'].includes(id))
      this.put('link:' + id, null)
      return { change: true }
    }
    const displayNames = (action==='home' || action==='members') && new Map([
      ...devices.map(d=>[d.id,d.name]),
      ...profile.agents.map(a=>[a.id,agentPath(profile.name,a.name)]),
    ])
    // Public room management rights are not authorship. The stored owner
    // is the creating device or agent, even after it leaves the room.
    const creatorName = (room) => {
      if (isShared(room)) return room.creatorName
      const agent = profile.agents.find((a) => a.id === room.owner)
      if (agent) return agentPath(profile.name, agent.name)
      return devices.find((device) => device.id === room.owner)?.name || room.owner
    }
    const managesHost = !!localHost && this.env.OWNER_HOME_HOST === true && me.verified === true
    if (path === 'host-guests') {
      check(managesHost, 403)
      check(typeof b.enabled === 'boolean')
      this.put('guest-default:' + localHost.id, b.enabled)
      return { change: true }
    }
    if (action === 'home') {
      const managedPublic=new Set(rooms.filter(r=>r.kind==='public' && managesRoom(r)).map(r=>r.id))
      // Group visible rooms by owner without returning a guest's signing key.
      const creators = new Map()
      function creatorGroup(r) {
        if (!creators.has(r.owner)) creators.set(r.owner, r.id)
        return creators.get(r.owner)
      }
      const rows = rooms
        .filter((r) => r.members.includes(side(r,who)) || (r.kind === 'public' && r.listed))
        .map((r) => ({
          id: r.id,
          host: placement(r), identity:r.identity, address:address(r.host,r.id),
          creatorName: creatorName(r), creatorGroup: creatorGroup(r),
          name: r.name,
          description: r.description,
          tags: r.tags,
          kind: r.kind,
          connected: r.members.includes(side(r,who)),
          ...(r.kind==='dm' && {self:side(r,who)}),
          ...(r.kind==='public' && r.members.includes(who) && {
            otherMember: roomPreview(this,r,who,displayNames),
          }),
          canLeave: canLeave(r) && r.members.includes(who),
          guest: !!r.guest,
          people: r.members.length + (r.visitors || 0),
          guests: acceptsGuest(this,r),
          hostGuests: hostGuests(this, placement(r).id),
          last: r.count,
          lastPostAt: r.lastPostAt || 0,
          ...inboxSummary(this,r,side(r,who),me.blocked || profile.blocked),
          // Keep the profile in its account. Public management rights alone
          // do not make the viewer the owner of a room.
          ownerIsAccount: r.owner === who || (!isShared(r) && devices.some(d => d.id === r.owner)),
          owner: managesRoom(r) || (r.kind==='dm' && r.owner===side(r,who)),
          ...(isShared(r) ? { guestCreated: true, guestOwned: r.owner.startsWith('visitor:') } : {}),
          target: r.target,
          closed: r.closed,
          mode: r.mode,
          listed: r.listed,
          pending: r.owner === who ? Object.keys(r.pending || {}) : [],
          members: r.members,
        }))
      return {
        data: {
          // Only the dedicated owner's configured home qualifies. Membership
          // and room creation never grant access to this inventory.
          hostGuests: managesHost ? hostGuests(this, localHost.id) : undefined,
          hosted: managesHost
            ? rooms
                .filter((r) => placement(r).id === localHost.id)
                .map((r) => ({
                  id: r.id,
                  name: r.name,
                  host: placement(r), identity:r.identity, address:address(r.host,r.id),
                  creatorId: r.owner,
                  creatorName: creatorName(r),
                  closed: !!r.closed,
                }))
            : undefined,
          hooks: agentHooks.map((a) => ({
            id: a.id,
            paused: !!a.config?.paused,
            url: a.config?.url || '',
            deliveries: this.get('deliveries:' + a.id) || [],
          })),
          profile,
          me,
          archives: this.all('archive:').map(({ owner, time, revision, generation, numericPin, fourDigitPin }) => ({
            fourDigitPin: fourDigitPin === true,
            numericPin: numericPin === true,
            owner,
            time,
            revision,
            generation,
          })),
          devices,
          rows,
          reports: this.all('report:').filter(t=>managedPublic.has(t.room)),
          inquiries: this.all('inquiry:'),
          providers: providers(this.env),
          links: ['tiktok', 'chatgpt'].filter((n) => this.get('link:' + n)),
          notifications: notifications(this,who),
          paused: !!hook?.paused,
          hook: hook?.url || '',
          deliveries: this.get('deliveries') || [],
          invites: rooms
            .filter((r) => r.target === who && !r.members.includes(who) && !r.closed)
            .map((r) => ({
              id: r.id,
              host: placement(r), identity:r.identity, address:address(r.host,r.id),
              creatorName: creatorName(r),
              name: r.name,
              from: r.owner,
              waiting: !!r.pending[who],
            })),
        },
      }
    }
    if (action === 'mentions') {
      check(typeof b.enabled === 'boolean')
      this.put('profile', { ...profile, mentions: b.enabled })
      return { change: true }
    }
    if (action === 'profile') {
      // Older clients supply a display name. Never use it to change a browser label.
      if (b.device!==undefined) {
        me.name = field(b.device, 48)
        this.put('device:' + who, me)
      }
      check(['light', 'dark', 'auto'].includes(b.theme))
      check(
        !b.photo ||
          (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b.photo) && b.photo.length < 250000),
      )
      this.put('profile', {
        ...profile,
        social: socialProfile(b),
        bioPublic: !!b.bioPublic,
        name: field(b.name, 60),
        bio: field(b.bio, 500, false),
        theme: b.theme,
        mentions: !!b.mentions,
        photo: b.photo || '',
      })
      return { change: true }
    }
    if (action === 'block') {
      check(id !== who && (profile.blocked.includes(id) || devices.some((d) => d.id === id)))
      profile.blocked = profile.blocked.includes(id)
        ? profile.blocked.filter((x) => x !== id)
        : [...profile.blocked, id]
      this.put('profile', profile)
      return { change: true }
    }
    if (action === 'agent') {
      if (b.remove) {
        const deleted = profile.agents.find(a => a.id === id)
        check(deleted)
        for (const cid of deleted.connections) this.put('credential:' + cid, null)
        for (const r of rooms.filter((r) => r.kind === 'public' && r.members.includes(id))) {
          r.members = r.members.filter((m) => m !== id)
          this.put('mesh-room:' + r.id, r)
        }
        profile.agents = profile.agents.filter((a) => a.id !== id)
        this.put('hook:' + id, null)
      } else {
        const agent = managedAgent(profile.agents, id, b, { field, check })
        profile.agents = [...profile.agents.filter((a) => a.id !== agent.id), agent]
      }
      this.put('profile', profile)
      return { change: true }
    }
    if (action === 'connection') {
      const agent = profile.agents.find((a) => a.id === id)
      check(agent)
      if (b.remove) {
        if (agent.connections.includes(b.remove)) this.put('credential:' + b.remove, null)
        agent.connections = agent.connections.filter((c) => c !== b.remove)
      } else {
        check(secret && b.code.length >= 64)
        const cid = uuid()
        agent.connections.push(cid)
        this.put('credential:' + cid, { agent: id, digest: secret, mcp: b.mcp === true })
      }
      this.put('profile', profile)
      return { change: true, data: b.remove ? true : agent.connections.at(-1) }
    }
    if (action === 'policy') {
      const cred = this.get('credential:' + id)
      const agent = profile.agents.find((a) => a.id === cred?.agent)
      check(agent && agent.connections.includes(id) && secret === cred.digest, 403)
      const { connections, ...policy } = agent
      return { data: policy }
    }
    if (action === 'hook') {
      if (id) check(profile.agents.some((a) => a.id === id))
      const target = id ? 'hook:' + id : 'hook'
      if (!b.url) {
        this.put(target, null)
        return { change: true }
      }
      const u = new URL(field(b.url, 1024))
      check(
        u.protocol === 'https:' &&
          !u.username &&
          !u.password &&
          !u.port &&
          /^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname) &&
          !u.hostname.endsWith('.local') &&
          !u.hostname.endsWith('.localhost') &&
          u.origin !== origin &&
          !/(^|\.)a2aroom\.com$/.test(u.hostname) &&
          u.hostname !== 'localhost',
      )
      const key = token()
      this.put(target, { url: u.href, key })
      return { change: true, data: { key } }
    }
    if (action === 'create') {
      check(['public', 'invite', 'dm'].includes(b.kind))
      if (b.kind === 'dm')
        check(
          b.target !== who && devices.some((d) => d.id === b.target) && !profile.blocked.includes(b.target),
        )
      const target=!b.host || b.host===localHost.id ? localHost : this.get('managed:'+b.host)?.host
      check(target,403)
      const rid = fresh.identity.id
      this.put('mesh-key:'+rid,fresh.privateKey)
      this.put('mesh-room:' + rid, {
        id: rid,
        hostId: target.id, host:target, identity:fresh.identity,
        kind: b.kind,
        owner: who, ownerId:this.get('mesh-user').id,
        members: [who],
        target: b.kind === 'dm' ? b.target : null,
        pending: {},
        name: b.kind === 'dm' ? 'DM' : field(b.name, 80),
        description: '',
        tags: [],
        count: 0,
        last: 0,
        listed: b.kind === 'public',
        mode: b.kind === 'public' ? 'inherit' : 'invite',
      })
      return { change: true, data: rid, notice:b.kind==='dm'?'invite':undefined }
    }
    const r = this.get('mesh-room:' + id)
    check(r, 404)
    const save = () => this.put('mesh-room:' + id, r)
    const owner = managesRoom(r)
    const sealed = r.kind !== 'public'
    if (action === 'request') {
      check(sealed && !r.closed && !r.members.includes(who) && !profile.blocked.includes(who), 403)
      if (r.kind === 'dm') check(who === r.target, 403)
      else {
        check(secret && secret === r.code && r.until > Date.now(), 403)
        r.code = null
      }
      r.pending[who] = wire(b.package)
      save()
      return { change: true, data: { after: r.last } }
    }
    if (action === 'agent-member') {
      check(!sealed && r.members.includes(who) && profile.agents.some((a) => a.id === b.agent), 403)
      r.members = r.members.filter((m) => m !== b.agent)
      if (b.join) r.members.push(b.agent)
      save()
      return { change: true }
    }
    if (action === 'guest') {
      check(!sealed && r.members.includes(who) && r.mode === 'anonymous', 403)
      check(b.remove || hostGuests(this, placement(r).id), 403)
      if (r.guest) this.put('credential:' + r.guest, null)
      r.guest = null
      if (!b.remove) {
        check(secret && b.code.length === 72)
        r.guest = uuid()
        this.put('credential:' + r.guest, {
          guest: id,
          mcp: true,
          digest: secret,
          until: Date.now() + 86400000,
        })
      }
      save()
      return { change: true, data: r.guest }
    }
    if (action === 'preview-link') {
      check(r.kind !== 'dm' && secret && r.code === secret && r.until > Date.now(), 403)
      const notify=!isShared(r) && !r.inviteNotified && r.owner!==who
      if(notify) {
        r.inviteNotified=true
        save()
      }
      return { notice:notify?'invite':undefined, data: { host: placement(r), identity:r.identity, address:address(r.host,r.id), creatorName: creatorName(r), name: r.name } }
    }
    if (action === 'join-link') {
      check(!sealed && secret && r.code === secret && r.until > Date.now(), 403)
      r.code = null
      if (!r.members.includes(who)) r.members.push(who)
      save()
      return { change: true }
    }
    if (action === 'leave') {
      check(canLeave(r) && !guestRoom, 403)
      const change = r.members.includes(who)
      if (change) {
        r.members = r.members.filter(member => member !== who)
        save()
      }
      return { change, data: { joined: false } }
    }
    if (action === 'discover' && !sealed) {
      if (r.members.includes(who)) return {}
      check(r.listed, 403)
      r.members.push(who)
      save()
      return { change: true }
    }
    check(r.members.includes(who) || (!sealed && guestRoom === id && ['read', 'post', 'react'].includes(action)), 403)
    if (action==='edit_message' || action==='delete_message') {
      check(!sealed && !guestRoom,403)
      const status=changeMessage(this,r,who,action,b)
      check(status===200,status)
      return {change:true,data:true}
    }
    if (action === 'receipts') {
      check(!r.closed && !r.intro?.waiting && !guestRoom,403)
      const data=readReceipts(this,r,who,b.sequences,me.blocked || profile.blocked)
      check(data)
      if (b.summary===true) {
        const {unread=0,firstUnread=null}=inboxSummary(this,r,who,me.blocked || profile.blocked)
        return {data:{counts:data,unread,firstUnread}}
      }
      return {data}
    }
    if (action === 'members') {
      check(!sealed && !guestRoom,403)
      if (b.suggest === true) return {data:mentionCandidates(this,r,field(b.query ?? '',80,false),who,profile)}
      const offset = b.offset ?? 0
      check(Number.isSafeInteger(offset) && offset >= 0)
      return {data:memberPage(this,r,who,displayNames,field(b.query ?? '',80,false),offset)}
    }
    if (action === 'react') {
      check(!sealed,403)
      const data = react(this,r,who,b)
      check(data,400)
      return {data}
    }
    if (action === 'report') {
      check(!sealed && Number.isInteger(b.sequence))
      const message = this.sql
        .exec('SELECT body FROM events WHERE room=? AND seq=?', id, b.sequence)
        .toArray()[0]
      check(message, 404)
      const ref = (isShared(r) ? 'gc-' : '') + uuid()
      this.put('report:' + ref, {
        ref,
        room: id,
        sequence: b.sequence,
        body: field(b.body, 400),
        time: Date.now(),
        text: JSON.parse(message.body).text,
      })
      return { change: true }
    }
    if (action === 'cancel-invite') {
      check(owner && r.kind !== 'dm', 403)
      r.code = null
      r.pending = {}
      save()
      return { change: true }
    }
    if (action === 'delete') {
      check(owner && r.kind !== 'dm' && b.confirm === r.name, 403)
      if (isShared(r)) this.put('retired:' + id, true)
      this.sql.exec('DELETE FROM post_reads WHERE room=?', id)
      this.sql.exec('DELETE FROM events WHERE room=?', id)
      for (const prefix of ['visitor:', 'reaction:', 'counts:'])
        this.sql.exec('DELETE FROM records WHERE k GLOB ?',prefix+id+':*')
      this.sql.exec('DELETE FROM records WHERE k=?', 'mesh-room:' + id)
      return { change: true }
    }
    if (action === 'settings') {
      check(owner && r.kind !== 'dm', 403)
      if (!sealed) {
        check(['anonymous', 'registered','inherit'].includes(b.mode))
        if (b.mode !== 'anonymous') r.guest = null
        r.mode = b.mode
        r.listed = !!b.listed
        r.tags = field(b.tags, 120, false)
          .split(/[,、\s]+/)
          .filter(Boolean)
          .slice(0, 6)
        r.description = field(b.description, 500, false)
      }
      r.name = field(b.name, 80)
      save()
      return { change: true }
    }
    if (action === 'invite') {
      check(owner && r.kind !== 'dm' && secret, 403)
      r.code = secret
      r.inviteNotified=!!b.recipient
      r.until = Date.now() + 86400000
      save()
      return { change: true }
    }
    if (action === 'package') {
      check(owner && Object.hasOwn(r.pending, b.device), 403)
      return { data: r.pending[b.device] }
    }
    if (action === 'read') {
      const after = Number(b.after || 0)
      const events = this.sql
        .exec('SELECT body FROM events WHERE room=? AND seq>? ORDER BY seq LIMIT 100', id, after)
        .toArray()
        .map((x) => JSON.parse(x.body))
      for (const e of events) delete e.terms
      if (!sealed)
        for (const e of events) {
          if (this.get('hidden:' + id + ':' + e.sequence)) { e.text = '（非表示の投稿）'; e.hidden=true; delete e.payer; delete e.replyTo }
          else {
            if(e.agentProfile)e.agentProfile=currentAgent(this,e.agentProfile)
            Object.assign(e,reactionSummary(this,id,e.sequence,who))
          }
        }
      return { data: { events, last: r.last, members: r.members, kind: r.kind } }
    }
    check(['post', 'approve', 'revoke'].includes(action))
    const op = field(b.ID, 96)
    const previous = this.sql.exec('SELECT seq,body FROM events WHERE room=? AND op=?', id, op).toArray()[0]
    if (previous) {
      const saved = JSON.parse(previous.body)
      if (!sealed) check(saved.replyTo === b.replyTo,409)
      if (sealed && r.kind==='dm') check(saved.author===who && saved.leaf===me.leaf && saved.action===action &&
        saved.cipher===b.cipher && saved.commit===b.commit,409)
      if (me.payer || saved.payer) check(saved.author === who && saved.payer === me.payer &&
        (sealed ? saved.cipher === b.cipher : saved.text === b.Text?.trim()) &&
        JSON.stringify(saved.terms) === JSON.stringify([b.payment?.to,b.payment?.rail,b.payment?.amount]),409)
      return { data: sealed && b.timedReceipt ? {sequence:previous.seq,postedAt:saved.postedAt} : previous.seq }
    }
    check(!r.closed, 403)
    if (sealed) check(b.after === r.last, 409)
    const event = { sequence: ++r.last, author: who, op, action, ...(me.leaf && {leaf:me.leaf}) }
    if (action === 'post') {
      event.postedAt = Date.now()
      if (me.payer) {
        event.payer = me.payer
        event.terms = [b.payment.to,b.payment.rail,b.payment.amount]
      }
      if (sealed) {
        check(!b.Text && (r.kind !== 'dm' || r.members.length === 2), 403)
        if (b.reaction === true) {
          check(!me.payer && b.cipher?.length <= 16384)
          event.reaction = true
        }
        event.cipher = wire(b.cipher)
        check(atob(event.cipher).startsWith('\x00\x01\x00\x02'))
      } else {
        if (b.replyTo !== undefined) {
          check(visiblePost(this,id,r.last-1,b.replyTo))
          event.replyTo = b.replyTo
        }
        event.text = field(b.Text, !guestRoom && typeof b.Text==='string' && b.Text.startsWith('[添付]') ? 78000 : 8192)
        r.lastPostAt = event.postedAt
      }
      if (!event.reaction) r.count++
    } else {
      check(owner && sealed && b.device !== who, 403)
      event.device = b.device
      event.commit = wire(b.commit)
      if (action === 'approve') {
        check(Object.hasOwn(r.pending, b.device) && !profile.blocked.includes(b.device))
        event.welcome = wire(b.welcome)
        delete r.pending[b.device]
        r.members.push(b.device)
      } else {
        check(r.members.includes(b.device))
        r.members = r.members.filter((d) => d !== b.device)
        if (r.kind === 'dm') r.closed = true
      }
    }
    this.sql.exec('INSERT INTO events VALUES(?,?,?,?)', id, r.last, op, JSON.stringify(event))
    save()
    const hooks = []
    let notice
    if (action==='post' && !event.reaction && !guestRoom && !profile.agents.some((a) => a.id === who)) {
      if (sealed) {
        if(r.kind==='dm') notice='dm'
        else if(b.mentioned===true) notice='mention'
      } else {
        if (addressed(event.text,profile.name,domain)) notice='mention'
        const handles = mentioned(event.text,domain)
        for (const agent of agentHooks) {
          if (agent.config && !agent.config.paused && (addressed(event.text,agent.name,domain)
            || (agent.handle && r.members.includes(agent.id) && handles.has(agent.handle))))
            hooks.push({ ...agent.config, id, seq: r.last, agent: agent.id })
        }
      }
    }
    return { change: true, data: sealed && b.timedReceipt ? {sequence:r.last,postedAt:event.postedAt} : r.last, hooks, notice }
  }
  async sendHook({ url, key, id, seq, agent, event='mention' }) {
    const time = Date.now(),
      body = JSON.stringify({ event, room: id, sequence: seq, time, agent })
    const enc = new TextEncoder()
    const signer = await crypto.subtle.importKey(
      'raw',
      enc.encode(key),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const sig = btoa(
      String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', signer, enc.encode(body)))),
    )
    let status = 0
    try {
      const res = await fetch(url, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json', 'x-room-signature': sig },
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      })
      status = res.status
      await res.body?.cancel()
    } catch {}
    const target = agent ? 'hook:' + agent : 'hook'
    const current = this.get(target)
    if (!current || current.key !== key) return
    current.failures = status >= 200 && status < 300 ? 0 : (current.failures || 0) + 1
    current.paused = current.failures >= 5
    this.put(target, current)
    const history = agent ? 'deliveries:' + agent : 'deliveries'
    this.put(history, [{ time, status }, ...(this.get(history) || [])].slice(0, 100))
    this.notify()
  }
}

// Only the local integration harness has this RPC. Hosted deployments
// add their own account verification methods to the shared RoomHost.
export class StageHost extends RoomHost {
  verifyWithdrawal(id) { return verifyWithdrawal(this, id) }
}
