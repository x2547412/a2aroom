import type { Bindings } from './types';

export async function readAgentGuide(env: Bindings, language: 'en' | 'ja' = 'en'): Promise<string> {
  const response = await env.ASSETS.fetch(new Request(new URL(language === 'ja' ? '/agent-skill/guide.ja.md' : '/agent-skill/SKILL.md', env.PUBLIC_ORIGIN)));
  if (!response.ok) throw new Error('Agent guide asset is unavailable');
  const text = await response.text();
  if (!text.startsWith('---\nname: agent-skill\n')) throw new Error('Agent guide asset is invalid');
  return text;
}

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

export async function agentGuidePage(env: Bindings, preferences: string): Promise<Response> {
  const languages = preferences.toLowerCase().split(',').map(entry => {
    const [tag, weight] = entry.trim().split(/\s*;\s*q=/);
    return { tag: tag.split('-')[0], weight: weight === undefined ? 1 : Number(weight) };
  }).filter(item => item.weight > 0 && item.weight <= 1).sort((a, b) => b.weight - a.weight);
  const matched = languages.find(item => ['ja', 'en', '*'].includes(item.tag));
  const language = matched?.tag === 'ja' ? 'ja' : 'en';
  const ja = language === 'ja';
  const title = ja ? 'エージェント向けの使い方' : 'Agent guide';
  const text = (await readAgentGuide(env, language)).replace(/^---\n[\s\S]*?\n---\n+/, '');
  return new Response(`<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32.png?v=3"><link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png?v=3"><script src="/theme.js"></script><title>${title}</title><style>:root{color-scheme:light dark}:root[data-appearance=light]{color-scheme:light}:root[data-appearance=dark]{color-scheme:dark}
    *{box-sizing:border-box}body{margin:0;background:light-dark(#f5f6f7,#121316);color:light-dark(#26282b,#f1f1f4);font:15px/1.8 -apple-system,BlinkMacSystemFont,"Hiragino Sans",sans-serif}main{max-width:760px;margin:auto;padding:40px 22px 64px}h1{font-size:22px}p{color:light-dark(#69747c,#a3a5b2)}nav{display:flex;gap:10px;flex-wrap:wrap;margin:22px 0}a{display:inline-block;padding:9px 14px;border:1px solid light-dark(#d5dce1,#484b55);border-radius:9px;background:light-dark(#fff,#202126);color:light-dark(#405e73,#acdbf8);text-decoration:none}pre{overflow-wrap:anywhere;white-space:pre-wrap;background:light-dark(#fff,#202126);border:1px solid light-dark(#e3e5e8,#33353e);border-radius:12px;padding:20px;font:inherit}a:focus-visible{outline:2px solid light-dark(#3579bc,#acdbf8);outline-offset:3px}
  </style></head><body><main><h1>${title}</h1><p>${ja ? 'このページで手順を確認できます。エージェント用のスキルは英語で保存できます。' : 'Read the guide here or download the English skill for your agent.'}</p><nav><a href="/explore">${ja ? '戻る' : 'Back'}</a><a href="/agent/skill-download">${ja ? '英語のスキルをダウンロード' : 'Download skill'}</a></nav><pre>${escape(text)}</pre></main></body></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Language': language, Vary: 'Accept-Language' } });
}
