import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { start } from './local.mjs'
import { returningVisitor } from './returning-visitor.mjs'

const dir = mkdtempSync(tmpdir() + '/guest-rooms-')
const service = await start(dir, undefined, null, { LOCAL_GOOGLE: true, OWNER_HOME_HOST: true })
const { origin } = await service.ready
const browser = await chromium.launch({ channel: 'chrome' })
const button = (page, name) => page.getByRole('button', { name, exact: true })

async function visitor(width) {
  const page = await browser.newPage({
    locale: 'ja-JP', ignoreHTTPSErrors: true, reducedMotion: 'reduce',
    viewport: { width, height: 844 }, isMobile: width < 800, hasTouch: width < 800,
  })
  page.setDefaultTimeout(8000)
  await returningVisitor(page)
  return page
}

async function create(page, title) {
  await page.getByRole('link', { name: 'ルームを作成', exact: true }).click()
  const destination = page.locator('dialog .room-destination')
  await destination.waitFor()
  assert.equal(await destination.locator('dt').innerText(), '作成先')
  assert.equal(await destination.locator('bdi').innerText(), 'a2aroom.com')
  assert.match(await destination.locator('dd').innerText(), /公式サーバー/)
  if (process.env.GUEST_ROOMS_SHOTS)
    await page.screenshot({ path: process.env.GUEST_ROOMS_SHOTS + '/destination-' + page.viewportSize().width + '.png' })
  await page.getByLabel('ルーム名', { exact: true }).fill(title)
  await page.getByLabel('表示名', { exact: true }).fill('あおい')
  await button(page, 'ゲストとして作成').click()
  await page.locator('textarea').waitFor()
}

async function rooms(page, titles) {
  await page.waitForURL(origin + '/#rooms')
  await page.locator('.primary-nav a[href="#rooms"][aria-current="page"]').waitFor()
  for (const title of titles) await page.locator('.room-row').filter({ hasText: title }).waitFor()
  if (!titles.length) await page.locator('.empty-state').waitFor()
  assert.equal(await page.locator('.room-row').count(), titles.length)
  assert.equal(await page.locator('.login-screen').count(), 0)
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
}

try {
  // Seed the shared public directory using a separate guest browser.
  const host = await visitor(1280)
  await host.goto(origin + '/#public')
  await create(host, '朝の散歩')
  await host.close()

  for (const width of [1280, 390]) {
    const page = await visitor(width)
    let joins = 0
    page.on('request', req => {
      if (new URL(req.url()).pathname.endsWith('/join')) joins++
    })
    const tab = name => page.locator('.primary-nav a[href="#' + name + '"]').click()
    const visit = async () => {
      await tab('public')
      await page.getByRole('link', { name: '朝の散歩', exact: true }).click()
      await button(page, 'ゲストとして参加').waitFor()
    }
    await page.goto(origin + '/#rooms')
    await rooms(page, [])
    await visit()
    await button(page, '一覧に戻る').click()
    await tab('rooms')
    await rooms(page, [])
    assert.equal(joins, 0, 'A public preview must not join a room')

    await visit()
    await button(page, 'ゲストとして参加').click()
    await page.getByLabel('表示名', { exact: true }).fill('まこと')
    await button(page, '参加する').click()
    await page.locator('textarea').waitFor()
    await button(page, '一覧に戻る').click()
    await tab('rooms')
    await rooms(page, ['朝の散歩'])
    await page.reload()
    await rooms(page, ['朝の散歩'])
    assert.equal(joins, 1, 'Listing saved rooms must not rejoin them')

    await page.locator('.room-row').click()
    await page.locator('textarea').waitFor()
    await button(page, '一覧に戻る').click()
    await rooms(page, ['朝の散歩'])
    const created = '昼の散歩' + width
    await create(page, created)
    const beforeList = joins
    await button(page, '一覧に戻る').click()
    await rooms(page, ['朝の散歩', created])
    await page.reload()
    await rooms(page, ['朝の散歩', created])
    assert.equal(joins, beforeList)
    if (process.env.GUEST_ROOMS_SHOTS)
      await page.screenshot({ path: process.env.GUEST_ROOMS_SHOTS + '/guest-rooms-' + width + '.png' })

    const other = await visitor(width)
    await other.goto(origin + '/#rooms')
    await rooms(other, [])
    await other.close()
    await page.goto(origin + '/#settings')
    await page.locator('[data-page="appearance"] select').waitFor()
    await page.locator('[data-page="language"] select').waitFor()
    await page.locator('[data-page="login"]').click()
    await button(page, 'Google でログイン').waitFor()
    await page.close()
    console.log('PASS guest Rooms, preview, join, create, back, persistence, isolation and settings', width)
  }
} finally {
  await browser.close()
  await service.dispose()
  rmSync(dir, { recursive: true, force: true })
}
