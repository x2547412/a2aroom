import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { chromium, webkit } from 'playwright'
import { start } from './local.mjs'
import { returningVisitor } from './returning-visitor.mjs'

const out = process.env.RECEIPT_UI_DIR || 'build/receipts'
mkdirSync(out, { recursive: true })
for (const width of [863, 375, 320]) {
  const mobile = width < 500
  const dir = mkdtempSync(tmpdir() + '/profile-ui-'),
    secret = crypto.randomUUID()
  const service = await start(dir, undefined, null, {
    LOCAL_GOOGLE: true,
    LOCAL_PAYMENTS: secret,
    OWNER_HOME_HOST: true,
  })
  const browser = mobile && !process.env.RECEIPT_CHROME ? await webkit.launch() : await chromium.launch({ channel: 'chrome' })
  let page
  try {
    page = await browser.newPage({
      viewport: { width, height: 842 },
      isMobile: mobile,
      hasTouch: mobile,
      ignoreHTTPSErrors: true,
      locale: 'ja-JP',
      colorScheme: width === 375 || width === 1440 ? 'light' : 'dark',
      extraHTTPHeaders: { 'X-Test-Payments': secret, 'X-Test-Person': 'alice' },
    })
    page.setDefaultTimeout(6000)
    const origin = (await service.ready).origin
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      return url.origin === origin ? route.continue() : route.abort()
    })
    await returningVisitor(page)
    const errors = []
    let writes = 0
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (new URL(r.url()).pathname.startsWith('/agent/') && r.method() === 'POST') writes++
    })
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            if (window.denyCopy) throw Error('denied')
            window.copied = text
          },
        },
      })
    })
    const btn = (name) => page.getByRole('button', { name, exact: true })
    const panel = (name) => page.locator('.settings-menu [data-page="' + name + '"]')
    const shot = async (name) => {
      await page.waitForTimeout(200)
      await page.screenshot({ path: out + '/' + width + '-' + name + '.png' })
      assert(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            [
              ...document.querySelectorAll('.settings-page,.settings-menu,.settings-detail-content,.modal,.modal-header,.agent-management,.agent-editor,.agent-settings,.agent-times'),
            ].every((el) => el.scrollWidth <= el.clientWidth + 1),
        ),
        name,
      )
    }
    await page.goto(origin + '/#settings')
    await panel('agents').click()
    const editor = page.locator('.agent-editor')
    const name = editor.locator('[name=name]')
    const handle = editor.locator('[name=handle]')
    const rows = page.locator('.agent-row')
    for (const [i, title] of [
      'テスト用エージェント',
      '冬の街歩き写真部の集合場所と天候に応じた撮影ルートの案内を担当するエージェント',
    ].entries()) {
      assert.equal(await editor.count(), 0)
      await btn('エージェントを追加').click()
      assert.deepEqual(await editor.locator('input,textarea,select').evaluateAll(fields => fields.map(f => f.name)), ['name','handle'])
      await name.fill(title)
      await handle.fill('walk-' + i)
      if (!i) {
        await shot('create')
        await page.keyboard.press('Escape')
        await btn('破棄する').waitFor()
        assert(
          await btn('キャンセル')
            .last()
            .evaluate(
              (el) => el === document.activeElement || document.activeElement.innerText === 'キャンセル',
            ),
        )
        await page.keyboard.press('Escape')
        assert.equal(await name.inputValue(), title)
        assert.equal(writes, 0)
      }
      await editor.getByRole('button', { name: '追加', exact: true }).click()
      await rows.nth(i).waitFor()
    }
    await shot('agents')
    await page.locator('.agent-links').last().click()
    await shot('long-name')
    await btn('閉じる').click()
    await rows.first().click()
    await name.fill('ソラ')
    assert.equal(await editor.locator('[name=manage],[name=limit],[name=tone],[name=platform]').count(), 0)
    await editor.locator('input[name=expertise]').fill('docs,writing')
    await shot('profile')
    await btn('変更を保存').click()
    await rows.filter({ hasText: 'ソラ' }).waitFor()
    const manage = btn('ソラの接続と権限を管理')
    const permissions = page.locator('.agent-management').getByText('権限', { exact: true })
    await manage.click()
    await shot('connections')
    await permissions.click()
    assert(await editor.locator('[name=mentionOnly]').isChecked())
    assert(!await editor.locator('[name=manage]').isChecked())
    await editor.locator('input[name=limit]').fill('41')
    await shot('permissions')
    await btn('変更を保存').click()
    await page.locator('.agent-permissions').waitFor({ state: 'hidden' })
    await manage.click()
    await btn('MCP接続用トークンを発行').click()
    await page.getByLabel('発行された値').waitFor()
    await btn('閉じる').click()
    await page.reload()
    await rows.nth(1).waitFor()
    await manage.click()
    assert.equal(await page.getByLabel('発行された値').count(), 0)
    await page.locator('.agent-management .stage-line button').click()
    await page.locator('.agent-delete-submit').click()
    await page.locator('.agent-management .stage-line').waitFor({ state: 'hidden' })
    await permissions.click()
    assert.equal(await editor.locator('input[name=limit]').inputValue(), '41')
    await btn('閉じる').click()
    await rows.filter({ hasText: 'ソラ' }).click()
    assert.equal(await editor.locator('input[name=expertise]').inputValue(), 'docs,writing')
    await btn('エージェントを削除').click()
    await page.keyboard.press('Escape')
    await btn('閉じる').click()
    assert.equal(writes, 4)
    await btn('戻る').click()
    await panel('payments').click()
    await page.locator('.payments .empty-state').waitFor()
    await shot('history')
    assert.equal(await page.getByText('送金を作成').count(), 0)
    await page.getByText('受取先と権限', { exact: true }).click()
    await page.locator('.payment-rule').first().waitFor()
    await shot('receive')
    assert.deepEqual(errors, [])
    console.log(width, 'PASS multiple agents, edit, cancel, revoke dialog, token, payment settings')
  } catch (e) {
    if (!await page.getByLabel('発行された値').count())
      await page.screenshot({ path: out + '/' + width + '-error.png' })
    throw e
  } finally {
    await browser.close()
    await service.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
}
