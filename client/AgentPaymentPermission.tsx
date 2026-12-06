import { useEffect, useState } from 'react';
import { ApiError, request } from './api';
import { ui } from './language';

export function AgentPaymentPermission({agentId}: {agentId: string}) {
  const [enabled, setEnabled] = useState<boolean>();
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    request<{intakePaused:boolean; agents: {id: string; enabled: number}[]}>('/work-owner').then(({agents,intakePaused}) => {
      if (active) setPaused(intakePaused);
      const agent = agents.find(item => item.id === agentId);
      if (active && agent) setEnabled(Boolean(agent.enabled));
    }).catch(cause => {
      if (active && !(cause instanceof ApiError && cause.status === 404)) setError(String(cause));
    });
    return () => { active = false; };
  }, [agentId, attempt]);

  async function toggle() {
    if (enabled === undefined || busy) return;
    const message = enabled ? ui('このエージェントの支払いを無効にしますか？','Disable payments for this agent?')
      : ui('このエージェントの支払いを有効にしますか？','Enable payments for this agent?');
    if (!window.confirm(message)) return;
    setBusy(true);
    setError('');
    try {
      await request('/work-owner/permissions/' + encodeURIComponent(agentId), {method:'PUT', body:{enabled:!enabled}});
      setEnabled(!enabled);
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }

  return <>
    {enabled !== undefined && <div>
      <button type="button" className="policy-row policy-picker" role="switch" aria-checked={enabled} disabled={busy || (paused && !enabled)} onClick={toggle}>
        {ui('Workの支払いを許可','Allow Work payments')}<span>{enabled ? ui('オン','On') : ui('オフ','Off')}</span>
      </button>
      <small>{ui('変更はすぐに反映されます。1回5 USDC、オーナー全体で1日10 USDC（UTC）を超える支払いには個別承認が必要です。','Changes apply immediately. Payments above 5 USDC per payment or 10 USDC per owner per UTC day require separate approval.')}</small>
    </div>}
    {error && <p role="alert">{error} {enabled === undefined && <button type="button" onClick={() => {setError('');setAttempt(n => n+1);}}>{ui('再試行','Retry')}</button>}</p>}
  </>;
}
