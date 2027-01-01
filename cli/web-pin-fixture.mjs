// UI tests only. Never send a PIN outside the isolated fixture.
import assert from 'node:assert/strict'
import {join} from 'node:path'

export async function setupPIN(page,pin='8172') {
  const form=page.locator('dialog[open] form.dm-pin')
  async function check(step) {
    const dialog=page.locator('dialog[open] form.dm-pin[data-step='+step+']')
    await dialog.waitFor()
    const frame=await dialog.evaluate(el=>({
      fits:document.documentElement.scrollWidth<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1,
      slots:el.querySelectorAll('.pin-box').length,
      name:[document.documentElement.lang,innerWidth].join('-'),
    }))
    assert(frame.fits && frame.slots===(step==='ready'?0:4))
    if(process.env.WEB_DM_SHOTS)
      await page.screenshot({path:join(process.env.WEB_DM_SHOTS,'pin-'+frame.name+'-'+step+'.png')})
  }
  await check('start')
  await form.locator('[name=pin]').fill(pin)
  await check('confirm')
  await form.locator('[name=again]').fill(pin)
  await check('ready')
  await form.locator('button.primary-button').click()
  await form.waitFor({state:'detached'})
}
