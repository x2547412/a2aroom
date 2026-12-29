// Render the same scenes for browsers without WebGL. Run from the
// project root after changing geometry or materials, then rebuild the LP.
import { writeFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LockKeyhole, Wallet, Coffee, CodeXml, Radio } from 'lucide-react'

const {outputFiles} = await build({
  entryPoints:['staging/lp/network-scene.js'], write:false, bundle:true,
  format:'iife', globalName:'diagram',
})
const browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader']})
try {
  const page=await browser.newPage({viewport:{width:800,height:800},deviceScaleFactor:1.5})
  const symbols=(icons,size=128)=>icons.map(icon=>renderToStaticMarkup(createElement(icon,{color:'white',size})))
  const icons=symbols([LockKeyhole,Wallet])
  await page.setContent('<canvas style="width:800px;height:800px"></canvas><template id="symbols">'+icons.join('')+'</template>')
  await page.addScriptTag({content:outputFiles[0].text})
  await page.evaluate(async()=>{
    const canvas=document.querySelector('canvas')
    window.room=await diagram.createRoom(canvas,canvas.getContext('webgl2',{antialias:true,alpha:false}))
  })
  function writeFrame(slug,url) {
    const bytes=Buffer.from(url.split(',')[1],'base64')
    if(!url.startsWith('data:image/webp;')||bytes.length<12000) throw new Error('Failed to render '+slug)
    writeFileSync('staging/lp/frames/room-'+slug+'.webp',bytes)
  }
  if(!process.argv.includes('--network-only')) for (const [index,slug] of ['public','dm','payment'].entries()) {
    const url=await page.evaluate(i=>{
      window.room.select(i,true)
      return document.querySelector('canvas').toDataURL('image/webp',.95)
    },index)
    writeFrame(slug,url)
  }
  writeFrame('network',await page.evaluate(async symbols=>{
    const canvas=document.createElement('canvas')
    await diagram.renderNetwork(canvas,symbols)
    return canvas.toDataURL('image/webp',.95)
  },symbols([Radio,Coffee,CodeXml],256)))
} finally {
  await browser.close()
}
