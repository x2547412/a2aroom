import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
export async function start(dir, outboundService, cliKey, testBindings = {}, tls = {}) {
  const result = await build({
    entryPoints: [cliKey ? 'cli/local.js' : 'staging/local.js'],
    bundle: true,
    write: false,
    external: ['cloudflare:*', '*.wasm', './host-core.mjs'],
    format: 'esm',
  })
  const mf = new Miniflare({
    ...convertV4MiniflareOptions({
      // CLI hosts need no remote request metadata, even on a fresh installation.
      ...(cliKey ? {cf:false} : {}),
      host: '127.0.0.1',
      port: 0,
      https: !!testBindings.LOCAL_GOOGLE || !!testBindings.LOCAL_FEDERATION,
      ...tls,
      bindings: cliKey ? { CLI_KEY: cliKey, ...testBindings } : testBindings,
      outboundService,
      compatibilityDate: '2026-06-01',
      modules: [
        { type: 'ESModule', path: 'local.js', contents: result.outputFiles[0].text },
        ...(cliKey ? [{ type: 'ESModule', path: 'host-core.mjs', contents: readFileSync('staging/host-core.mjs','utf8') }] : []),
        {
          type: 'CompiledWasm',
          path: 'realm/pkg/stage_realm_bg.wasm',
          contents: readFileSync('staging/realm/pkg/stage_realm_bg.wasm'),
        },
      ],
      durableObjects: { HOST: { className: 'StageHost', useSQLite: true } },
      kvNamespaces: ['FILES'],
    }),
    resourcePersistencePath: resolve(dir),
  })
  if (cliKey) {
    await mf.ready
    return mf
  }
  const files = await mf.getKVNamespace('FILES')
  for (const [file, [hash, n]] of Object.entries(JSON.parse(readFileSync('staging/assets.json')))) {
    const bytes = readFileSync(
      file.startsWith('lp/')
        ? 'staging/lp/dist/' + file.slice(3)
        : ['room-title.woff2', 'OFL.txt'].includes(file) ? 'staging/fonts/' + file
        : ['app.js', 'app.css', 'intro-renewal.webp','juicebox.wasm', 'verify.html', 'verify.js', 'a2aroom-agent.mjs'].includes(file)
          ? 'staging/ui-dist/' + file
          : 'ui/official/' + file,
    )
    const chunk = file === 'lp/harbor-darwin-arm64.tar.gz' || file.startsWith('lp/a2aroom-next-') ? 480000 : 120000
    for (let i = 0; i * chunk < n; i++)
      await files.put(hash + '-' + i, bytes.subarray(i * chunk, (i + 1) * chunk))
  }
  return mf
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mf = await start('build/local-db',undefined,undefined,{LOCAL_GOOGLE:true})
  console.log(String(await mf.ready))
  process.stdin.once('data', async () => {
    await mf.dispose()
    process.exit()
  })
}
