// Explicit operator configuration only. Never dial a domain taken from a login form.
import { constants, closeSync, fstatSync, openSync, readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { connect, isIP } from 'node:net'
import { connect as connectTLS } from 'node:tls'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'

const check = ok => { if (!ok) throw Error('Invalid mail settings or response') }
const dns = value => value.length <= 253 && value.split('.').every(label =>
  /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label))

// Deliberately restrict SMTP envelopes to ASCII dot-atoms. Local parts may
// distinguish case. Never apply provider-specific alias rules to an identity.
export function mailbox(input) {
  if (typeof input !== 'string' || input.length > 254 || /[^!-~]/.test(input)) return null
  const parts = input.split('@')
  const [local, domain] = parts
  if (parts.length !== 2 || local.length > 64 ||
      !local.split('.').every(part => /^[a-zA-Z0-9_+-]+$/.test(part)) ||
      !domain.includes('.') || !dns(domain)) return null
  return local + '@' + domain.toLowerCase()
}

function loadFile(path, secret) {
  check(typeof path === 'string' && isAbsolute(path))
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    check(st.isFile() && st.size > 0 && st.size <= (secret ? 1024 : 128*1024))
    if (secret) check(st.uid === process.getuid() && !(st.mode & 0o077) && st.nlink === 1)
    return readFileSync(fd, 'utf8')
  } finally { closeSync(fd) }
}

// Consume only a reply to the outstanding command. No pipelining. Reject
// extra replies, fragmented line floods and plaintext after STARTTLS.
function reply(socket, expected) {
  return new Promise((resolve,reject) => {
    let tail = '', bytes = 0
    const lines = []
    function finish(ok) {
      socket.off('data', data)
      socket.off('close', failed)
      socket.off('error', failed)
      if (ok) resolve(lines)
      else reject(Error('Mail relay failed'))
    }
    const failed = () => finish(false)
    function data(chunk) {
      bytes += chunk.length
      if (bytes > 16384) return failed()
      tail += chunk.toString('latin1')
      for (;;) {
        const end = tail.indexOf('\r\n')
        if (end < 0) { if (tail.length > 1024) failed(); return }
        const line = tail.slice(0,end)
        tail = tail.slice(end+2)
        if (end > 1024 || !/^\d\d\d(?:[ -][^\r\n]*)?$/.test(line) ||
            Number(line.slice(0,3)) !== expected || lines.length >= 40) return failed()
        lines.push(line.slice(4))
        if (line[3] !== '-') return finish(!tail)
      }
    }
    if (socket.destroyed) return failed()
    socket.on('data', data)
    socket.once('close', failed)
    socket.once('error', failed)
  })
}

export function smtpSender(config, origin) {
  check(config && Object.getPrototypeOf(config) === Object.prototype &&
    Object.keys(config).every(k => ['host','port','from','secure','user','passwordFile','caFile'].includes(k)))
  const {host,port,secure,user,passwordFile,caFile} = config
  const from = mailbox(config.from)
  check(from && typeof host === 'string' && (isIP(host) || dns(host)) && !host.includes('%') &&
    typeof secure === 'boolean' && Number.isInteger(port) && port > 0 && port <= 65535)
  let auth
  if (user !== undefined || passwordFile !== undefined) {
    check(typeof user === 'string' && user.length && user.length <= 254 && !/[\x00-\x1f\x7f]/.test(user))
    const password = loadFile(passwordFile, true).replace(/\r?\n$/, '')
    check(password && !/[\x00\r\n]/.test(password))
    auth = Buffer.from('\0'+user+'\0'+password).toString('base64')
  }
  const tls = {host, servername:isIP(host) ? undefined : host, rejectUnauthorized:true,
    minVersion:'TLSv1.2', ...(caFile !== undefined && {ca:loadFile(caFile,false)})}
  const domain = from.split('@')[1]
  const active = new Set()
  let closed = false
  async function send(to, code, purpose) {
    check(!closed && mailbox(to) && /^\d{8}$/.test(code) && active.size < 8)
    const connection = connect({host,port})
    active.add(connection)
    let socket = connection
    const timeout = setTimeout(() => connection.destroy(), 15000)
    const fail = () => connection.destroy()
    connection.on('error',fail)
    function ask(line, status) {
      const pending = reply(socket,status)
      socket.write(line+'\r\n')
      return pending
    }
    async function encrypt() {
      socket = connectTLS({...tls,socket:connection})
      socket.on('error', fail)
      await once(socket,'secureConnect', {signal:AbortSignal.timeout(15000)})
      check(socket.authorized)
    }
    try {
      if (secure) await encrypt()
      await reply(socket,220)
      let features = await ask('EHLO '+domain,250)
      if (!secure) {
        check(features.some(f => /^STARTTLS$/i.test(f)))
        await ask('STARTTLS',220)
        await encrypt()
        features = await ask('EHLO '+domain,250)
      }
      if (auth) {
        check(features.some(f => /^AUTH[ =]/i.test(f) && f.split(/[ =]+/).some(p => /^PLAIN$/i.test(p))))
        await ask('AUTH PLAIN '+auth,235)
      }
      await ask('MAIL FROM:<'+from+'>',250)
      await ask('RCPT TO:<'+to+'>',250)
      await ask('DATA',354)
      const action = purpose === 'withdraw' ? 'account deletion' : 'sign-in'
      await ask([
        'From: '+from, 'To: '+to, 'Date: '+new Date().toUTCString(),
        'Message-ID: <'+randomUUID()+'@'+domain+'>', 'Subject: A2aroom '+action+' code',
        'Content-Type: text/plain; charset=us-ascii', '',
        'A2aroom '+action+' on '+origin, '', code, '',
        'This code expires in five minutes and works only in the requesting browser.',
        'Never share it. Ignore this email if you did not request '+action+'.', '.',
      ].join('\r\n'),250)
      socket.write('QUIT\r\n')
    } finally {
      clearTimeout(timeout)
      active.delete(connection)
      socket.destroy()
      connection.destroy()
    }
  }
  function close() {
    closed = true
    for (const connection of active) connection.destroy()
  }
  return {send, close}
}
