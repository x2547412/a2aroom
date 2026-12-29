import {ui,prepare,locale} from '../../i18n/browser'
function applyLanguage(){
  const walker=document.createTreeWalker(document.documentElement,NodeFilter.SHOW_TEXT)
  for(let node=walker.nextNode();node;node=walker.nextNode()) {
    if(node.parentElement.closest('option,script,style,svg'))continue
    const key=node.data.trim()
    if(key){
      node.data=node.data.replace(key,()=>ui(key))
      // Inline code is in separate nodes, often unspaced in Japanese.
      if(locale==='en' && node.parentElement.closest('.prose') && !node.parentElement.closest('code')) {
        if(node.previousSibling?.matches?.('code,a') && /^[A-Za-z]/.test(node.data))node.data=' '+node.data
        if(node.nextSibling?.matches?.('code,a') && /\S$/.test(node.data))node.data+=' '
      }
    }
  }
  for(const name of ['aria-label','alt','content'])for(const el of document.querySelectorAll('['+name+']')){
    const key=el.getAttribute(name)
    el.setAttribute(name,ui(key))
  }
}
if(locale!=='ja')prepare('site').then(applyLanguage)
// Keep shared bookmarks from the old single-page guide working.
function openSection() {
  const key = location.hash.slice(1)
  if (document.querySelector('.showcase')) {
    if (['mcp','install','usage','messages'].includes(key)) return location.replace('/agents.html#'+key)
    if (key==='references') return location.replace('/agents.html')
    if (['security','servers','architecture','hosting','payments','fees','faq'].includes(key))
      return location.replace('/guide.html#'+key)
  }
  const item = document.getElementById(key)
  if (item instanceof HTMLDetailsElement) item.open = true
}
window.addEventListener('hashchange',openSection)
openSection()

const menu = document.querySelector('.menu-toggle')
const links = document.getElementById('links')
const narrow = matchMedia('(max-width: 800px)')
const menuOpen = () => menu.getAttribute('aria-expanded')==='true'
function setMenu(open) {
  menu.setAttribute('aria-expanded',String(open))
  links.hidden=narrow.matches && !open
}
menu.hidden=false
setMenu(false)
narrow.addEventListener('change',()=>setMenu(false))
menu.addEventListener('click',e=>{
  setMenu(!menuOpen())
  if(menuOpen() && !e.detail) links.querySelector('a').focus()
})
document.addEventListener('keydown',e=>{
  if(e.key==='Escape' && menuOpen()) {
    setMenu(false)
    menu.focus()
  }
})
document.addEventListener('click',e=>{
  if(menuOpen() && !menu.contains(e.target)) setMenu(false)
})
document.addEventListener('focusin',e=>{
  if(menuOpen() && !e.target.closest('#links,.menu-toggle')) setMenu(false)
})

function exhibition(root) {
  const intro=root.querySelector('.intro')
  const diagram=root.querySelector('.diagram')
  const tabs=[...root.querySelectorAll('[role=tab]')]
  const rail=root.querySelector('.chapters')
  const toggle=root.querySelector('.toggle-motion')
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  const compact=matchMedia('(max-width: 800px)')
  const duration=9000
  let index=0, elapsed=0, last=0, frame=0, active=true, playing=false, model
  const elements=[...intro.querySelectorAll('[data-scene]')]
  function layout() {
    if(compact.matches) diagram.after(rail)
    else root.append(rail)
  }
  layout()
  compact.addEventListener('change',layout)
  function updateProgress() {
    const portion=playing || elapsed ? elapsed/duration : 1
    rail.style.setProperty('--progress',(index+portion)/tabs.length)
  }
  function schedule() {
    if (!active || document.hidden || (!playing && !model?.moving)) {
      cancelAnimationFrame(frame)
      frame=last=0
    } else if(!frame) frame=requestAnimationFrame(tick)
  }
  function tick(now) {
    frame=0
    if(last && now-last<30) return schedule()
    const dt=last ? Math.min(80,now-last) : 0
    last=now
    if(playing) {
      elapsed+=dt
      if(elapsed>=duration) select((index+1)%tabs.length)
      updateProgress()
    }
    model?.draw(dt,playing)
    schedule()
  }
  function play(value) {
    playing=value
    toggle.toggleAttribute('data-playing',value)
    toggle.setAttribute('aria-label',value?ui('アニメーションを一時停止','Pause animation'):ui('アニメーションを再生','Play animation'))
    updateProgress()
    schedule()
  }
  function select(next) {
    const tab=tabs[next]
    index=next
    elapsed=0
    for(const el of elements) el.hidden=!el.dataset.scene.split(' ').includes(tab.dataset.key)
    for(const t of tabs) {
      t.setAttribute('aria-selected',String(t===tab))
      t.tabIndex=t===tab?0:-1
    }
    intro.setAttribute('aria-labelledby',tab.id)
    model?.select(index,reduced.matches && !playing)
    updateProgress()
    schedule()
  }
  tabs.forEach((tab,i)=>{
    tab.addEventListener('click',event=>{
      if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey) return
      event.preventDefault()
      play(false)
      select(i)
    })
    tab.addEventListener('keydown',event=>{
      const n=tabs.length
      const next={ArrowLeft:(i+n-1)%n,ArrowRight:(i+1)%n,Home:0,End:n-1,' ':i}[event.key]
      if(next===undefined) return
      event.preventDefault()
      tabs[next].focus()
      tabs[next].click()
    })
  })
  // Never rotate a link out from under a visitor about to use it.
  for (const type of ['focusin','pointerover']) root.addEventListener(type,e=>{
    if(playing && e.target.closest('a') && (type==='focusin' || e.pointerType==='mouse')) play(false)
  })
  toggle.hidden=false
  toggle.addEventListener('click',()=>play(!playing))
  reduced.addEventListener('change',()=>{
    play(false)
    model?.select(index,true)
  })
  document.addEventListener('visibilitychange',schedule)
  new IntersectionObserver(([entry])=>{active=entry.isIntersecting; schedule()}).observe(root)
  play(!reduced.matches)

  const canvas=diagram.querySelector('canvas')
  const fallback=()=>{
    diagram.classList.remove('ready')
    model=undefined
  }
  async function load() {
    const gl=canvas.getContext('webgl2',{antialias:true,alpha:false})
    if(!gl) return
    try {
      const {createRoom}=await import('/room.js')
      model=await createRoom(canvas,gl)
      model.select(index,true)
      diagram.classList.add('ready')
      schedule()
    } catch (err) {
      fallback()
      console.warn('立体図の静止画を使用します',err)
    }
  }
  canvas.addEventListener('webglcontextlost',fallback,{once:true})
  load()
}
const root=document.querySelector('.showcase')
if(root) exhibition(root)

const network=document.querySelector('.network-view')
if(network) {
  const observer=new IntersectionObserver(([entry])=>{
    if(entry.isIntersecting) {
      network.classList.add('in-view')
      observer.disconnect()
    }
  },{threshold:.35})
  const picture=network.querySelector('img')
  const showPaths=()=>{
    network.classList.add('ready')
    observer.observe(network)
  }
  if(picture.complete && picture.naturalWidth) showPaths()
  else picture.addEventListener('load',showPaths,{once:true})
}

for (const snippet of document.querySelectorAll('.snippet')) {
  const button = snippet.querySelector('button')
  const status = snippet.querySelector('[role=status]')
  const code = snippet.querySelector('code')
  button.hidden = false
  let timer
  button.addEventListener('click',async()=>{
    clearTimeout(timer)
    try {
      await navigator.clipboard.writeText(code.textContent)
      button.dataset.copied = ''
      status.textContent=ui('コピーしました','Copied')
    } catch {
      const range = document.createRange()
      range.selectNodeContents(code)
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      status.textContent=ui('選択した文字を手動でコピーしてください','Copy the selected text manually.')
    }
    timer = setTimeout(()=>{
      status.textContent=''
      delete button.dataset.copied
    },2600)
  })
}
