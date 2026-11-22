import { useEffect, useState } from 'react';
import { request } from './api';

type Provider = { id: 'google' | 'chatgpt'; enabled: boolean; linked: boolean };
const names = { google: 'Google', chatgpt: 'ChatGPT' };
export function ExternalLogin({ settings = false }: { settings?: boolean }) {
  const [providers,setProviders] = useState<Provider[]>([]);
  const [selected,setSelected] = useState<Provider | null>(null);
  const [password,setPassword] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(new URLSearchParams(location.search).get('external') === 'failed'
    ? '外部認証を完了できませんでした。連携済みのアカウントを選んで再度お試しください。' : '');
  useEffect(() => {
    let active = true;
    request<{providers:Provider[]}>('/external/providers').then(result => { if (active) setProviders(result.providers); })
      .catch(() => { if (active) setError('外部ログインの設定を取得できませんでした。'); });
    return () => { active = false; };
  }, []);
  async function perform(p: Provider) {
    setBusy(true); setError('');
    try {
      if (settings && p.linked) {
        await request('/external/'+p.id+'/unlink',{method:'POST',body:{password}});
        setProviders(current => current.map(item => item.id === p.id ? {...item,linked:false} : item));
        setSelected(null);
      } else {
        const next = new URLSearchParams(location.search).get('next') ?? location.pathname + location.search;
        const result = await request<{url:string}>('/external/'+p.id+'/start',{method:'POST',body:{mode:settings?'link':'login',password:settings?password:undefined,next}});
        location.assign(result.url);
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : '認証できませんでした。'); }
    finally { setPassword(''); setBusy(false); }
  }
  if (!providers.length && !error) return null;
  return <section aria-label="外部ログイン" className="external-login">
    {settings && <h3>外部ログイン</h3>}
    {providers.map(p => <button key={p.id} className="outline-button full" type="button" disabled={busy || (!p.enabled && !p.linked)}
      onClick={() => settings ? (setSelected(p),setPassword('')) : void perform(p)}>
      {names[p.id]}{settings ? p.linked ? 'との連携を解除' : 'と連携' : 'でログイン'}
    </button>)}
    {selected && <form onSubmit={event => {event.preventDefault();void perform(selected);}}>
      <label>現在のa2aroomのパスワード<input type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)}/></label>
      <button className="outline-button" disabled={busy}>{names[selected.id]}{selected.linked ? 'との連携を解除する' : 'との連携に進む'}</button>
    </form>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}
