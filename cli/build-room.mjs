// Only room.mjs dispatches CLI commands in the embedded runtime. Its
// standalone source dependencies must never launch their own entry points.
import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {build} from 'esbuild'

assert.equal(process.argv.length,3)
const result=await build({
  entryPoints:['cli/room.mjs'],platform:'node',bundle:true,format:'esm',write:false,
  metafile:true,external:['./host.mjs','bufferutil','utf-8-validate'],
  define:{'import.meta.main':'false'},
  banner:{js:"import {createRequire} from 'node:module';const require=createRequire(import.meta.url);"},
})
for(const name of ['operator','approval','transfer','transfer-wire','serving'])
  assert(Object.hasOwn(result.metafile.inputs,'cli/replica-'+name+'.mjs'))
assert.equal(result.outputFiles.length,1)
const output=result.outputFiles[0]
assert(!output.text.includes('import.meta.main'))
await writeFile(process.argv[2],output.contents,{flag:'wx'})
