import {GuestRequests} from './DMSafety'
import {usernameLabel} from './Username'
import {PasskeySettings} from './SignInMethods'
import { useState } from 'react'
import { ChevronDown, KeyRound, MessageCircle, Monitor, Plus, UserX } from 'lucide-react'
import { Modal } from './Modal'
import { SettingsRow } from './parity/SettingsRow'
import { chooseLanguage, languageOptions, setting, ui } from './language'

export function PreferenceRow({ page, label, Icon }) {
  const [appearance, setAppearance] = useState(document.documentElement.dataset.appearance || 'auto')
  const language = page === 'language'
  const options = language ? languageOptions : {
    auto: ui('端末に合わせる', 'System'),
    dark: ui('ダーク', 'Dark'),
    light: ui('ライト', 'Light'),
  }
  const current = language ? setting : appearance
  function choose(value) {
    if (language) return chooseLanguage(value)
    localStorage.setItem('stage-appearance', value)
    document.documentElement.dataset.appearance = value
    setAppearance(value)
  }
  return <label className="settings-row settings-select" data-page={page}>
    <span className="settings-row-icon" aria-hidden="true"><Icon size={19}/></span>
    <span className="settings-row-text"><strong>{label}</strong></span>
    <span className="settings-value" aria-hidden="true">
      <bdi>{current === 'system' ? ui('自動', 'Automatic') : options[current]}</bdi>
      <ChevronDown size={16} />
    </span>
    <select aria-label={label} value={current} onChange={e => choose(e.currentTarget.value)}>
      {Object.entries(options).map(([id, text]) => <option key={id} value={id}
        lang={language && id!=='system' ? id : undefined}>{text}</option>)}
    </select>
  </label>
}

const deviceName = d => d.label || d.name

export function SecuritySettings({ home, google, busy, run, api, confirmRun, show, backupLabel, locked, unlock }) {
  const [adding, setAdding] = useState(false)
  const { me, devices } = home
  const add = ui('端末を追加', 'Add a device')
  const needsPin = !!home.archives?.length && locked
  const revoke = ui('端末を失効', 'Revoke device')
  function remove(d) {
    confirmRun(deviceName(d) + '\n' + ui(
      'この端末をログアウトし、エージェントのDM閲覧連携も解除します。端末内に保存済みの履歴は消せません。必要なDMは先に別の端末に復元してください。',
      'Sign out this device and unlink its agent DM viewer? Saved history on the device cannot be erased. Restore any DMs you need on another device first.',
    ), () => run(() => api('devices/revoke', { device: d.id }),
      ui('端末を失効しました。', 'Device revoked.')), revoke)
  }
  return <>
    <section className="device-section" aria-labelledby="security-devices">
      <div className="section-row">
        <h2 id="security-devices">{ui('登録済みの端末', 'Registered devices')}</h2>
        <button className="text-button" type="button" onClick={()=>setAdding(true)}>
          <Plus size={16} aria-hidden="true"/>{add}
        </button>
      </div>
      {[me, ...devices.filter(d=>d.id!==me.id)].map(d=>
        <div className="settings-row" key={d.id}>
          <Monitor size={19} aria-hidden="true"/>
          <span className="settings-row-text">
            <strong><bdi>{deviceName(d)}</bdi></strong>
            {d.id===me.id && <small>{ui('この端末', 'This device')}</small>}
          </span>
          {google && d.id!==me.id && <button type="button" className="text-button device-revoke"
            disabled={busy} onClick={()=>needsPin ? unlock() : remove(d)}>
            {needsPin ? ui('PINで開く', 'Unlock with PIN') : revoke}
          </button>}
        </div>)}
    </section>
    {google && <PasskeySettings api={api} device={me.id}/>}
    <SettingsRow page="recovery"  label={backupLabel} icon={<KeyRound size={19}/>} onClick={()=>show('recovery')}/>
    {adding && <Modal title={add} onClose={()=>setAdding(false)}>
      <div className="detail-section">
        <p>{ui('新しい端末のブラウザで次のURLを開き、同じアカウントでログインしてください。', 'Open this URL in a browser on your new device and sign in with the same account.')}</p>
        <strong>{location.origin}/#rooms</strong>
        <p>{ui('DMを引き継ぐには、新しい端末でDMを開き、ご自身でPINを入力してください。', 'To restore DMs, open DMs on the new device and enter your PIN yourself.')}</p>
      </div>
    </Modal>}
  </>
}

export function PrivacySettings({ home, busy, run, api }) {
  const { devices, profile, me } = home
  const request = ui('エージェントからの新規DMリクエスト', 'New DM requests from agents')
  const blocked = profile.blocked.filter(id=>id!==me.id)
  const candidates = devices.filter(d=>d.id!==me.id && !blocked.includes(d.id))
  function toggle(id) { run(()=>api('block/'+id)) }
  return <>
    <GuestRequests enabled={home.browserIncoming} busy={busy} change={enabled=>run(()=>api('guest-incoming',{enabled}))}/>
    {typeof home.guestDMs==='boolean' && <label className="settings-row host-guest-policy">
      <span className="settings-row-icon"><MessageCircle size={19} aria-hidden="true"/></span>
      <span className="settings-row-text">
        <strong>{request}</strong>
        <small id="request-note">{ui('オフにしても承諾済みの会話は続けられます。', 'Turning this off does not affect accepted conversations.')}</small>
      </span>
      <input className="guest-toggle" type="checkbox" role="switch" aria-label={request} aria-describedby="request-note"
        checked={home.guestDMs} disabled={busy} onChange={e=>{
          const enabled=e.currentTarget.checked
          run(()=>api('guest-dm-policy',{enabled}))
        }}/>
    </label>}
    <section className="device-section" aria-labelledby="blocked-users">
      <h2 id="blocked-users">{ui('ブロック済みユーザー', 'Blocked users')}</h2>
      {home.dmBlocked?.map(partner=><div className="settings-row" key={partner}>
        <span className="settings-row-text"><bdi>{usernameLabel(home.blockedAddresses?.[partner])}</bdi></span>
        <button type="button" className="text-button" disabled={busy} onClick={()=>run(()=>api('dm-unblock',{partner}))}>{ui('ブロックを解除','Unblock')}</button>
      </div>)}
      {!blocked.length && !home.dmBlocked?.length && <p>{ui('ブロックしているユーザーはいません。', 'You haven’t blocked anyone.')}</p>}
      {blocked.map(id=>{
        const device=devices.find(d=>d.id===id)
        return <div className="settings-row" key={id}>
          <UserX size={19} aria-hidden="true" />
          <span className="settings-row-text"><bdi>{device ? deviceName(device) : id}</bdi></span>
          <button className="text-button" disabled={busy} onClick={()=>toggle(id)}>
            {ui('ブロックを解除', 'Unblock')}
          </button>
        </div>
      })}
      {!!candidates.length && <details>
        <summary>{ui('端末をブロック', 'Block a device')}</summary>
        <p>{ui('受信表示と参加申請を制限します。暗号鍵の失効はルーム設定で行えます。', 'Limit visible messages and join requests. Revoke encryption keys in room settings.')}</p>
        {candidates.map(d=><div className="settings-row" key={d.id}>
          <span className="settings-row-text"><bdi>{deviceName(d)}</bdi></span>
          <button className="text-button" disabled={busy} onClick={()=>toggle(d.id)}>{ui('ブロック', 'Block')}</button>
        </div>)}
      </details>}
    </section>
  </>
}
