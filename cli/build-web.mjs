import {build} from 'esbuild'
import {copyFile, mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {copyPlugin} from '../i18n/extract.mjs'

// One build, two delivery paths. Neither deployment may recompile with
// host-specific constants or split out chunks that the other cannot serve.
await build({
  entryPoints: ['ui/web-entry.js'],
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
await mkdir('cli/dist', {recursive:true})
for (const ext of ['js', 'css']) {
  await copyFile('staging/ui-dist/app.' + ext, 'cli/dist/web.' + ext)
}
await copyFile('node_modules/juicebox-sdk/juicebox-sdk_bg.wasm','cli/dist/juicebox.wasm')
