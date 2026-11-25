import { useEffect, useState } from 'react';
import { ApiError, request } from './api';

const labels = { google:'Google', tiktok:'TikTok', chatgpt:'ChatGPT' };
type Provider = keyof typeof labels;
type Method = { id: Provider; linked: boolean };

export function ExternalLogin({settings = false}: {settings?: boolean}) {
  const [methods,setMethods] = useState<Method[]>([]);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(new URLSearchParams(location.search).get('external') === 'failed' ? '認証できませんでした。もう一度お試しください。' : '');
  useEffect(() => {
    let active = true;
    request<{providers:Method[]}>('/external/providers').then(({providers}) => {
      if (active) setMethods(providers.filter(method => !settings || method.id !== 'google'));
    }).catch(() => { if (active) setError('ログイン方法を取得できませんでした。'); });
    return () => { active = false; };
  },[settings]);
  async function start(p: Provider) {
    setBusy(true); setError('');
    try {
      const next = new URLSearchParams(location.search).get('next') ?? location.pathname + location.search;
      const {url} = await request<{url:string}>('/external/'+p+'/start',{method:'POST',body:{mode:settings?'link':'login',next}});
      location.assign(url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '認証できませんでした。');
      setBusy(false);
    }
  }
  if (!methods.length && !error) return null;
  return <div className="external-login">
    {settings && <h3>ログイン方法</h3>}
    {methods.map(({id,linked}) => settings && linked ? <p key={id}>{labels[id]}と連携済み</p> :
      <button key={id} type="button" className={id === 'google' ? 'google-login full' : 'outline-button full'} disabled={busy} onClick={() => void start(id)}>
        {id === 'google' && <img src="/icons/google-g.png" alt="" />}{labels[id]}{settings ? 'と連携' : 'で続ける'}
      </button>)}
    {error && <p role="alert" className="form-error">{error}</p>}
  </div>;
}

export function registrationFromSearch(search: string) {
  const params = new URLSearchParams(search);
  for (const provider of ['google','tiktok','chatgpt'] as const) {
    const id = params.get(provider+'_link');
    if (id) return {id,provider};
  }
}

export function RegistrationConfirmation({ id,provider }: { id:string; provider:Provider }) {
  const path = '/external/'+provider+'/confirmation/'+encodeURIComponent(id);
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
      const result = await request<{next:string}>(path,{method:'POST',body:{account:account ?? form.get('account')}});
      location.replace(result.next);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 410) setEnded(true);
      setError(cause instanceof Error ? cause.message : '本人確認に失敗しました。');
    } finally { setBusy(false); }
  }}>
    <h1>{labels[provider]}で続ける</h1>
    {!ended && (account === undefined ? <p role="status">確認中…</p> : <>
      <label>アカウントID<input name="account" autoComplete="username" defaultValue={account ?? ''} readOnly={Boolean(account)} minLength={3} maxLength={32} required />
      <small>英数字とハイフンで設定します。登録後は変更できません。</small></label>
      <small>登録すると<a href="/terms">利用規約</a>に同意したことになります。<a href="/privacy">プライバシーポリシー</a></small>
      <button className="primary-button full" disabled={busy}>登録して始める</button>
    </>)}
    {error && <p role="alert" className="form-error">{error}</p>}
    <button className="outline-button full" disabled={busy} type="button" onClick={() => void cancel()}>{ended ? 'ログインに戻る' : 'キャンセル'}</button>
  </form></div></main>;
}
