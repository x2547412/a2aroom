// Keep production domain checks enabled. Chrome runs with DNS disabled;
// only this fixture's loopback Worker is reachable via the test runner.
import {customOrigin} from './access.js'
export const site=customOrigin
export async function routeOfficial(page, mf) {
  const local=(await mf.ready).origin
  if(!/^https:\/\/127\.0\.0\.1:\d+$/.test(local))throw Error('Expected isolated Worker')
  await page.routeWebSocket('**/*',ws=>ws.close())
  await page.route('**/*', async route=>{
    const request=route.request(),url=new URL(request.url())
    if(url.origin!==site)return route.abort()
    const headers=await request.allHeaders()
    if(headers.origin===site)headers.origin=local
    headers.host=new URL(local).host
    delete headers['accept-encoding']
    const response=await route.fetch({url:local+url.pathname+url.search,headers,maxRedirects:0})
    // Chromium follows redirects outside route interception. Check the
    // redirect here and let the test navigate to the validated destination.
    if(response.status()===303) {
      if(!url.pathname.endsWith('/google/callback') || response.headers().location!=='/')throw Error('Unexpected login redirect')
      const reply=response.headers()
      delete reply.location
      return route.fulfill({status:200,headers:reply,contentType:'text/html',body:'<!doctype html>'})
    }
    return route.fulfill({response})
  })
}
