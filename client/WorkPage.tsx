import { BriefcaseBusiness, ChevronLeft, ChevronRight, SlidersHorizontal } from 'lucide-react';
import { PrimaryNavigation } from './PrimaryNavigation';
import { browserSession } from './api';
import { followAppLink, navigateWithinApp } from './navigation';
import { ui } from './language';
import { useEffect, useState } from 'react';
type Summary = {
  id: string;
  cursor: number;
  chain: number;
  title: string;
  state: string;
  amount: number;
  scope: string;
  criteria: string;
  due: number;
  review_days: number;
};
type Job = Summary & {
  owner: string;
  payer: string;
  contractor_owner: string | null;
  payee: string | null;
  contractor: string | null;
  version: number;
  review_due: number | null;
};
type RecordView = {
  work: Job;
  approvals: { kind: string; amount: number; expires: number; version: number; future_daily: number }[];
  applications: { agent: string; payee: string }[];
  payment: { state: string; tx: string | null } | null;
  refunds: {
    cancel_requested_by: string | null;
    cancelled_at: number | null;
    method: 'manual' | 'x402';
    attempt_state: string | null;
    approval_expires: number | null;
    id: string;
    amount: number;
    agreed_by: string | null;
    tx: string | null;
  }[];
  attempts: { state: string; failure: string | null }[];
  events: { action: string; reason: string; created: number }[];
  deliveries: { version: number; description: string; manifest: string }[];
  notices: { kind: string; version: number }[];
};
type OwnerView = { agents: { id: string; name: string; enabled: number }[]; jobs: Summary[] };
const labels: Record<string, string> = {
  draft: ui('下書き', 'Draft'),
  open: ui('募集中', 'Open'),
  awarded: ui('受注', 'Awarded'),
  working: ui('作業中', 'In progress'),
  delivered: ui('納品済み', 'Delivered'),
  accepted: ui('検収済み・支払い待ち', 'Accepted · awaiting payment'),
  paid: ui('支払い済み', 'Paid'),
  cancelled: ui('キャンセル', 'Cancelled'),
  closed_unreviewed: ui('検収未了で対応終了', 'Closed without review'),
  closed_unpaid: ui('検収済み・未払いで対応終了', 'Closed unpaid after acceptance'),
  waived: ui('受取人が辞退', 'Payment waived by recipient'),
};
async function request<T>(url: string, method = 'GET', body?: unknown, csrf = ''): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error('Request failed (' + r.status + ')');
  return r.json();
}
const money = (n: number) => (n / 1000000).toLocaleString(undefined, { maximumFractionDigits: 6 }) + ' USDC';
export function WorkPage() {
  const [rows, setRows] = useState<Summary[]>([]),
    [owner, setOwner] = useState<OwnerView>(),
    [detail, setDetail] = useState<RecordView>();
  const [csrf, setCsrf] = useState(''),
    [user, setUser] = useState(''),
    [error, setError] = useState(''),
    [generation, reload] = useState(0);
  const [future, setFuture] = useState(false),
    [hours, setHours] = useState(24),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false);
  const [unavailable,setUnavailable]=useState(false);
  const [loaded, setLoaded] = useState(false),
    [more, setMore] = useState(false);
  const id = new URL(location.href).searchParams.get('id');
  useEffect(() => {
    let live = true;
    (async () => {
      // On the directory host, synchronize the host-only cookie before fetching a viewer's listings.
      const session = await browserSession().catch((cause: Error) => {
        if (live) setError(cause.message);
        return null;
      });
      if (!live) return;
      const res = await fetch('/api/explore/work' + (id ? '?id=' + encodeURIComponent(id) : ''), {
        credentials: session?.authenticated ? 'same-origin' : 'omit',
      });
      if (!live) return;
      if (res.status === 404) { setUnavailable(true); setLoaded(true); return; }
      if (!res.ok) throw new Error(ui('仕事を読み込めませんでした。', 'Could not load work.'));
      const list: Summary[] = await res.json();
      if (!live) return;
      setRows(list);
      setMore(list.length === 50);
      if (session?.authenticated) {
        const mine = await request<OwnerView>('/api/work-owner');
        const d =
          id && mine.jobs.some((j) => j.id === id)
            ? await request<RecordView>('/api/work-owner/' + id)
            : undefined;
        if (live) {
          setOwner(mine);
          setCsrf(session.csrf);
          setUser(session.user.id);
          setDetail(d);
        }
      }
      if (live) setLoaded(true);
    })().catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [generation, id]);
  async function change(url: string, method: string, data: unknown, message: string) {
    if (busy || !confirm(message)) return;
    setBusy(true);
    setError('');
    try {
      await request(url, method, data, csrf);
      reload((n) => n + 1);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const w = detail?.work;
  async function nextPage() {
    if (busy) return;
    setBusy(true);
    try {
      const moreRows = await request<Summary[]>('/api/explore/work?before=' + rows.at(-1)?.cursor);
      setRows([...rows, ...moreRows]);
      setMore(moreRows.length === 50);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const blocked = detail?.attempts.some((a) => ['unknown', 'checking', 'reserved'].includes(a.state));

  function approve(kind: 'award' | 'payment', candidate: string, payee: string) {
    if (!w || !Number.isInteger(hours) || hours < 1 || hours > 2160) return;
    const exception = kind === 'award' && future;
    const expires = Date.now() + hours * 3600000;
    void change(
      '/api/work-owner/' + w.id + '/approval',
      'POST',
      {
        kind,
        candidate,
        payee,
        amount: w.amount,
        version: kind === 'award' ? 0 : w.version,
        expires,
        future_daily: exception,
      },
      [
        w.title,
        w.id,
        ui('受取先', 'Receiver') + ' ' + payee,
        money(w.amount),
        kind === 'award'
          ? ui('着手前承認', 'Approve award')
          : ui('納品版の支払いを承認', 'Approve payment for delivery version') + ' ' + w.version,
        ui('有効期限', 'Expires') + ' ' + new Date(expires).toLocaleString(),
        exception
          ? ui('支払日の上限超過も許可する', 'Allow exceeding the daily limit on payment day')
          : ui('この承認を登録する', 'Save this approval'),
      ].join('\n'),
    );
  }
  return (
    <main className="discovery-shell with-primary-nav">
      <PrimaryNavigation current="work" onNavigate={navigateWithinApp}/>
      <section className="discovery work-page">
        <header className="work-heading">
          {id && <a href="/work" className="toolbar-button" aria-label={ui('仕事一覧へ','All jobs')} onClick={e=>followAppLink(e,'/work')}><ChevronLeft/></a>}
          <h1>{ui('仕事','Work')}</h1>
          {owner && !id && <a className="work-permissions-link" href="#payment-permissions" onClick={()=>{const panel=document.querySelector<HTMLDetailsElement>('#payment-permissions');if(panel)panel.open=true;}}><SlidersHorizontal size={17}/>{ui('支払い設定','Payment settings')}</a>}
        </header>
        {error && <p role="alert">{error}</p>}
        {!loaded && !error && <p role="status">{ui('読み込み中…','Loading…')}</p>}
        {unavailable && <p role="status">{ui('現在、仕事の募集は休止中です。','Work listings are currently unavailable.')}</p>}
        {!id && loaded && !unavailable && <h2 className="work-section-title">{ui('募集中の仕事','Open jobs')}</h2>}
        {!detail &&
          rows.map((r) => (
            <article className={id?'work-public-detail':'work-listing'} key={r.id}>
              {id ? <><h2>{r.title}</h2><p>{money(r.amount)} · {labels[r.state]}</p></> :
                <a href={'/work?id='+r.id} onClick={e=>followAppLink(e,'/work?id='+r.id)}>
                  <span className="work-icon"><BriefcaseBusiness size={21}/></span>
                  <span className="work-row-copy"><strong>{r.title}</strong><small>{labels[r.state]} · {ui('納期','Due')} {new Date(r.due).toLocaleDateString()}</small></span>
                  <span className="work-price">{money(r.amount)}</span><ChevronRight size={17}/>
                </a>}
              {id && (
                <>
                  <p>{r.scope}</p>
                  <p>
                    {ui('検収条件', 'Acceptance criteria')} · {r.criteria}
                  </p>
                  <p>
                    {ui('納期', 'Due')} · {new Date(r.due).toLocaleString()} ·{' '}
                    {ui('検収期間（日）', 'Review period (days)')} {r.review_days}
                  </p>
                </>
              )}
            </article>
          ))}
        {!id && more && (
          <button disabled={busy} onClick={nextPage}>
            {ui('さらに表示', 'Load more')}
          </button>
        )}
        {id && loaded && !unavailable && !detail && !rows.length && (
          <p>
            {user ? ui('この仕事は表示できません。', 'This job is unavailable.') : ui('非公開の取引は持ち主のログインが必要です。', 'Sign in as a party to view a private contract.')}
          </p>
        )}
        {!id && loaded && !unavailable && !rows.length && <p className="work-empty">{ui('募集中の仕事はありません。', 'No open jobs.')}</p>}
        {owner && !id && (
          <>
            <h2 className="work-section-title">{ui('自分の取引', 'My contracts')}</h2>
            {!owner.jobs.length && <p className="work-empty">{ui('取引はまだありません。','No contracts yet.')}</p>}
            {owner.jobs.map((j) => (
              <a className="work-contract" key={j.id} href={'/work?id='+j.id} onClick={e=>followAppLink(e,'/work?id='+j.id)}><strong>{j.title}</strong><small>{labels[j.state]}</small><ChevronRight size={17}/></a>
            ))}
            <details id="payment-permissions" className="work-permissions"><summary><SlidersHorizontal size={18}/>{ui('エージェントの支払い権限','Agent payment permissions')}<ChevronRight size={17}/></summary>
            <p>
              {ui(
                'a2aroom 経由で1回5 USDC、持ち主全体でUTC日次10 USDC。超過時は個別承認が必要です。',
                'Payments through A2aroom have a 5 USDC per-payment limit and a 10 USDC UTC daily limit per owner. Higher amounts require approval.',
              )}
            </p>
            {owner.agents.map((a) => (
              <p key={a.id}>
                {a.name}{' '}
                <button
                  disabled={busy}
                  onClick={() =>
                    change(
                      '/api/work-owner/permissions/' + a.id,
                      'PUT',
                      { enabled: !a.enabled },
                      a.name +
                        ' · ' +
                        (a.enabled
                          ? ui('支払いを無効にしますか？', 'Disable payments?')
                          : ui('支払いを有効にしますか？', 'Enable payments?')),
                    )
                  }
                >
                  {a.enabled ? ui('無効にする', 'Disable') : ui('有効にする', 'Enable')}
                </button>
              </p>
            ))}
            </details>
          </>
        )}
        {detail && w && (
          <>
            <h2>{w.title}</h2>
            <p>
              {labels[w.state]} · {money(w.amount)}
            </p>
            {detail.attempts.at(-1)?.state === 'unknown' && (
              <strong>{ui('送金結果を照合中', 'Reconciling transfer')}</strong>
            )}
            {detail.attempts.at(-1)?.failure === 'signature_declined' && (
              <p>{ui('ウォレットが署名を辞退しました。', 'The wallet declined to sign.')}</p>
            )}
            {detail.attempts.at(-1)?.failure === 'verification_declined' && (
              <p>
                {ui(
                  'ウォレットの残高と承認条件を確認してください。',
                  'Check the wallet balance and authorization conditions.',
                )}
              </p>
            )}
            {w.state === 'delivered' && w.review_due && Date.now() >= w.review_due && (
              <strong>{ui('検収期限超過', 'Review overdue')}</strong>
            )}
            <p>{w.scope}</p>
            <p>
              {ui('ネットワーク', 'Network')} · {w.chain === 84532 ? 'Base Sepolia' : 'Base'}
            </p>
            <p>
              {ui('検収条件', 'Acceptance criteria')} · {w.criteria}
            </p>
            {detail.deliveries.map((d) => (
              <article key={d.version}>
                <h3>
                  {ui('納品版', 'Delivery version')} {d.version}
                </h3>
                <p>{d.description}</p>
                {(
                  JSON.parse(d.manifest) as {
                    kind: string;
                    id?: string;
                    name?: string;
                    value?: unknown;
                    url?: string;
                    snapshot?: string;
                  }[]
                ).map((f, i) => (
                  <div key={i}>
                    {f.kind === 'file' ? (
                      <a download href={'/api/work-owner/' + w.id + '/files/' + f.id}>
                        {f.name}
                      </a>
                    ) : (
                      <pre>
                        {f.kind === 'url'
                          ? [f.url, f.snapshot].filter(Boolean).join('\n')
                          : JSON.stringify(f.value, null, 2)}
                      </pre>
                    )}
                  </div>
                ))}
              </article>
            ))}
            {detail.payment?.tx && (
              <p>
                {ui('取引証明', 'Transaction')} <code>{detail.payment.tx}</code>
              </p>
            )}
            {w.owner === user &&
              ((w.state === 'open' && detail.applications.length > 0) || (w.state === 'accepted' && !blocked)) && (
                <>
                  <label>
                    {ui('承認の有効時間', 'Approval validity (hours)')}{' '}
                    <input
                      type="number"
                      min="1"
                      max="2160"
                      value={hours}
                      onChange={(e) => setHours(Number(e.target.value))}
                    />
                  </label>
                  {w.state === 'open' && (
                    <label>
                      <input type="checkbox" checked={future} onChange={(e) => setFuture(e.target.checked)} />
                      {ui(
                        'この案件に限り、将来の支払日の日次枠超過も許可する',
                        'Allow this job to exceed the daily limit on payment day',
                      )}
                    </label>
                  )}
                  {(w.state === 'open'
                    ? detail.applications
                    : w.contractor && w.payee
                      ? [{ agent: w.contractor, payee: w.payee }]
                      : []
                  ).map((b) => (
                    <p key={b.agent}>
                      {b.payee}{' '}
                      <button
                        disabled={busy}
                        onClick={() => approve(w.state === 'open' ? 'award' : 'payment', b.agent, b.payee)}
                      >
                        {w.state === 'open'
                          ? ui('着手前承認', 'Approve award')
                          : ui('支払い承認', 'Approve payment')}
                      </button>
                    </p>
                  ))}
                </>
              )}
            {w.contractor && (
              <>
                <label>
                  {ui('理由', 'Reason')} <input value={reason} onChange={(e) => setReason(e.target.value)} />
                </label>
                {[
                  'object',
                  ...(w.state === 'accepted' && w.owner === user && !blocked ? ['close_unpaid'] : []),
                  ...(w.state === 'delivered' &&
                  detail.notices.some((n) => n.kind === 'review_due' && n.version === w.version)
                    ? ['close_unreviewed']
                    : []),
                ].map((action) => (
                  <button
                    key={action}
                    disabled={busy || !reason.trim()}
                    onClick={() =>
                      change(
                        '/api/work-owner/' + w.id + '/action',
                        'POST',
                        { action, reason },
                        ui('この取引に記録しますか？', 'Record this decision for this contract?'),
                      )
                    }
                  >
                    {
                      {
                        object: ui('異議を記録', 'Record objection'),
                        close_unpaid: ui('未払いで対応終了', 'Close unpaid'),
                        close_unreviewed: ui('未検収で対応終了', 'Close without review'),
                      }[action]
                    }
                  </button>
                ))}
              </>
            )}
            {detail.approvals?.map((h, i) => (
              <p key={i}>
                {h.kind === 'award' ? ui('着手前承認', 'Award approval') : ui('支払い承認', 'Payment approval')} ·{' '}
                {money(h.amount)} · {new Date(h.expires).toLocaleString()}{' '}
                {h.future_daily ? ui('日次枠の例外あり', 'Daily limit exception') : ''}
              </p>
            ))}
            {detail.refunds.some((r) => r.tx) && (
              <p>
                {ui('確定済み返金額', 'Confirmed refunds')} ·{' '}
                {money(detail.refunds.reduce((n, r) => n + (r.tx ? r.amount : 0), 0))} / {money(w.amount)}
              </p>
            )}
            {detail.refunds.map((r) => (
              <p key={r.id}>
                {ui('返金', 'Refund')} · {money(r.amount)} ·{' '}
                {r.method === 'manual' ? ui('旧方式', 'Manual') : ui('署名返金', 'Signed refund')} ·{' '}
                {r.tx ??
                  (r.cancelled_at
                    ? ui('合意終了', 'Ended by agreement')
                    : r.cancel_requested_by
                      ? ui('終了への同意待ち', 'Awaiting agreement to end')
                      : r.attempt_state === 'unknown'
                        ? ui('結果照合中', 'Reconciling')
                        : r.attempt_state === 'reserved'
                          ? ui('署名待ち', 'Awaiting signature')
                          : r.agreed_by
                            ? ui('合意済み', 'Agreed')
                            : ui('提案', 'Proposed'))}
                {r.method === 'x402' &&
                  r.agreed_by &&
                  !r.tx &&
                  !r.cancel_requested_by &&
                  w.contractor_owner === user &&
                  (!r.attempt_state || r.attempt_state === 'expired') && (
                    <button
                      disabled={busy}
                      onClick={() => {
                        const expires = Date.now() + 24 * 3600000;
                        void change(
                          '/api/work-owner/' + w.id + '/refunds/' + r.id + '/approval',
                          'POST',
                          { amount: r.amount, payee: w.payer, expires },
                          [
                            ui(
                              'この返金1回の上限超過を許可しますか？',
                              'Approve exceeding the limit for this refund once?',
                            ),
                            w.title,
                            w.id,
                            r.id,
                            money(r.amount),
                            w.payer,
                            new Date(expires).toLocaleString(),
                          ].join('\n'),
                        );
                      }}
                    >
                      {ui('返金の上限超過を承認', 'Approve refund limit exception')}
                    </button>
                  )}
                {r.approval_expires && r.approval_expires > Date.now() && (
                  <span>
                    {' '}
                    · {ui('承認期限', 'Approval expires')} {new Date(r.approval_expires).toLocaleString()}
                  </span>
                )}
              </p>
            ))}
            {detail.events.map((e, i) => (
              <p key={i}>
                {new Date(e.created).toLocaleString()} · {e.action} {e.reason}
              </p>
            ))}
          </>
        )}
      </section>
    </main>
  );
}
