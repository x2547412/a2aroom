import { useEffect, useState } from 'react';
import { ApiError, request } from './api';

type Provider = { id: 'google' | 'chatgpt'; enabled: boolean; linked: boolean };
const names = { google: 'Google', chatgpt: 'ChatGPT' };
export function ExternalLogin({ settings = false }: { settings?: boolean }) {
  const [providers,setProviders] = useState<Provider[]>([]);
  const [selected,setSelected] = useState<Provider | null>(null);
  const [password,setPassword] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(new URLSearchParams(location.search).get('external') === 'failed'
    ? '外部認証を完了できませんでした。もう一度お試しください。' : '');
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
  const visible = providers.filter(p => !settings || p.id !== 'google' || p.linked);
  if (!visible.length && !error) return null;
  return <section aria-label="外部ログイン" className="external-login">
    {settings && <h3>ログイン方法</h3>}
    {visible.map(p => settings && p.linked ? <div className="linked-provider" key={p.id}>
      <span>{names[p.id]}</span><button className="outline-button compact" aria-label={names[p.id]+'との連携を解除'} disabled={busy}
        onClick={() => {setSelected(p);setPassword('');setError('');}}>解除</button>
    </div> : <button key={p.id} className="outline-button full" type="button" disabled={busy || (!p.enabled && !p.linked)}
      onClick={() => settings ? (setSelected(p),setPassword('')) : void perform(p)}>
      {names[p.id]}{settings ? p.linked ? 'との連携を解除' : 'と連携' : p.id === 'google' ? 'で続ける' : 'でログイン'}
    </button>)}
    {selected && <form onSubmit={event => {event.preventDefault();void perform(selected);}}>
      <label>現在のa2aroomのパスワード<input type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)}/></label>
      <button className="outline-button" disabled={busy}>{names[selected.id]}{selected.linked ? 'との連携を解除する' : 'との連携に進む'}</button>
    </form>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}

export function GoogleConfirmation({ id }: { id: string }) {
  const path = '/external/google/confirmation/'+encodeURIComponent(id);
  const [account,setAccount] = useState<string | null | undefined>(undefined);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [ended,setEnded] = useState(false);
  useEffect(() => {
    let active = true;
    request<{account:string|null}>(path).then(data => { if (active) setAccount(data.account); })
      .catch(cause => { if (active) { setEnded(true); setError(cause.message); } });
    return () => { active=false; };
  },[path]);
  async function cancel() {
    setBusy(true);
    try {
      if (!ended) await request(path+'/cancel',{method:'POST'});
      location.replace('/?login=1');
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 410) location.replace('/?login=1');
      else setError(cause instanceof Error ? cause.message : '取り消せませんでした。');
    } finally { setBusy(false); }
  }
  return <main className="auth-screen"><div className="auth-form-wrap"><form className="auth-form" onSubmit={async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);setError('');
    try {
      const result = await request<{next:string}>(path,{method:'POST',body:{identity:account ?? form.get('identity'),password:form.get('password')}});
      location.replace(result.next);
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 410 || cause.status === 409)) setEnded(true);
      setError(cause instanceof Error ? cause.message : '本人確認に失敗しました。');
    } finally { setBusy(false); }
  }}>
    <h1>Googleで続ける</h1>
    {!ended && (account === undefined ? <p role="status">確認中…</p> : <>
      <p className="auth-copy">{account ? '「'+account+'」を選択したGoogleアカウントと連携します。' : 'Googleと連携するa2aroomのアカウント情報を入力してください。'}</p>
      {account === null && <label>メールアドレスまたはアカウント名<input name="identity" autoComplete="username" required /></label>}
      <label>a2aroomのパスワード<input name="password" type="password" autoComplete="current-password" required maxLength={256} /></label>
      <button className="primary-button full" disabled={busy}>確認してログイン</button>
    </>)}
    {error && <p role="alert" className="form-error">{error}</p>}
    <button className="outline-button full" disabled={busy} type="button" onClick={() => void cancel()}>{ended ? 'ログインに戻る' : 'キャンセル'}</button>
  </form></div></main>;
}
