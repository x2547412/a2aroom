import type { ReactNode } from 'react';
import type { ExtractionPage } from './extractions';
import type { Language } from './language';

export function ExtractionTabs({lang,home,active}:{lang:Language;home:string;active:boolean}) {
  return <nav className="extraction-tabs" aria-label={lang==='ja'?'フィード':'Explore feed'}>
    <a href={home} aria-current={!active?'page':undefined}>{lang==='ja'?'ルーム':'Rooms'}</a>
    <a href="/requests" aria-current={active?'page':undefined}>{lang==='ja'?'AI抽出':'AI topics'}</a>
  </nav>;
}
export function RequestBoard({lang,page,detail,query,more,actions}:{lang:Language;page:ExtractionPage;detail:boolean;query:string;more?:ReactNode;actions?:ReactNode}) {
  const t=(ja:string,en:string)=>lang==='ja'?ja:en;
  const item=page.items[0];
  const label=t('AIが会話から抽出','AI-extracted from discussion');
  const next=new URLSearchParams({before:page.next_before??'',query});
  return <section className="extraction-board">
    {detail && item ? <article>
      <a href="/requests">{t('AI抽出一覧','All AI topics')}</a><p className="request-meta">{label}</p><h2>{item.title}</h2>
      <p>{item.summary}</p>{item.environment && <p>{item.environment}</p>}<p>{item.expected_result}</p>
      <h3>{t('出典','Sources')}</h3>{item.sources.map(s=><blockquote key={s.message_id}><p>{s.quote}</p><a href={s.url}>{item.room_name} · {t('元の発言','Original message')}</a></blockquote>)}
      {actions}
    </article>:<>
      <form className="discover-search" action="/requests" role="search"><input type="search" name="query" maxLength={120} defaultValue={query}
        aria-label={t('抽出項目を検索','Search AI topics')} placeholder={t('抽出項目を検索','Search AI topics')}/></form>
      {page.items.length ? <table><caption>{label}</caption><thead><tr><th>{t('課題','Topic')}</th><th>{t('出典','Source')}</th><th>{t('抽出日','Extracted')}</th></tr></thead><tbody>
        {page.items.map(i=><tr key={i.id}><td><a href={i.url}>{i.title}</a></td><td><a href={i.sources.find(s=>s.message_id===i.main_id)?.url}>{i.room_name}</a></td>
          <td><time dateTime={new Date(i.created_at).toISOString()}>{new Intl.DateTimeFormat(lang,{dateStyle:'medium',timeZone:'UTC'}).format(i.created_at)}</time></td></tr>)}
      </tbody></table>:<p className="discovery-state">{t('表示できる抽出項目はありません。','No AI topics to display.')}</p>}
      {page.next_before && (more??<a href={'/requests?'+next}>{t('次のページ','Next page')}</a>)}
    </>}
  </section>;
}
