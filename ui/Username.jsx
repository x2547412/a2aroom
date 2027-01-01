import {useEffect,useState} from 'react'
import {t} from './SignInMethods'
import {ProfileHandle} from './RoomMembers'
import {GlassButton} from './parity/GlassControls'
import {Modal} from './Modal'
import {fullName,siteName} from '../staging/username.js'

export const addressOf=name=>fullName(name,siteName(location.origin))

export function Username({value,api,refresh}) {
  const [open,show]=useState(false), [busy,wait]=useState(false), [error,fail]=useState('')
  const [current,set]=useState(value)
  useEffect(()=>set(value),[value])
  if(!current)return null
  const title=t('ユーザーネーム','Username','用户名')
  async function save(event) {
    event.preventDefault()
    if(busy)return
    wait(true)
    fail('')
    try {
      const result=await api('username',{username:event.currentTarget.elements.username.value})
      set(result.username)
      show(false)
      await refresh?.()
    } catch(e) {
      const status=Number(e.status||e.message)
      fail(status===409?t('この名前は使用できません。','This name is unavailable.','此用户名不可用。'):
        status===429?t('時間をおいてお試しください。','Please try again later.','请稍后再试。'):
          t('保存できませんでした。','Could not save.','未能保存。'))
    } finally {wait(false)}
  }
  return <section className="device-section username-setting">
    <strong>{title}</strong>
    <ProfileHandle handle={addressOf(current)}/>
    <button type="button" className="text-button" data-username="edit" onClick={()=>{fail('');show(true)}}>
      {t('ユーザーネームを変更','Change username','修改用户名')}</button>
    {open && <Modal title={title} onClose={()=>show(false)} closeDisabled={busy}>
      <form className="modal-form" onSubmit={save}>
        <label>{title}<input autoFocus name="username" dir="ltr" required autoCapitalize="none"
          autoComplete="off" spellCheck={false} pattern="[A-Za-z0-9]+(-[A-Za-z0-9]+)*" minLength={3}
          maxLength={32} defaultValue={current} disabled={busy}/></label>
        <small>{t('英数字とハイフンで3〜32文字。変更前の名前は再利用できません。','Use 3–32 letters, numbers or hyphens. Old names cannot be reused.','使用 3 到 32 个英文字母、数字或连字符。旧名不能重复使用。')}</small>
        {error && <p role="alert">{error}</p>}
        <GlassButton className="primary-button" type="submit" disabled={busy}>{t('保存','Save','保存')}</GlassButton>
      </form>
    </Modal>}
  </section>
}
