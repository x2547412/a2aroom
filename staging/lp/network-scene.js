// Build-time only. The three peers use the same studio as the main illustration.
import * as T from 'three'
import { finish, mesh, pool, slab } from './studio.js'
export { createRoom } from './room.js'

export async function renderNetwork(canvas,icons) {
  const renderer=new T.WebGLRenderer({canvas,antialias:true})
  renderer.setClearColor(0xffffff)
  renderer.setSize(1600,1200,false)
  const scene=new T.Scene()
  const camera=new T.OrthographicCamera(-400,400,300,-300,1,3000)
  camera.position.set(0,515,857)
  camera.lookAt(0,0,0)
  const shell=finish(0xbac6e0,0xffffff)
  const seam=finish(0x667ba1,0xc2d1e7)
  const white=finish(0xebf1ff,0xffffff)
  const loader=new T.TextureLoader()
  // Each peer has equal weight. Keep positions in the 800 x 600 SVG coordinate system.
  const tones=[[0x1235eb,0x558aff],[0x008898,0x45cdd9],[0x6735df,0xa688ff]]
  const places=[[400,162],[146,453],[654,453]]
  for(const [i,colors] of tones.entries()) {
    const server=new T.Group()
    const [x,y]=places[i]
    server.position.set(x-400,0,(y-300)/.515)
    server.rotation.y=-.64
    scene.add(server)
    const ink=finish(...colors)
    pool(server,6,-8,3,292,296,colors[0],.29)
    pool(server,-5,-5,0,224,235,0x475886,.48)
    // A pair of porcelain drive bays, inset lights and a floating glass cover.
    for(const y of [17,55]) {
      slab(server,[165,34,165],11,shell,[0,y,0])
      slab(server,[145,8,145],4,seam,[0,y+16,0])
      slab(server,[86,5,3],1.5,seam,[-17,y,81.6])
      for(const x of [48,60]) mesh(server,new T.SphereGeometry(3.4,18,14),ink,x,y,82)
      slab(server,[3,5,61],1.5,ink,[82,y,28])
    }
    slab(server,[160,6,160],3,white,[0,73,0])
    pool(server,0,76.5,0,242,242,colors[0],.48)
    slab(server,[169,19,169],8,finish(...colors,.91,true),[0,95,0],2)
    slab(server,[166,3,166],1.5,finish(0xd2e3ff,0xffffff,.29,true),[0,104,0],3)
    const map=await loader.loadAsync('data:image/svg+xml,'+encodeURIComponent(icons[i]))
    const symbol=mesh(server,new T.PlaneGeometry(88,88),
      new T.MeshBasicMaterial({map,transparent:true,depthWrite:false}),0,106,0,4)
    symbol.rotation.x=-Math.PI/2
  }
  renderer.render(scene,camera)
}
