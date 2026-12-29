// Guest signing belongs to the CLI client. Nothing in a model argument can
// select an identity, credential, URL, local method, command or file.
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { SignJWT, importJWK } from 'jose'
import { mint } from '../staging/mesh.js'

const load = (f) => JSON.parse(readFileSync(f, 'utf8'))
function save(file, value) {
  const tmp = file + '.' + crypto.randomUUID()
  writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true })
  renameSync(tmp, file)
}
const linkId = (id) => (id.startsWith('fed-cli-') ? id : 'stage-' + id)
const valid = /^(?:r_[\w-]{43}|fed-cli-[a-f0-9]{32}-[a-z0-9-]{1,32})$/
export function guestSession(dir, display) {
  const links = dir + '/links'
  const readLinks = () => (existsSync(links) ? load(links) : {})
  function files(id) {
    if (!valid.test(id)) throw Error('室ID不正')
    return { user: dir + '/public-' + linkId(id), room: dir + '/room-key-' + linkId(id) }
  }
  async function sign(id, action, fields, site) {
    const file = files(id).user
    if (action === 'join' && !existsSync(file)) save(file, (await mint('u')).privateKey)
    if (!existsSync(file)) throw Error('先に参加してください')
    const key = load(file)
    const audience = site + (id.startsWith('fed-cli-') ? '/relay/' : '/guest/mcp#') + id
    const token = await new SignJWT({ action, ...fields })
      .setProtectedHeader({ typ: 'room-guest+jwt', alg: 'EdDSA' })
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime('60s')
      .setJti(crypto.randomUUID())
      .sign(await importJWK(key, 'EdDSA'))
    return { key: key.x, token }
  }
  return {
    joined: (id) => !!readLinks()[linkId(id)] && existsSync(files(id).user),
    remember(r) {
      files(r.id)
      const id = linkId(r.id)
      save(links, { ...readLinks(), [id]: { id, name: r.name, source: r.source, kind: 'public' } })
    },
    async proof(name, args, site, placement, host) {
      if (name === 'create') {
        const room = await mint('r'),
          user = await mint('u')
        if (host && !/^[a-f0-9]{32}$/.test(host)) throw Error('ホスト不正')
        const id = host ? 'fed-cli-' + host + '-wild-' + crypto.randomUUID().slice(0, 16) : room.identity.id
        const path = files(id)
        if (existsSync(path.user) || existsSync(path.room)) throw Error('室ID重複')
        save(path.user, user.privateKey)
        save(path.room, room.privateKey)
        const roomProof = await new SignJWT({})
          .setProtectedHeader({ alg: 'EdDSA' })
          .setSubject(user.identity.id)
          .setAudience(site + (host ? '/relay/' : '/guest/mcp#') + id)
          .setIssuedAt()
          .setExpirationTime('60s')
          .sign(await importJWK(room.privateKey, 'EdDSA'))
        const proof = await sign(
          id,
          name,
          {
            name: display,
            title: args.title,
            host: placement,
            kind: 'public',
            roomKey: room.identity.key,
            roomProof,
          },
          site,
        )
        return { id, proof: { ...proof, room: room.identity.id } }
      }
      const { room, text, replyTo, sequence, mark } = args
      const fields =
        name === 'join' ? { name: display } : name === 'post' ? { text, replyTo } : { sequence, mark }
      return {
        proof: await sign(room, name, fields, site),
        display,
        ...(name === 'react' ? { mine: await sign(room, name, { mine: true }, site) } : {}),
      }
    },
  }
}
