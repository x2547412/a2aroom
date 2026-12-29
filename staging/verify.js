// Owner-only acceptance check. Requests are confined to a distinct DO and cookie slots.
// A separate build uses a dedicated local database, never the installed app's database.
import { privateRoom } from '../ui/private'
import { backup, recover } from '../ui/backup'
import { deleteDB } from 'idb'
const list = document.querySelector('ol')
const line = (text) => {
  const li = document.createElement('li')
  li.textContent = text
  list.append(li)
  return li
}
const button = document.querySelector('button')
function check(v) {
  if (!v) throw Error('検証結果が一致しません。')
}
const run = CHECK_ID
async function session(slot) {
  let me = ''
  const api = async (path, body) => {
    const result = await fetch('/' + path, {
      method: 'POST',
      headers: { 'X-Room-UI': '1', 'X-Room-Session': me, 'X-Room-Check': run + ':' + slot },
      body: JSON.stringify(body),
    })
    if (!result.ok) throw Error('HTTP ' + result.status)
    return result.json()
  }
  me = await api('login')
  await api('home')
  return {
    me,
    api,
    secure: (room, op, args) =>
      privateRoom(api, me, { ...room, owner: room.owner === me }, op, args, { dbName: 'check-mls-' + run + (slot==='b' ? '-peer' : '') }),
  }
}
async function test() {
  const a = await session('a'),
    b = await session('b')
  const randomPIN = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0')
  const pin = randomPIN()
  await backup(a.api, a.me, [], pin)
  await backup(b.api, b.me, [], randomPIN())
  line('検証用の両端末にPINを設定しました。')
  const room = {
    id: await a.api('create', { kind: 'dm', target: b.me }),
    members: [a.me],
    owner: a.me,
    last: 0,
  }
  await a.secure(room)
  await b.secure(room, 'request')
  await a.secure(room, 'approve', { device: b.me })
  const text = '復元確認 ' + crypto.randomUUID()
  await b.secure(room, 'post', { ID: crypto.randomUUID(), Text: text })
  check((await a.secure(room))[0].text === text)
  line('OpenMLSで検証用のDMを送受信しました。')
  await backup(a.api, a.me, (await a.api('home')).rows, pin)
  line('3か所に登録しました。')
  await deleteDB('check-mls-' + run)
  await deleteDB('check-keys-' + run)
  const c = await session('c')
  const restored = await recover(c.api, c.me, a.me, pin)
  check(a.me !== c.me && restored[0].log[0].text === text && restored[0].active)
  const reply='返信 '+crypto.randomUUID()
  await c.secure(room,'post',{ID:crypto.randomUUID(),Text:reply})
  check((await b.secure(room)).at(-1).text===reply)
  const answer='受信 '+crypto.randomUUID()
  await b.secure(room,'post',{ID:crypto.randomUUID(),Text:answer})
  check((await c.secure(room)).at(-1).text===answer)
  await deleteDB('check-mls-'+run+'-peer')
  await deleteDB('check-mls-'+run)
  line('検証用の端末DBを削除し、別セッションでPINからDMを復元し、相手と双方向に送受信しました。')
  const progress = line('ロックを確認しています。')
  for (let i = 1; i <= 21; i++) {
    const error = await recover(c.api, c.me, a.me, i === 21 ? pin : crypto.randomUUID()).then(
      () => null,
      (e) => e.message,
    )
    check(error?.includes(i >= 20 ? 'ロック' : '残り' + (20 - i) + '回'))
    progress.textContent =
      i === 21 ? '20回でロックし、正しいPINも拒否しました。' : i + '回目を確認しました。'
  }
  await deleteDB('check-keys-' + run)
  line('全項目に合格しました。')
}
button.onclick = async () => {
  button.disabled = true
  try {
    await test()
  } catch (e) {
    line(
      '検証を中断しました。' +
        (/^(HTTP [0-9]+|検証結果が一致しません。)$/.test(e.message)
          ? e.message
          : '再読み込みして再試行してください。'),
    )
  }
}
