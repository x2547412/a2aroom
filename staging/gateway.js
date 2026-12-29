import {regionTag,displaySupported,firstSupported} from '../i18n/static.js'
import { endpoint } from './catalog.js'
import pushScript from './push-script.js'
import bootStyles, {watch, hash as watchHash} from './ui-dist/boot.js'
import {connectPolicy} from './federation'
import { realmName } from './realm'
import assets from './assets.json'
const denied = () => new Response(null, { status: 403 })
const types = {
  woff2: 'font/woff2',
  txt: 'text/plain; charset=utf-8',
  html: 'text/html; charset=utf-8',
  js: 'text/javascript',
  css: 'text/css',
  png: 'image/png',
  webp: 'image/webp',
  wasm: 'application/wasm',
}
export const retiredPath = path => /^\/(ui|lp)(?:\/|$)/.test(path)
export const missing = () => new Response(null, {status: 404})

export function serveLanding(req, env) {
  const {pathname} = new URL(req.url)
  if (req.method !== 'GET' || retiredPath(pathname)) return missing()
  const file = pathname.slice(1) || 'index.html'
  const shared = ['icons/brand-mark.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png']
  return serveFile(shared.includes(file) ? file : 'lp/' + file, env, req)
}

// Only pass a supported display language into HTML. No country or IP is stored.
const loading={
  ja:['読み込み中','アプリを起動しています…','読み込みが完了しませんでした。','画面を表示できませんでした。','再読み込み'],
  en:['Loading','Opening A2aroom…','Loading took too long.','Could not open the app.','Reload'],
  'zh-Hans':['加载中','正在打开 A2aroom…','加载超时。','无法打开应用。','重新加载'],
}
function bootLanguage(req,env,region){
  if(!req)return 'ja'
  const key=env.PRODUCTION?'a2aroom_language':'a2aroom_stage_language'
  const saved=req.headers.get('cookie')?.split(/;\s*/).find(row=>row.startsWith(key+'='))?.split('=')[1]
  if(displaySupported(saved))return saved
  if(region)return region
  const preferences=(req.headers.get('accept-language')||'').split(',').map(tag=>tag.trim().split(';')[0])
  return firstSupported(preferences)
}

async function serveFile(file, env, req) {
  if (!Object.hasOwn(assets, file)) return new Response(null, { status: 404 })
  const region=file.endsWith('.html') ? regionTag(req?.cf?.country) : ''
  const languageHint=region ? ' data-region-language="'+region+'"' : ''
  const language=file==='index.html' ? bootLanguage(req,env,region) : 'ja'
  const copy=loading[language]
  const [hash, size] = assets[file]
  const binary = file === 'lp/harbor-darwin-arm64.tar.gz' || /^lp\/a2aroom-next-(darwin|linux)-(arm64|amd64)$/.test(file)
  const download = binary || file === 'a2aroom-agent.mjs' || file === 'lp/install.sh' || file === 'lp/SHA256SUMS'
  const chunks = await Promise.all(
    Array.from({ length: Math.ceil(size / (binary ? 480000 : 120000)) }, (_, i) =>
      env.FILES.get(hash + '-' + i, 'arrayBuffer'),
    ),
  )
  if (chunks.some((v) => !v)) return new Response(null, { status: 503 })
  const bytes = await new Blob(chunks).arrayBuffer()
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  if (digest !== hash) return new Response(null, { status: 503 })
  return new Response(
    file === 'index.html'
      ? new TextDecoder()
          .decode(bytes)
          .replace('lang="ja"',('lang="'+language+'"')+languageHint)
          .replace('{{Product}}', 'A2aroom')
          .replace('data-appearance="dark"', 'data-appearance="auto"')
          .replace('/app.js', '/app.js?v=' + assets['app.js'][0])
          .replace('<link rel="stylesheet"', '<style>' + bootStyles + '</style><script>' + watch + '</script><link rel="stylesheet"')
          .replace('/app.css', '/app.css?v=' + assets['app.css'][0])
          .replace(
            '<div id="root"></div>',
            `<div id="root"><main class="stage-loading boot">
              <div class="stage-loading-mark" role="status" aria-label="${copy[0]}">
                <img src="/icons/brand-mark.png" alt="" width="40" height="40">
              </div>
              <span class="boot-caption">${copy[1]}</span>
              <div class="stage-loading-note">
                <p class="timeout">${copy[2]}</p><p role="alert">${copy[3]}</p>
                <a class="primary-button" href="">${copy[4]}</a>
              </div>
            </main></div>`,
          )
      : region && file.startsWith('lp/')
        ? new TextDecoder().decode(bytes).replace('<html ', '<html'+languageHint+' ')
        : bytes,
    {
      headers: {
        'Content-Type': binary ? 'application/octet-stream' : download ? 'text/plain; charset=utf-8' : types[file.split('.').pop()],
        ...(download && { 'Content-Disposition': 'attachment; filename="' + file.split('/').pop() + '"' }),
        'Cache-Control': 'private, no-cache',
        'Content-Security-Policy':
          (file === 'index.html' ? await connectPolicy(env) : '') +
          "default-src 'self'; script-src 'self' " + (file === 'index.html' ? "'sha256-" + watchHash + "'" : "") + " 'wasm-unsafe-eval'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; style-src 'self' 'unsafe-inline'; form-action 'self'",
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        ...(env.PRODUCTION && file.startsWith('lp/') ? {} : {'X-Robots-Tag': 'noindex'}),
      },
    },
  )
}

export async function serve(req, env, sub, exp, operator = false, issued = 0, withdrawalSession = '') {
  const url = new URL(req.url)
  if (req.method==='GET' && /^\/n\/n_[\w-]{43}\/h\/h_[\w-]{43}\/r\/r_[\w-]{43}$/.test(url.pathname)) url.pathname='/'
  if (retiredPath(url.pathname) || url.pathname === '/realm' || url.pathname === endpoint) return missing()
  const file = url.pathname.slice(1) || 'index.html'
  const guest = /^rooms\/(r_[\w-]{43})\/mcp$/.exec(file)
  if (file === 'mcp' || guest) {
    if (req.method !== 'POST') return new Response(null, { status: 405 })
    if (req.headers.has('origin') && req.headers.get('origin') !== url.origin) return denied()
    return env.HOST.getByName(sub).fetch(
      new Request(url.origin + '/mcp', {
        method: 'POST',
        body: req.body,
        headers: { 'X-Principal':sub, authorization: req.headers.get('authorization') || '', 'X-Guest-Room': guest?.[1] || '' },
      }),
    )
  }
  const realm = /^realm\/([a-f0-9-]{36})\/([123])\/req$/.exec(file)
  if (realm) {
    if (
      req.method !== 'POST' ||
      req.headers.get('origin') !== url.origin ||
      !/^Bearer [a-f0-9-]{72}$/.test(req.headers.get('authorization') || '')
    )
      return denied()
    return env.HOST.getByName(realmName(sub, realm[1], realm[2])).fetch(
      new Request(url.origin + '/realm', {
        method: 'POST',
        body: req.body,
        headers: { 'X-Principal':sub, authorization: req.headers.get('authorization') },
      }),
    )
  }
  const ws = file === 'live' && req.headers.get('Upgrade') === 'websocket'
  const callback = file === 'link/callback' && req.method === 'GET'
  if (req.method === 'GET' && !ws && !callback) {
    if (file === 'notifications.js') return new Response(pushScript,{headers:{'Content-Type':'text/javascript','Cache-Control':'no-cache'}})
    return serveFile(file, env, req)
  }
  if (
    !callback &&
    (req.headers.get('origin') !== url.origin ||
      (!ws && (req.method !== 'POST' || req.headers.get('X-Room-UI') !== '1')))
  )
    return denied()
  const next = new Request(req)
  next.headers.set('X-Principal', sub)
  next.headers.set('X-Account-Issued', String(issued))
  next.headers.delete('X-Withdrawal-Session')
  if(withdrawalSession && file.startsWith('withdrawal/')) next.headers.set('X-Withdrawal-Session',withdrawalSession)
  next.headers.set('X-Support-Operator', operator ? '1' : '0')
  next.headers.set('X-Expires', String(exp))
  next.headers.delete('Cf-Access-Jwt-Assertion')
  const diagnostic = /^([a-f0-9-]{36}):([abc])$/.exec(req.headers.get('X-Room-Check') || '')
  if (
    diagnostic &&
    !/^(login|home|vault-(open|save|read|unlock)|create|(link|link-log|package|request|approve|post|read)\/r_[\w-]{43})$/.test(
      file,
    )
  )
    return denied()
  const slot =
    (ws ? url.searchParams.get('client') : req.headers.get('X-Room-Client')) === 'second'
      ? '__Host-second'
      : '__Host-device'
  next.headers.set('X-Device-Cookie', slot)
  const cookieName = diagnostic ? '__Host-check-' + diagnostic[2] : slot
  const cookie = (req.headers.get('cookie') || '')
    .split(/[;,]/)
    .map((x) => x.trim())
    .find((x) => x.startsWith(cookieName + '='))
  next.headers.delete('Cookie')
  next.headers.set('X-Session-Key', cookie?.slice(cookieName.length + 1) || '')
  if (!diagnostic) return env.HOST.getByName(sub).fetch(next)
  const response = await env.HOST.getByName('check:' + sub + ':' + diagnostic[1]).fetch(next)
  if (!response.headers.has('set-cookie')) return response
  const headers = new Headers(response.headers)
  headers.set(
    'set-cookie',
    headers
      .get('set-cookie')
      .replace(slot + '=', cookieName + '=')
      .replace('2592000', '600'),
  )
  return new Response(response.body, { status: response.status, headers })
}
