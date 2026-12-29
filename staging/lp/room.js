// Orthographic-looking studio shot, with just enough perspective to see the
// depth of the doorway. Distances use the same units as the 800px film gate.
import * as T from 'three'
import { finish, mesh, slab, pool, architecture } from './studio.js'

function participants(scene) {
  const cobalt=finish(0x001bcc,0x264fff)
  const human=new T.Group()
  scene.add(human)
  human.position.set(-157,0,30)
  const profile=[[0,0],[31,0],[38,2],[42,6],[43,11],[42,23],[38,39],[32,55],[26,66],[20,71],[0,72]]
  mesh(human,new T.LatheGeometry(profile.map(pair=>new T.Vector2(...pair)),64),cobalt,0,0,0)
  mesh(human,new T.SphereGeometry(38,56,36),cobalt,0,98,0)
  const bot=new T.Group()
  scene.add(bot)
  bot.position.set(8,0,-159)
  bot.rotation.y=.38
  slab(bot,[91,111,77],23,finish(0xd6d9eb,0xffffff),[0,56,0])
  slab(bot,[54,20,20],9.9,finish(0x10111b,0x222537),[0,72,34])
  for(const x of [-12,12]) mesh(bot,new T.SphereGeometry(3.5,24,12),new T.MeshBasicMaterial({color:0xffffff}),x,76,44)
  for(const pawn of [human,bot]) {
    const {x,z}=pawn.position
    pool(scene,x+34,1,z+10,260,210,0x6779b3,.31)
    pool(scene,x,1.4,z,168,164,0x364885,.65)
  }
  return bot
}

async function symbols() {
  const loader=new T.TextureLoader()
  return Promise.all([...document.querySelector('#symbols').content.children].map(async icon=>{
    const url='data:image/svg+xml,'+encodeURIComponent(new XMLSerializer().serializeToString(icon))
    const map=await loader.loadAsync(url)
    return new T.MeshBasicMaterial({map,transparent:true,depthWrite:false})
  }))
}
function message(scene,camera,icons) {
  const path=new T.Group()
  path.quaternion.copy(camera.quaternion)
  path.position.y=186
  scene.add(path)
  const curve=new T.QuadraticBezierCurve3(new T.Vector3(-89,-24,0),new T.Vector3(-25,35,0),new T.Vector3(56,-15,0))
  const blue=new T.MeshBasicMaterial({color:0x234aff})
  const segment=(a,b)=>mesh(path,new T.TubeGeometry(new T.LineCurve3(a,b),2,1.54,7,false),blue,0,0,0)
  for(let i=0;i<13;i++) segment(curve.getPoint(i/13),curve.getPoint((i+.6)/13))
  for(const end of [[43,-16,0],[51,-3,0]]) segment(curve.v2,new T.Vector3(...end))
  const tile=new T.Group()
  path.add(tile)
  slab(tile,[54,34,10],5,finish(0x1536e8,0x638aff),[0,0,0])
  const marks=icons.map(m=>mesh(tile,new T.PlaneGeometry(23,23),m,0,0,5.3,10))
  const shadow=pool(scene,-12,1,-38,155,128,0x637ab8,.25)
  return {curve,tile,marks,shadow}
}

export async function createRoom(canvas,context) {
  const icons=await symbols()
  const renderer=new T.WebGLRenderer({canvas,context,antialias:true})
  renderer.setClearColor(0xffffff)
  const scene=new T.Scene()
  const distance=3500, elevation=.532, yaw=.762
  const camera=new T.PerspectiveCamera(2*Math.atan(400/distance)*180/Math.PI,1,2000,4500)
  camera.position.set(Math.sin(yaw)*Math.cos(elevation),Math.sin(elevation),Math.cos(yaw)*Math.cos(elevation))
  camera.position.multiplyScalar(distance)
  camera.position.y+=185
  camera.lookAt(0,185,0)
  const room=architecture(scene)
  const bot=participants(scene)
  const msg=message(scene,camera,icons)
  const padlock=mesh(room.front,new T.PlaneGeometry(62,62),icons[0],0,64,6,10)
  let time=0, transition=1, target=0
  let shut=0,money=0,fromShut=0,fromMoney=0
  const render=()=>{
    const p=transition*transition*(3-2*transition)
    shut=T.MathUtils.lerp(fromShut,Number(target===1),p)
    money=T.MathUtils.lerp(fromMoney,Number(target===2),p)
    room.roof.material.uniforms.alpha.value=.76-.45*shut
    room.lip.material.uniforms.alpha.value=.42-.37*shut
    room.roof.position.y=322+(119+Math.sin(time*.0013)*4)*(1-shut)
    room.lip.position.y=room.roof.position.y-8
    room.walls.scale.y=1+54*shut/room.height
    room.outlines.position.y=room.height*room.walls.scale.y
    room.outlines.scale.y=(room.lip.position.y-room.outlines.position.y)/210+.00001
    room.door.scale.y=shut+.00001
    room.door.visible=shut>.001
    padlock.visible=shut>.45
    padlock.scale.setScalar(Math.max(.01,(shut-.45)/.55))
    const t=.5+(.225-.195*money)*Math.sin(time*.00145)
    bot.rotation.y=.38-.13*Math.sin(time*.00145)
    bot.position.y=1.5+1.5*Math.sin(time*.0023)
    msg.tile.position.copy(msg.curve.getPoint(t))
    msg.tile.position.z=9
    msg.tile.rotation.set(-.14,.18+.13*Math.sin(time*.002),.06)
    msg.tile.scale.set(1+.53*money,1+.44*money,1)
    msg.marks[0].visible=shut>.5
    msg.marks[1].visible=money>.5
    msg.shadow.position.x=msg.tile.position.x*.72
    msg.shadow.position.z=-msg.tile.position.x*.68
    renderer.render(scene,camera)
  }
  const resize=()=>{
    const side=Math.min(1600,Math.round(canvas.clientWidth*Math.max(1.5, Math.min(2.5,devicePixelRatio))))
    if(side) {
      renderer.setSize(side,side,false)
      render()
    }
  }
  const observer=new ResizeObserver(resize)
  observer.observe(canvas)
  canvas.addEventListener('webglcontextlost',()=>observer.disconnect(),{once:true})
  resize()
  return {
    get moving(){return transition<1},
    select(index,immediate){
      target=index
      fromShut=shut
      fromMoney=money
      transition=immediate?1:0
      time=0
      render()
    },
    draw(dt,playing) {
      transition=Math.min(1,transition+dt/820)
      if(playing) time+=dt
      render()
    },
  }
}
