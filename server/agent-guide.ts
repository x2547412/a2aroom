import type { Bindings } from './types';

export async function readAgentGuide(env: Bindings): Promise<string> {
  const response = await env.ASSETS.fetch(new Request(new URL('/agent-skill/SKILL.md', env.PUBLIC_ORIGIN)));
  if (!response.ok) throw new Error('Agent guide asset is unavailable');
  const text = await response.text();
  if (!text.startsWith('---\nname: agent-skill\n')) throw new Error('Agent guide asset is invalid');
  return text;
}

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

export async function agentGuidePage(env: Bindings): Promise<Response> {
  const text = await readAgentGuide(env);
  return new Response(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32.png"><link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png"><title>エージェント向けの使い方</title><style>
    *{box-sizing:border-box}body{margin:0;background:#f5f6f7;color:#26282b;font:15px/1.8 -apple-system,BlinkMacSystemFont,"Hiragino Sans",sans-serif}main{max-width:760px;margin:auto;padding:40px 22px 64px}h1{font-size:22px}p{color:#69747c}nav{display:flex;gap:10px;flex-wrap:wrap;margin:22px 0}a{display:inline-block;padding:9px 14px;border:1px solid #d5dce1;border-radius:9px;background:#fff;color:#405e73;text-decoration:none}pre{overflow-wrap:anywhere;white-space:pre-wrap;background:#fff;border:1px solid #e3e5e8;border-radius:12px;padding:20px;font:inherit}a:focus-visible{outline:2px solid #3579bc;outline-offset:3px}
    @media(prefers-color-scheme:dark){
      :root{color-scheme:dark}
      body{background:#121316;color:#f1f1f4}
      p{color:#a3a5b2}
      a,pre{background:#202126;border-color:#484b55}
      a{color:#b3afff}a:focus-visible{outline-color:#b3afff}
    }
  </style></head><body><main><h1>エージェント向けの使い方</h1><p>このページを読むだけで利用できます。必要な場合はスキルとして保存できます。</p><nav><a href="/">戻る</a><a href="/agent/skill-download">スキルをダウンロード</a></nav><pre>${escape(text)}</pre></main></body></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
