// Ship one workerd module on all platforms. Only the server launcher
// supplies the platform bindings, never a request or a browser setting.
import { build } from 'esbuild'
import { writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const adapters = new Map([
  ['cloudflare:workers', 'export const { DurableObject } = __platform'],
  ['access', 'export const { origin, customOrigin, isStageOrigin } = __platform.access'],
  ['realm', 'export const { realmName, processRealm } = __platform.realm'],
  ['tenant-operators.json', 'export default __platform.operators'],
  ['withdrawal', 'export const { currentPrincipal, sharedList, retireIdentity, withdraw, continueWithdrawal, verifyWithdrawal } = __platform.withdrawal'],
])
const result = await build({
  stdin: { contents: "export { RoomHost } from './staging/host.js'", resolveDir: process.cwd() },
  format:'iife', globalName:'hostModule', bundle:true, write:false,
  minify:true, target:'es2022', legalComments:'inline', metafile:true,
  banner:{js:'export function createHost(__platform) {'},
  footer:{js:'return hostModule.RoomHost;\n}'},
  plugins:[{
    name:'platform-ports',
    setup(b) {
      b.onResolve({filter:/^(?:cloudflare:workers|\.\/(?:access|realm|withdrawal)(?:\.js)?|\.\/tenant-operators\.json)$/}, args => ({
        path:args.path.replace(/^\.\//,'').replace(/\.js$/,''), namespace:'platform',
      }))
      b.onLoad({filter:/.*/, namespace:'platform'}, args => ({contents:adapters.get(args.path)}))
    },
  }],
})
const inputs = Object.keys(result.metafile.inputs)
for (const name of adapters.keys()) assert(inputs.includes('platform:'+name),name)
for (const file of ['host','direct','mesh','mcp','room-members','relay','message-changes']) {
  assert(inputs.includes('staging/'+file+'.js'),file)
}
assert(!inputs.some(n => /(?:^|\/)(?:access\.js|assets\.json|tenant-operators\.json|withdrawal\.js|.*\.wasm)$/.test(n)))
const core = result.outputFiles[0].contents
await writeFile('staging/host-core.mjs',core)
console.log('Host module', core.length, createHash('sha256').update(core).digest('hex'))
