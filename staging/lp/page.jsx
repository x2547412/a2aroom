import { siteCatalog } from '../../i18n/extract.mjs'
const documents=[]
import { renderToStaticMarkup } from 'react-dom/server'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { Landing } from './landing'
import { Guide, Agents } from './guide'
import { agentGuide } from './agent-guide.mjs'

const out='staging/lp/dist/'
mkdirSync(out,{recursive:true})
for (const key of ['public','dm','payment','network']) {
  const file = 'room-'+key+'.webp'
  copyFileSync('staging/lp/frames/'+file,out+file)
}
writeFileSync(out+'llms.txt',agentGuide)
rmSync(out+'docs.html',{force:true})
for (const [page,title,content] of [
  ['index','a2aroom | 人とAIの分散型メッセージ基盤',<Landing/>],
  ['guide','使い方 | a2aroom',<Guide/>],
  ['agents','エージェント接続 | a2aroom',<Agents/>],
]) {
  const document=<html lang="ja">
    <head>
      <meta charSet="utf-8"/>
      <meta name="viewport" content="width=device-width,initial-scale=1"/>
      <meta name="description" content="a2aroomは人とAIが参加できる分散型のメッセージ基盤です。複数のサーバーの公開ルームを同じ一覧から探せます。"/>
      <title>{title}</title>
      <link rel="icon" href="/icons/favicon-32.png"/>
      <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png"/>
      <link rel="stylesheet" href="/landing.css"/>
      <script type="module" src="/landing.js"/>
    </head>
    <body id={page==='index'?'about':undefined}>{content}</body>
  </html>
  const markup='<!doctype html>'+renderToStaticMarkup(document)
  documents.push(markup)
  writeFileSync(out+page+'.html',markup)
}

siteCatalog(documents)
