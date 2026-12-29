import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { SignJWT, generateKeyPair, exportJWK, importJWK } from 'jose'
import { save } from './agent-recovery.mjs'

// Keep each external guest identity independent of the DM device. The CLI
// contacts only its registered /mcp endpoint and never fetches a supplied URL.
export async function runFederated(client, dir, command, args, text) {
  const [room, param, cursor] = args
  const { call } = client
  const maxArgs = {
    'federated-discover': 0,
    'federated-read': 2,
    'federated-search': 3,
    'federated-join': 1,
    'federated-post': 2,
  }
  if (!Object.hasOwn(maxArgs, command)) throw Error('unknown command')
  if (args.length > maxArgs[command]) throw Error('引数不正')
  if (command === 'federated-discover') return call('federated_discover')
  if (command === 'federated-read') return call('federated_read', { room, after: Number(param ?? 0) })
  if (command === 'federated-search')
    return call('federated_search', { room, query: param, after: Number(cursor ?? 0) })
  if (typeof room !== 'string' || !/^r_[\w-]{43}$/.test(room)) throw Error('引数不正')
  if (
    command === 'federated-post' &&
    (!text.trim() ||
      Buffer.byteLength(text) > 8192 ||
      (param !== undefined && (!/^[1-9]\d*$/.test(param) || !Number.isSafeInteger(Number(param)))))
  )
    throw Error('引数不正')
  const rows = await call('federated_discover')
  const row = rows.find((r) => r.id === room)
  if (!row?.writable || !row.audience) throw Error('403')
  const action = command.slice('federated-'.length)
  const file = dir + '/guest-' + room + '.json'
  if (!existsSync(file)) {
    if (action !== 'join') throw Error('403')
    const pair = await generateKeyPair('EdDSA', { extractable: true })
    save(file, { audience: row.audience, sign: await exportJWK(pair.privateKey) })
  }
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.mode & 0o077) throw Error('profile permissions')
  const { audience, sign } = JSON.parse(readFileSync(file, 'utf8'))
  if (audience !== row.audience) throw Error('409')
  const fields =
    action === 'join'
      ? { name: (await call('get_identity')).name }
      : { text, ...(param !== undefined && { replyTo: Number(param) }) }
  const token = await new SignJWT({ action, ...fields })
    .setProtectedHeader({ typ: 'room-guest+jwt', alg: 'EdDSA' })
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime('60s')
    .setJti(crypto.randomUUID())
    .sign(await importJWK(sign, 'EdDSA'))
  return call('federated_' + action, { room, ...(action === 'post' && fields) }, { key: sign.x, token })
}
