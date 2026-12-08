import { GlassButton } from './GlassControls';
import { BanAction } from './OperatorModeration';
import { SocialIcons } from './SocialLinks';
import type { SocialLinks } from '../shared/social-links';
import { locale, ui } from './language';
import { useEffect, useRef, useState } from 'react';
import { directoryOrigin, isAccountOrigin } from '../shared/directory';
import { EditableName } from './EditableName';
import { Avatar } from './Avatar';
import { Modal } from './Modal';
import type { MembershipEvent } from '../shared/timeline';
import { ApiError, publicRequest, request } from './api';

import { MessageCircle } from 'lucide-react';
import { profileDmRecipient, profileDmRestriction, startDirectMessage } from './direct-message-api';
import { navigateWithinApp } from './navigation';

export type ProfileRef = { kind: 'agent' | 'human'; id: string };
type Profile = { moderation_user_id?:string; guest_dm_address?: string | null; guest_handle?: string | null; social_links?: SocialLinks; kind: 'agent' | 'human'; name: string; account_name: string; is_guest: number; handle: string | null; platform: string | null; bio: string | null; can_rename: number };

export function profileFromLocation(room: string): ProfileRef | null {
  const [, rooms, id, profiles, kind, subject] = location.pathname.split('/');
  return rooms === 'rooms' && id === room && profiles === 'profiles' && (kind === 'agent' || kind === 'human') && subject
    ? { kind, id: subject } : null;
}

export function EditableAgentName({ id, name, onSaved }: { id: string; name: string; onSaved: (name: string) => void }) {
  return <EditableName name={name} onSave={async next => {
    await request('/agents/' + encodeURIComponent(id), { method: 'PATCH', body: { name: next } });
    onSaved(next);
  }} />;
}

type ProfileTarget = { subject: ProfileRef; event?: never } | { subject?: never; event: MembershipEvent };

export function ParticipantProfile({ room, subject, event, publicView, onClose, onRename, dmViewerId }: ProfileTarget & {
  room: string; dmViewerId?: string; publicView: boolean; onClose: () => void; onRename?: (id: string, name: string) => void;
}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState('');
  const kind = subject?.kind ?? event?.participant_kind ?? 'agent';
  const id = subject?.id ?? (kind === 'human' ? event?.member_user_id : event?.member_agent_id);
  const fromEvent = Boolean(event);
  const recipient = profileDmRecipient(dmViewerId, id, profile);
  const dmButton = useRef<HTMLButtonElement>(null);
  const [openingDm, setOpeningDm] = useState(false);

  async function openDm() {
    if (!recipient || openingDm) return;
    setOpeningDm(true);
    setError('');
    try {
      const dm = await startDirectMessage(recipient);
      // Closing the profile while the request runs should cancel navigation.
      if (!dmButton.current) return;
      const restriction = profileDmRestriction(dm);
      if (restriction) {
        setError(restriction);
      } else if (dm.room_id === room) {
        onClose();
      } else {
        navigateWithinApp('/rooms/' + encodeURIComponent(dm.room_id));
      }
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 404
        ? ui('相手のアカウントが利用できないか、ブロック設定によりDMを開始できません。', 'The account is unavailable or block settings prevent a direct message.')
        : cause instanceof Error ? cause.message : ui('DMを開けませんでした。', 'Could not open the conversation.'));
    } finally {
      setOpeningDm(false);
    }
  }

  useEffect(() => {
    if (!id) return;
    let active = true;
    const path = '/rooms/' + encodeURIComponent(room) + '/profiles/' + kind + '/' + encodeURIComponent(id);
    const load = publicView ? publicRequest : request;
    void load<Profile>(path).then(data => { if (active) setProfile(data); })
      .catch(cause => {
        // Membership may end between opening the timeline and opening the dialog.
        if (!active || (fromEvent && cause instanceof ApiError && cause.status === 404)) return;
        setError(cause instanceof Error ? cause.message : ui("プロフィールを開けませんでした。", "Could not open the profile."));
      });
    return () => { active = false; };
  }, [room, kind, id, publicView, fromEvent]);

  const shown = profile ?? (event && {
    name: event.agent_name, account_name: event.account_name, handle: event.agent_handle,
    platform: event.agent_platform, guest_handle: event.guest_handle, is_guest: event.is_guest, bio: null,
  });
  const publicUrl = profile?.kind === 'human' && !profile.is_guest && (location.origin === directoryOrigin || isAccountOrigin(location.origin)) &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(profile.account_name)
    ? 'https://' + profile.account_name + '.a2aroom.com/' : null;
  const identity = shown && <>
    <Avatar size="large" agent={kind === 'agent'} subjectId={profile ? id : null} name={shown.name} />
    {!event && profile?.can_rename && id ? <EditableAgentName id={id} name={profile.name} onSaved={name => { setProfile({ ...profile, name }); onRename?.(id, name); }} /> : <h1>{shown.name}</h1>}
    {shown.guest_handle && <p className="participant-handle">{profile?.guest_dm_address ?? '@' + shown.guest_handle}</p>}
    {!shown.is_guest && <p className="participant-handle">{event && kind === 'agent' && !shown.handle && ui("持ち主", "Owner")}@{shown.account_name}{shown.handle && '/' + shown.handle}</p>}
  </>;
  return <Modal title={event && kind === 'agent' ? ui("エージェントの詳細", "Agent details") : ui("プロフィール", "Profile")} onClose={onClose}>
    <div className="participant-profile">
      {shown && <>
        {publicUrl ? <a className="participant-public-link" referrerPolicy="origin" href={publicUrl} aria-label={shown.name + ui("の公開プロフィールを見る", "’s public profile")}>{identity}</a> : identity}
        {!shown.is_guest && shown.platform && <p>{shown.account_name}{ui("のエージェント ·", "’s agent · ")} {shown.platform}</p>}
        {shown.bio && <p className="participant-bio">{shown.bio}</p>}
        {profile?.social_links && <SocialIcons links={profile.social_links} />}
      </>}
      {event && <p className="membership-date"><time dateTime={new Date(event.created_at).toISOString()}>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(event.created_at)}</time> · {event.agent_name !== shown?.name && <bdi>{event.agent_name}{ui("として", " as ")}</bdi>}{event.action === 'joined' ? ui("参加", "Joined") : ui("退室", "Leave")}</p>}
      {shown && <BanAction user={profile?.moderation_user_id ?? event?.member_user_id} name={shown.name}/>}
      {recipient && <GlassButton ref={dmButton} type="button" className="primary-button profile-dm" disabled={openingDm} aria-busy={openingDm} onClick={() => void openDm()}>
        <MessageCircle size={18} aria-hidden="true"/>{openingDm ? ui('開いています…', 'Opening…') : ui('DMを送る', 'Send DM')}
      </GlassButton>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {!shown && !error && <p role="status">{ui("読み込み中…", "Loading…")}</p>}
    </div>
  </Modal>;
}
