import module from './realm/pkg/stage_realm_bg.wasm'
import * as glue from './realm/pkg/stage_realm_bg.js'
const wasm = new WebAssembly.Instance(module, { './stage_realm_bg.js': glue }).exports
glue.__wbg_set_wasm(wasm)
wasm.__wbindgen_start()

export const realmName = (sub, generation, index) => 'vault:' + sub + ':' + generation + ':' + index
export function processRealm(host, input, auth) {
  const grant = host.get('grant:' + auth)
  if (!grant || grant.until < Date.now() || input.length > 2048) throw new Response(null, { status: 403 })
  const stored = host.sql.exec("SELECT v FROM records WHERE k='share'").toArray()[0]?.v
  const bytes = glue.handle(
    input,
    new Uint8Array(stored || 0),
    crypto.getRandomValues(new Uint8Array(32)),
    grant.write,
  )
  const split = 4 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(0)
  if (bytes.length > split)
    host.sql.exec("INSERT OR REPLACE INTO records VALUES('share',?)", bytes.slice(split).buffer)
  return new Response(bytes.slice(4, split), {
    headers: { 'Content-Type': 'application/cbor', 'Cache-Control': 'no-store' },
  })
}
