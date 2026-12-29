import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

const vertexShader = `
varying vec3 n;
varying vec3 world;
varying vec2 st;
void main(){
  n = normalMatrix * normal;
  st = uv;
  world = (modelMatrix * vec4(position,1.)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
}`

// A small fixed studio environment avoids downloading HDR maps. Each finish
// responds to the surface normal and the softbox at the top left of the set.
function finish(base,light,opacity=1,glass=false) {
  return new T.ShaderMaterial({
    vertexShader, transparent:opacity<1, depthWrite:opacity===1,
    uniforms:{base:{value:new T.Color(base)}, light:{value:new T.Color(light)}, alpha:{value:opacity},glass:{value:glass}},
    fragmentShader:`
    varying vec3 n;
    varying vec3 world;
    uniform vec3 base,light;
    uniform bool glass;
    uniform float alpha;
    void main(){
      vec3 N = normalize(n);
      float incidence = dot(N, normalize(vec3(-.32,.92,.12)));
      float soft = smoothstep(-.75,1.,incidence);
      float gloss = pow(max(0.,dot(N,normalize(vec3(.35,.85,.45)))),6.);
      float rim = pow(1.-abs(N.z),3.);
      float side = .5+.5*sin(world.x*.025-world.z*.012+world.y*.014);
      float bounce = pow(max(0.,dot(N,normalize(vec3(-.79,.12,.6)))),6.);
      float contact = 1.-smoothstep(0.,38.,world.y);
      vec3 color = mix(base,light,soft*.89+.08*side);
      color += (glass ? .19:.055)*rim + gloss*(glass ? .038:.09);
      color *= 1.-.11*contact;
      if(glass) {
        color += vec3(.035,.04,.065)*side;
        color *= .96+.055*sin(world.x*.031+world.z*.005);
        if(base.b - base.r > .65) color += smoothstep(0.,156.,world.y)*vec3(.048,.060,.06);
      } else {
        color += vec3(.028,.03,.058)*bounce + .03*rim;
      }
      gl_FragColor = vec4(color,alpha+(1.-alpha)*rim*.58);
      #include <colorspace_fragment>
    }`
  })
}

function mesh(parent,geometry,material,x,y,z,order=0) {
  const item=new T.Mesh(geometry,material)
  item.position.set(x,y,z)
  item.renderOrder=order
  parent.add(item)
  return item
}
function slab(parent,size,radius,material,xyz,order=0) {
  return mesh(parent,new RoundedBoxGeometry(...size,4,radius),material,...xyz,order)
}

// Analytic contact and cast shadows on the studio floor. Using one-sided
// transparent receivers lets the room remain legible on a phone-sized GPU.
function pool(parent,x,y,z,w,d,color,alpha,order=1) {
  const material=new T.ShaderMaterial({
    vertexShader, transparent:true,depthWrite:false,
    uniforms:{tint:{value:new T.Color(color)},strength:{value:alpha}},
    fragmentShader:`
      varying vec2 st;
      uniform vec3 tint;
      uniform float strength;
      void main(){
        vec2 p=st*2.-1.;
        float density=max(0.,exp(-4.8*dot(p,p))-.0083);
        gl_FragColor=vec4(tint,strength*density);
        #include <colorspace_fragment>
      }`
  })
  const m=mesh(parent,new T.PlaneGeometry(w,d),material,x,y,z,order)
  m.rotation.x=-Math.PI/2
  return m
}

function dashed(parent,a,b,material) {
  const line=new T.Line(new T.BufferGeometry().setFromPoints([a,b]),material)
  line.computeLineDistances()
  parent.add(line)
  return line
}

function architecture(scene,blue=finish(0x133aff,0x8caeff,.73,true)) {
  const frosted=finish(0xa1b1fa,0xe3e8ff,.76,true)
  const wall=finish(0xbec5ec,0xedf2ff,.085,true)
  const edge=new T.LineBasicMaterial({color:0x7d89be,opacity:.52,transparent:true})
  const guide=new T.LineDashedMaterial({color:0x8d95af,dashSize:6,gapSize:6,transparent:true,opacity:.78})
  slab(scene,[402,17,402],4,finish(0xbdc5e5,0xffffff),[0,-8.5,0])
  pool(scene,0,-29,5,800,794,0x829ded,.36)
  pool(scene,20,-20,15,630,590,0x526398,.44)
  pool(scene,209,-24,5,282,610,0x6585ff,.54)
  pool(scene,190,1,0,166,516,0x9cb3ff,.33)
  pool(scene,45,1,190,560,158,0xb1bcf2,.25)
  const height=260
  const walls=new T.Group()
  scene.add(walls)
  const outlines=new T.Group()
  scene.add(outlines)
  for(const dir of [-1,1]){
    for(const side of [true,false]){
      const point=new T.Vector3(dir*200,0,side?200:-200)
      if(dir !== (side ? 1 : -1)) dashed(outlines,point,point.clone().setY(210),guide)
      // Keep the viewer-facing faces open to see the occupants.
      if(dir>0) continue
      const panel=slab(walls,side?[3,height,400]:[400,height,3],1,wall,side?[-200,height/2,0]:[0,height/2,-200],2)
      const edges=new T.LineSegments(new T.EdgesGeometry(new T.PlaneGeometry(400,height)),edge)
      edges.rotation.y=side?Math.PI/2:0
      edges.position.copy(panel.position)
      edges.renderOrder=6
      walls.add(edges)
    }
  }
  // A real arch leaves a clear opening. A matching door slides behind it.
  const front=new T.Group()
  front.rotation.y=Math.PI/2
  front.position.x=201
  scene.add(front)
  const shape=new T.Shape()
  shape.moveTo(-198,-11)
  shape.lineTo(-53,-11)
  shape.lineTo(-53,71)
  shape.absarc(0,71,53,Math.PI,0,true)
  shape.lineTo(53,-11)
  shape.lineTo(198,-11)
  shape.lineTo(198,145)
  shape.lineTo(-198,145)
  shape.closePath()
  const geometry=new T.ExtrudeGeometry(shape,{depth:6,bevelThickness:2,bevelSize:2,bevelSegments:4,curveSegments:32})
  mesh(front,geometry,blue,0,0,-5,8)
  const fill=new T.Shape()
  fill.moveTo(-52,0)
  fill.lineTo(-52,83)
  fill.absarc(0,83,52,Math.PI,0,true)
  fill.lineTo(52,0)
  fill.closePath()
  const door=mesh(front,new T.ExtrudeGeometry(fill,{depth:5,bevelSize:1,bevelThickness:1,curveSegments:32}),blue,0,-12,-5,7)
  const roof=slab(scene,[407,16,407],7,frosted,[0,436,0],9)
  const lip=slab(scene,[403,3,403],1.4,finish(0x97aeff,0xe5eaff,.42,true),[0,428,0],8)
  return {front,door,roof,lip,outlines,height,walls}
}

export { finish, mesh, slab, pool, architecture }
