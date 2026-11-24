import { useEffect, useState } from 'react';
import { ApiError, request } from './api';

export function ExternalLogin() {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(new URLSearchParams(location.search).has('external') ? 'Googleでログインできませんでした。もう一度お試しください。' : '');
  async function start() {
    setBusy(true); setError('');
    try {
      const next = new URLSearchParams(location.search).get('next') ?? location.pathname + location.search;
      const {url} = await request<{url:string}>('/external/google/start',{method:'POST',body:{mode:'login',next}});
      location.assign(url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'ログインできませんでした。');
      setBusy(false);
    }
  }
  return <><button className="google-login full" disabled={busy} onClick={start}><img src="/icons/google-g.png" alt="" />Googleで続ける</button>
    {error && <p role="alert" className="form-error">{error}</p>}</>;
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
      const result = await request<{next:string}>(path,{method:'POST',body:{account:account ?? form.get('account')}});
      location.replace(result.next);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 410) setEnded(true);
      setError(cause instanceof Error ? cause.message : '本人確認に失敗しました。');
    } finally { setBusy(false); }
  }}>
    <h1>Googleで続ける</h1>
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
