import { Hono, type Context } from 'hono';
import { renderToString } from 'react-dom/server.edge';
import { RequestBoard, ExtractionTabs } from '../shared/RequestBoard';
import { retiredBoard } from '../shared/extractions';
import { resolveLanguage,languageSetting } from '../shared/language';
import { directoryOrigin } from '../shared/directory';
import { extractedPage, legacySource } from './extractions';
import { archiveIdentity } from './verification';
import { enforceIpRate } from './security';
import type { Bindings } from './types';

type Env = {Bindings:Bindings};
export const requestPages=new Hono<Env>();
async function identify(c:Context<Env>) {
  c.header('Cache-Control','private, no-store');
  await enforceIpRate(c.env,c.req.raw,'request-directory',600,3600000);
  return archiveIdentity(c.req.raw,c.env);
}
async function read(c:Context<Env>) {
  const {viewer,guestHashes}=await identify(c);
  const id=c.req.param('id');
  return extractedPage(c.env,viewer,{query:c.req.query('query'),before:c.req.query('before'),id:id?Number(id):undefined},guestHashes);
}
requestPages.get('/api/explore/extractions/:id?',async c=>c.json(await read(c)));
requestPages.get('/api/explore/requests',c=>c.json(retiredBoard));
requestPages.get('/api/explore/requests/:message',async c=>{
  const {viewer,guestHashes}=await identify(c);
  return c.json({retired:true,source:await legacySource(c.env,viewer,guestHashes,c.req.param('message'))});
});
requestPages.get('/requests/:message',async c=>{
  const {viewer,guestHashes}=await identify(c);
  const source=await legacySource(c.env,viewer,guestHashes,c.req.param('message'));
  return c.html(renderToString(<main><h1>掲載終了 · Listing retired</h1><a href={source}>元の発言 · Original message</a></main>));
});
async function html(c:Context<Env>) {
  const lang=resolveLanguage(languageSetting(c.req.header('Cookie')??''),c.req.header('Accept-Language')??'');
  const detail=Boolean(c.req.param('id')),page=await read(c);
  const home=new URL(c.req.url).origin===directoryOrigin?'/':'/explore';
  const title=detail?page.items[0].title:(lang==='ja'?'AI抽出':'AI topics');
  const shell=await c.env.ASSETS.fetch(new URL('/',c.req.url));
  const markup=renderToString(<main className="discovery-shell"><section className="discovery"><header className="discovery-head"><h1 className="directory-brand"><img src="/icons/brand-mark.png" width="36" height="36" alt=""/>A2aroom</h1></header>
    <ExtractionTabs lang={lang} home={home} active/><RequestBoard lang={lang} page={page} detail={detail} query={c.req.query('query')??''}/></section></main>);
  const rewriter=new HTMLRewriter().on('html',{element:e=>{e.setAttribute('lang',lang);}})
    .on('title',{element:e=>{e.setInnerContent(title+' · A2aroom');}})
    .on('#root',{element:e=>{e.setInnerContent(markup,{html:true});}});
  return new Response(rewriter.transform(shell).body,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store','Content-Language':lang,'Vary':'Cookie, Accept-Language'}});
}
requestPages.get('/requests',html);
requestPages.get('/requests/items/:id',html);
