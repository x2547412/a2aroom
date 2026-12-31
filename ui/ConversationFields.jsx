import { RoomVisibility } from './HostPath'
import { SelectField } from './parity/SelectField'
import { GlassButton } from './parity/GlassControls'
import { ui } from './language'

export function RoomKind({kind,choose,kinds=['public','invite','dm','join']}) {
  const labels={
    public:ui('公開ルーム','Public rooms'),
    invite:ui('招待制ルーム · E2EE','Invite only · E2EE'),
    dm:ui('DM · E2EE','DM · E2EE'),
    join:ui('招待から参加','Join by invitation'),
  }
  return <div className="select-field">
    <label htmlFor="room-kind">{ui('種類','Type')}</label>
    <SelectField id="room-kind" describedBy="room-visibility" label={ui('種類','Type')} inlineMenu
      value={kind} options={Object.fromEntries(kinds.map(k=>[k,labels[k]]))} onChange={choose}/>
    <RoomVisibility kind={kind}/>
  </div>
}

export function InvitationFields({busy,preview,reset,initial,children}) {
  return <>
    <label>{ui('招待リンクまたはコード','Invitation link or code')}
      <input readOnly={busy} onChange={reset} defaultValue={initial} required name="invite"
        autoCapitalize="none" spellCheck={false} autoComplete="off"/>
    </label>
    {children}
    <GlassButton disabled={busy} className="primary-button full">
      {preview ? ui('参加を申請','Request access') : ui('参加先を確認','Review invitation')}
    </GlassButton>
  </>
}
