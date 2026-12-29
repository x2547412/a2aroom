import { copyPlugin } from '../i18n/extract.mjs'
import { createHash } from 'node:crypto'
import { copyFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { resolve } from 'node:path'

await build({
  entryPoints: ['ui/app.jsx'],
  define: { STAGING_UI: 'true' },
  loader: { '.svg': 'dataurl' },
  bundle: true,
  jsx: 'automatic',
  format: 'esm',
  minify: true,
  external: ['/icons/*', '/stickers/*', '/room-title.woff2'],
  outfile: 'staging/ui-dist/app.js',
  plugins: [copyPlugin,
    {
      name: 'stage-style',
      setup(builder) {
        builder.onResolve({ filter: /^\.\/app\.css$/ }, () => ({ path: resolve('ui/parity/stage.css') }))
      },
    },
  ],
})
await copyFile('staging/intro-renewal.webp', 'staging/ui-dist/intro-renewal.webp')
await copyFile('node_modules/juicebox-sdk/juicebox-sdk_bg.wasm', 'staging/ui-dist/juicebox.wasm')
await copyFile('staging/verify.html', 'staging/ui-dist/verify.html')
await build({
  entryPoints: ['staging/verify.js'],
  bundle: true,
  minify: true,
  format: 'esm',
  banner: { js: 'const verificationId=crypto.randomUUID();' },
  define: { CHECK_ID: 'verificationId' },
  outfile: 'staging/ui-dist/verify.js',
})

// Keep the first paint independent of the main stylesheet and React bundle.
const boot = await build({
  entryPoints: ['staging/boot.css'], bundle: true, minify: true, write: false,
})
const watch = (await build({entryPoints:['staging/boot-watch.js'], bundle:true, minify:true, write:false})).outputFiles[0].text
const hash = createHash('sha256').update(watch).digest('base64')
await writeFile('staging/ui-dist/boot.js', `export const watch=${JSON.stringify(watch)}, hash='${hash}';export default ${JSON.stringify(boot.outputFiles[0].text)}`)

// A single Node executable with the same OpenMLS build as the browser.
const {readFile} = await import('node:fs/promises')
const {gzipSync} = await import('node:zlib')
await build({
  entryPoints:['cli/agent-command.mjs'],platform:'node',target:'node24',format:'esm',
  banner:{js:"#!/usr/bin/env node\nimport {createRequire as nodeRequire} from 'node:module';const require=nodeRequire(import.meta.url);"},
  define:{AGENT_MLS_GZIP:JSON.stringify(gzipSync(await readFile('ui/official/mls.wasm')).toString('base64'))},
  outfile:'staging/ui-dist/a2aroom-agent.mjs',bundle:true,minify:true,legalComments:'inline',
})
