import {build} from 'esbuild'
import {hostCopyPlugin} from '../i18n/extract.mjs'
await build({
  entryPoints:['ui/IndependentApp.jsx'],outfile:'cli/dist/web.js',
  bundle:true,jsx:'automatic',format:'esm',minify:true,
  loader:{'.svg':'dataurl'},define:{STAGING_UI:'true'},
  external:['/icons/*','/stickers/*','/room-title.woff2'],
  plugins:[hostCopyPlugin],
})
