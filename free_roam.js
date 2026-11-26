import * as T from 'three';
import { readCity, readHDR } from './asset_transport.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {DRACOLoader} from 'three/addons/loaders/DRACOLoader.js';
import {HDRLoader} from 'three/addons/loaders/HDRLoader.js';
import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js';
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js';
import {UnrealBloomPass} from 'three/addons/postprocessing/UnrealBloomPass.js';
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js';

const canvas=document.querySelector('#city'),message=document.querySelector('#status'),meter=document.querySelector('#meter'),select=document.querySelector('#station');
const world=p=>new T.Vector3(p[0],p[2],-p[1]);
const sites=[
 ['外滩观景台',[-457,-221,7],[435,345,140]],
 ['陆家嘴三件套',[494,43,10],[754,77,264]],
 ['中山东一路',[-770.38,242.97,5.55],[-795,425,23]],
 ['黄浦江低空',[-416,384,34],[158,464,117]],
 ['航拍高空',[-390,-970,740],[255,345,69]]
];
let renderer,camera,scene,composer,reflectCam,reflection,reflectMatrix,waterUniforms,waterY=0,waterClipPlane,mirrorDirty=true;
let speed=45,yaw=0,pitch=0,drag=false,ready=false,frameCount=0,ratio=Math.min(1.25,devicePixelRatio),lastCull=0;
let monitorAt=0,history=[],lastT=0,lastCamSig='';
const origin=new T.Vector3(),direction=new T.Vector3(),right=new T.Vector3(),up=new T.Vector3(0,1,0);
const velocity=new T.Vector3(),intent=new T.Vector3(),held=new Set(),parts=[],waterMeshes=[],groups=[],matCache=new Map(),texCache=new Map(),spatial=[];
const perf={ready:false,frames:0,triangles:0,calls:0,fps:0,station:0};window.shanghaiFlight=perf;
const facadeAtlases=new Set(['office','hotel','residential','brick','gold','champagne','Citi_Media_Facade']);
const facadeFilters=new WeakSet(),detailBounds=[],detailCamera=new T.Vector3();
const facadeFocal={value:1};
let samples=0,railMaterial,lineMaterial;
// Keep the city colour multisampled. Composite the single-sample bloom pyramid in
// the AgX display pass, avoiding a second full-resolution multisample resolve.
class CityBloom extends UnrealBloomPass{
 setSize(w,h){super.setSize(Math.ceil(w*.76),Math.ceil(h*.76));}
 render(r,unused,sceneColour){
  const oldClear=r.autoClear,alpha=r.getClearAlpha();r.getClearColor(this._oldClearColor);
  const draw=(mat,target)=>{this._fsQuad.material=mat;r.setRenderTarget(target);r.clear();this._fsQuad.render(r);};
  r.autoClear=false;r.setClearColor(this.clearColor,0);
  try{
   this.highPassUniforms.tDiffuse.value=sceneColour.texture;this.highPassUniforms.luminosityThreshold.value=this.threshold;
   draw(this.materialHighPassFilter,this.renderTargetBright);let source=this.renderTargetBright;
   for(let i=0;i<this.nMips;i++){
    const blur=this.separableBlurMaterials[i],x=this.renderTargetsHorizontal[i],y=this.renderTargetsVertical[i];
    blur.uniforms.colorTexture.value=source.texture;blur.uniforms.direction.value=UnrealBloomPass.BlurDirectionX;draw(blur,x);
    blur.uniforms.colorTexture.value=x.texture;blur.uniforms.direction.value=UnrealBloomPass.BlurDirectionY;draw(blur,y);source=y;
   }
   const u=this.compositeMaterial.uniforms;u.bloomStrength.value=this.strength;u.bloomRadius.value=this.radius;u.bloomTintColors.value=this.bloomTintColors;
   draw(this.compositeMaterial,this.renderTargetsHorizontal[0]);
  }finally{r.setClearColor(this._oldClearColor,alpha);r.autoClear=oldClear;}
 }
}
function opticalLine(source){
 if(lineMaterial)return lineMaterial;
 const m=source.clone();m.name='AA_Architectural_Lens';resource(m);m.envMapIntensity=.58;
 m.onBeforeCompile=sh=>{
  sh.uniforms.shFacadeFocal=facadeFocal;
  sh.vertexShader='uniform float shFacadeFocal;\nvarying float shFlux;\n'+sh.vertexShader.replace('#include <project_vertex>',
   '#include <project_vertex>\nfloat shRadius=.14;\nfloat shSpread=clamp(.54*max(1.,-mvPosition.z)/shFacadeFocal-shRadius,0.,.63);\nmvPosition.xy+=normalize(transformedNormal).xy*shSpread;\ngl_Position=projectionMatrix*mvPosition;\nshFlux=shRadius/(shRadius+shSpread);');
  sh.fragmentShader='varying float shFlux;\n'+sh.fragmentShader.replace('#include <emissivemap_fragment>','#include <emissivemap_fragment>\ntotalEmissiveRadiance*=shFlux;');
 };
 m.customProgramCacheKey=()=>'Shanghai screened strip luminance 3';lineMaterial=m;return m;
}
function supportedSamples(gl){
 const colour=Array.from(gl.getInternalformatParameter(gl.RENDERBUFFER,gl.RGBA16F,gl.SAMPLES));
 const depth=Array.from(gl.getInternalformatParameter(gl.RENDERBUFFER,gl.DEPTH_COMPONENT24,gl.SAMPLES));
 return Math.max(0,...colour.filter(s=>s<=4&&s<=renderer.capabilities.maxSamples&&depth.includes(s)));
}
function applyFacadeLight(m,fine){
 const rail=m.name==='AA_Facade_Rail';
 const glossyFloor=rail ? .48 : m.name.endsWith('_Stone') ? .59 : .52;
 m.roughness=Math.max(m.roughness,glossyFloor);m.envMapIntensity=rail ? .60 : .52;
 if(fine){
  m.alphaToCoverage=samples>=2;
  if(!m.alphaToCoverage){m.transparent=true;m.depthWrite=false;}
 }
 m.onBeforeCompile=sh=>{
  sh.fragmentShader=sh.fragmentShader.replace('#include <normal_fragment_maps>',
   '#include <normal_fragment_maps>\nvec3 shNx=dFdx(normal),shNy=dFdy(normal);\nroughnessFactor=clamp(sqrt(max(roughnessFactor*roughnessFactor,'+(glossyFloor*glossyFloor).toFixed(4)+')+min(.14,.35*max(dot(shNx,shNx),dot(shNy,shNy)))),0.,1.);');
  if(!fine)return;
  sh.uniforms.shFacadeFocal=facadeFocal;
  sh.fragmentShader='uniform float shFacadeFocal;\n'+sh.fragmentShader.replace('#include <clipping_planes_fragment>',
   '#include <clipping_planes_fragment>\nfloat shRange=length(vViewPosition);if(shRange>=900.)discard;\nfloat shWidth=.24*shFacadeFocal/max(1.,vViewPosition.z);\nfloat shCoverage=(1.-smoothstep(450.,900.,shRange))*mix(1.,smoothstep(.12,.82,shWidth),smoothstep(300.,580.,shRange));')
   .replace('#include <opaque_fragment>','#include <opaque_fragment>\ngl_FragColor.a*=shCoverage;');
 };
 m.customProgramCacheKey=()=>m.name+' facade optics 3';
}
function filterFacadeImage(m){
 for(const k of ['map','emissiveMap']){
  const t=m[k];if(!t||facadeFilters.has(t))continue;
  t.generateMipmaps=true;t.minFilter=T.LinearMipmapLinearFilter;t.magFilter=T.LinearFilter;
  t.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());t.needsUpdate=true;facadeFilters.add(t);
 }
 if(m.name==='Citi_Media_Facade'){
  m.polygonOffset=true;m.polygonOffsetFactor=-1;m.polygonOffsetUnits=-1;m.roughness=.38;m.envMapIntensity=.65;
 }
 // Broaden only minified atlas footprints, preserving legibility at street distance.
 m.onBeforeCompile=sh=>{
  for(const [chunk,sampler,uv,scale] of [['map_fragment','map','vMapUv',1.30],['emissivemap_fragment','emissiveMap','vEmissiveMapUv',1.48]]){
   const sample='texture2D( '+sampler+', '+uv+' )';
   const term='max(length(dFdx('+uv+')*vec2(textureSize('+sampler+',0))),length(dFdy('+uv+')*vec2(textureSize('+sampler+',0))))';
   const size='mix(1.,'+scale.toFixed(2)+',smoothstep(.7,2.8,'+term+'))';
   const grad='textureGrad('+sampler+','+uv+',dFdx('+uv+')*'+size+',dFdy('+uv+')*'+size+')';
   sh.fragmentShader=sh.fragmentShader.replace('#include <'+chunk+'>',T.ShaderChunk[chunk].replace(sample,grad));
  }
 };
 m.customProgramCacheKey=()=>'Shanghai facade footprints 3';
}
function resize(){if(!renderer)return;renderer.setPixelRatio(ratio);renderer.setSize(innerWidth,innerHeight,false);composer.setPixelRatio(ratio);composer.setSize(innerWidth,innerHeight);camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();facadeFocal.value=renderer.domElement.height/(2*Math.tan(T.MathUtils.degToRad(camera.fov*.5)));mirrorDirty=true;}
function look(){
 const nextNear=T.MathUtils.clamp(camera.position.y*.014,.55,16.);
 if(Math.abs(camera.near-nextNear)>.05){camera.near=nextNear;camera.updateProjectionMatrix();}
 direction.set(Math.cos(pitch)*Math.cos(yaw),Math.sin(pitch),Math.cos(pitch)*Math.sin(yaw));
 camera.lookAt(origin.copy(camera.position).add(direction));camera.updateMatrixWorld();
}
function teleport(i){const s=sites[i];camera.position.copy(world(s[1]));const d=world(s[2]).sub(camera.position).normalize();yaw=Math.atan2(d.z,d.x);pitch=Math.asin(d.y);look();select.value=i;document.querySelector('#place').textContent=s[0];speed=[24,27,7,28,105][i];velocity.set(0,0,0);perf.station=i;lastCull=-100;frameCount=0;mirrorDirty=true;}
function resource(m){
 if(matCache.has(m.name))return matCache.get(m.name);
 for(const k of ['map','emissiveMap','normalMap','roughnessMap','metalnessMap']){
  const tex=m[k];if(!tex)continue;
  const name=(tex.source?.data?.currentSrc||tex.source?.data?.src||tex.name)+'|'+tex.colorSpace+'|'+tex.flipY;
  if(name.length>9&&texCache.has(name))m[k]=texCache.get(name);else texCache.set(name,tex);
  if(!facadeFilters.has(m[k]))m[k].anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());
 }
 m.envMapIntensity=.78;matCache.set(m.name,m);
 if(facadeAtlases.has(m.name))filterFacadeImage(m);
 if(m.name.startsWith('AA_Mullion_')||m.name==='AA_Facade_Rail')applyFacadeLight(m,m.name.startsWith('AA_Mullion_'));
 if(m.name==='Huangpu_Water')addRiver(m);
 return m;
}
function addRiver(m){
 m.roughness=.14;m.metalness=.18;
 m.polygonOffset=true;m.polygonOffsetFactor=-2;m.polygonOffsetUnits=-2;
 m.onBeforeCompile=(sh)=>{
  Object.assign(sh.uniforms,waterUniforms);
  sh.vertexShader='varying vec3 shWorld;\n'+sh.vertexShader.replace('#include <worldpos_vertex>','#include <worldpos_vertex>\nshWorld=(modelMatrix*vec4(transformed,1.)).xyz;');
  sh.fragmentShader='varying vec3 shWorld;uniform sampler2D shReflection;uniform mat4 shMirror;uniform float shTime;\n'+sh.fragmentShader.replace('#include <opaque_fragment>',`
   float camDist=length(cameraPosition-shWorld);
   float distFade=1./(1.+camDist*.0025);
   vec2 s=shWorld.xz;float t=mod(shTime,628.31853);
   vec2 slope=vec2(sin(mod(dot(s,vec2(.095,.034))+t*.42,6.2831853))+.25*sin(mod(dot(s,vec2(.28,-.21))-t*.78,6.2831853)),
                    sin(mod(dot(s,vec2(.052,-.108))-t*.48,6.2831853))+.25*sin(mod(dot(s,vec2(-.24,.34))+t*.70,6.2831853)));
   vec4 mirrorClip=shMirror*vec4(shWorld,1.);vec2 mUV=mirrorClip.xy/max(.001,mirrorClip.w)*.5+.5;
   float grazing=pow(1.-abs(normalize(cameraPosition-shWorld).y),3.6);
   float edges=smoothstep(.0,.065,min(min(mUV.x,1.-mUV.x),min(mUV.y,1.-mUV.y)));
   vec3 reflected=texture2D(shReflection,clamp(mUV+slope*vec2(.0011,.0030)*distFade,.004,.996)).rgb;
   outgoingLight=mix(outgoingLight,reflected,edges*(.20+.54*grazing));
   #include <opaque_fragment>`);
 };
 m.customProgramCacheKey=()=>'Shanghai river planar 2';
}
function registerInstancing(obj){
 if(!obj.isInstancedMesh||obj.count<12)return;
 const original=new Float32Array(obj.instanceMatrix.array),cells=new Map(),m=new T.Matrix4(),p=new T.Vector3();
 obj.updateWorldMatrix(true,false);
 for(let i=0;i<obj.count;i++){
  m.fromArray(original,i*16);p.setFromMatrixPosition(m).applyMatrix4(obj.matrixWorld);
  const x=Math.floor(p.x/170),z=Math.floor(p.z/170),h=Math.floor(p.y/100),id=x+'/'+z+'/'+h;
  let cell=cells.get(id);if(!cell){cell={sphere:new T.Sphere(new T.Vector3((x+.5)*170,(h+.5)*100,(z+.5)*170),153),ids:[]};cells.set(id,cell);}cell.ids.push(i);
 }
 obj.computeBoundingSphere();obj.instanceMatrix=obj.instanceMatrix.clone();obj.instanceMatrix.setUsage(T.DynamicDrawUsage);
 spatial.push({obj,original,cells:[...cells.values()],far:/beacon|fleet|cruise|wake/i.test(obj.name)?7200:1700});
}
const frustum=new T.Frustum(),vp=new T.Matrix4();
function cull(t){
 if(t-lastCull<.24)return;lastCull=t;camera.updateMatrixWorld();vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);frustum.setFromProjectionMatrix(vp);
 detailCamera.copy(camera.position);
 for(const item of detailBounds)item.obj.visible=item.box.distanceToPoint(detailCamera)<1060;
 for(const batch of spatial){
  const {obj,original,cells,far}=batch;let j=0;const out=obj.instanceMatrix.array;
  for(const cell of cells){if(!frustum.intersectsSphere(cell.sphere)||cell.sphere.center.distanceTo(camera.position)>far+cell.sphere.radius+camera.position.y*.6)continue;
   for(const k of cell.ids){out.set(original.subarray(k*16,k*16+16),j*16);j++;}}
  obj.count=j;obj.instanceMatrix.clearUpdateRanges();if(j)obj.instanceMatrix.addUpdateRange(0,j*16);obj.instanceMatrix.needsUpdate=true;
 }
}
function mirror(){
 if(!waterMeshes.length||camera.position.y<=waterY+.35)return;
 reflectCam.copy(camera);
 reflectCam.near=Math.max(camera.near,1.);reflectCam.updateProjectionMatrix();
 const p=reflectCam.position;p.y=2*waterY-camera.position.y;
 const at=origin.copy(camera.position).add(direction);at.y=2*waterY-at.y;
 reflectCam.up.set(0,-1,0);reflectCam.lookAt(at);reflectCam.updateMatrixWorld();
 reflectMatrix.multiplyMatrices(reflectCam.projectionMatrix,reflectCam.matrixWorldInverse);
 const old=groups.map(g=>g.obj.visible);groups.forEach(g=>{g.obj.visible=['architecture','lighting','municipal'].includes(g.kind)||/district_river|light_lines/.test(g.file);});
 for(const w of waterMeshes)w.visible=false;
 renderer.clippingPlanes=[waterClipPlane];
 renderer.setRenderTarget(reflection);renderer.clear();renderer.render(scene,reflectCam);renderer.setRenderTarget(null);
 renderer.clippingPlanes=[];
 groups.forEach((g,i)=>g.obj.visible=old[i]);for(const w of waterMeshes)w.visible=true;
 mirrorDirty=false;
}
function tick(ms){
 requestAnimationFrame(tick);const t=ms*.001,elapsed=lastT?t-lastT:1/60,dt=Math.max(.001,Math.min(.07,elapsed));lastT=t;
 right.crossVectors(direction,up).normalize();intent.set(0,0,0);
 if(held.has('KeyW'))intent.add(direction);if(held.has('KeyS'))intent.sub(direction);if(held.has('KeyD'))intent.add(right);if(held.has('KeyA'))intent.sub(right);
 if(held.has('KeyE'))intent.y+=1;if(held.has('KeyQ'))intent.y-=1;
 intent.normalize().multiplyScalar(speed*(held.has('ShiftLeft')?2:1));velocity.lerp(intent,1-Math.exp(-dt*8));camera.position.addScaledVector(velocity,dt);
 camera.position.y=T.MathUtils.clamp(camera.position.y,1.1,3600);camera.position.x=T.MathUtils.clamp(camera.position.x,-11600,11600);camera.position.z=T.MathUtils.clamp(camera.position.z,-11600,11600);
 look();cull(t);waterUniforms.shTime.value=t;
 const camSig=camera.position.x.toFixed(3)+'|'+camera.position.y.toFixed(3)+'|'+camera.position.z.toFixed(3)+'|'+yaw.toFixed(5)+'|'+pitch.toFixed(5);
 if(mirrorDirty||camSig!==lastCamSig){lastCamSig=camSig;mirror();}
 renderer.info.reset();composer.render();perf.triangles=renderer.info.render.triangles;perf.calls=renderer.info.render.calls;perf.frames++;frameCount++;
 if(ready&&elapsed<1.5)history.push(elapsed);if(history.length>150)history.shift();
 if(t-monitorAt>.75){monitorAt=t;const fps=history.length/(history.reduce((a,b)=>a+b,0)||1);perf.fps=Math.round(fps);perf.position=camera.position.toArray();perf.speed=speed;perf.yaw=yaw;perf.pitch=pitch;
 meter.textContent=Math.round(camera.position.y)+' m 高度　'+Math.round(speed)+' m/s　'+perf.fps+' fps';
 if(ready&&history.length>32&&fps<31&&ratio>.65){ratio=Math.max(.65,ratio-.10);resize();history=[];}
 }
}
function controls(){
 for(const [i,s] of sites.entries()){const o=document.createElement('option');o.value=i;o.textContent=s[0];select.append(o);}select.onchange=()=>{teleport(Number(select.value));canvas.focus({preventScroll:true});};
 const keys=['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE','ShiftLeft'];
 window.addEventListener('keydown',e=>{if(keys.includes(e.code)&&!['INPUT','SELECT'].includes(e.target.tagName)){e.preventDefault();held.add(e.code);}});
 window.addEventListener('keyup',e=>held.delete(e.code));window.addEventListener('blur',()=>{held.clear();drag=false;});
 canvas.onpointerdown=e=>{canvas.focus();canvas.setPointerCapture(e.pointerId);drag=true;};canvas.onpointerup=canvas.onpointercancel=()=>{drag=false;};
 window.addEventListener('pointermove',e=>{if(!drag&&document.pointerLockElement!==canvas)return;yaw+=e.movementX*.0023;pitch=T.MathUtils.clamp(pitch-e.movementY*.0023,-1.55,1.55);});
 canvas.addEventListener('wheel',e=>{e.preventDefault();speed=T.MathUtils.clamp(speed*Math.exp(-e.deltaY*.0019),.8,520);},{passive:false});
 document.querySelector('#lock').onclick=async()=>{try{await canvas.requestPointerLock();}catch{message.textContent='可直接拖动环视';setTimeout(()=>message.textContent='',1900);}};
 document.querySelector('#full').onclick=()=>document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen();
 for(const b of document.querySelectorAll('.touch button')){b.onpointerdown=e=>{b.setPointerCapture(e.pointerId);held.add(b.dataset.key);};b.onpointerup=b.onpointercancel=()=>held.delete(b.dataset.key);}
 addEventListener('resize',resize);
}
async function boot(){
 T.Cache.enabled=true;renderer=new T.WebGLRenderer({canvas,antialias:false,alpha:false,powerPreference:'high-performance'});renderer.info.autoReset=false;
 renderer.toneMapping=T.AgXToneMapping;renderer.toneMappingExposure=1.12;
 scene=new T.Scene();scene.background=new T.Color(0x2b394d);scene.fog=new T.FogExp2(0x405069,.000108);
 camera=new T.PerspectiveCamera(57,1,.55,28000);reflectCam=new T.PerspectiveCamera();reflectMatrix=new T.Matrix4();waterClipPlane=new T.Plane(new T.Vector3(0,1,0),.08);
 reflection=new T.WebGLRenderTarget(640,360,{type:T.HalfFloatType,depthBuffer:true,minFilter:T.LinearFilter,magFilter:T.LinearFilter});waterUniforms={shTime:{value:0},shReflection:{value:reflection.texture},shMirror:{value:reflectMatrix}};
 scene.add(new T.HemisphereLight(0x99adc8,0x595048,.28));const fill=new T.DirectionalLight(0xdec5b9,.20);fill.position.set(-1,.52,.12);scene.add(fill);
 samples=supportedSamples(renderer.getContext());
 const hdrTarget=new T.WebGLRenderTarget(innerWidth,innerHeight,{type:T.HalfFloatType,samples,depthBuffer:true,stencilBuffer:false,resolveDepthBuffer:false});
 composer=new EffectComposer(renderer,hdrTarget);composer.addPass(new RenderPass(scene,camera));
 const bloom=new CityBloom(new T.Vector2(innerWidth,innerHeight),.13,.30,1.00);composer.addPass(bloom);
 const display=new OutputPass();display.needsSwap=false;
 display.uniforms.shBloom={value:bloom.renderTargetsHorizontal[0].texture};
 display.material.fragmentShader=display.material.fragmentShader.replace('uniform sampler2D tDiffuse;','uniform sampler2D tDiffuse;\nuniform sampler2D shBloom;')
  .replace('gl_FragColor = texture2D( tDiffuse, vUv );','gl_FragColor = texture2D( tDiffuse, vUv );\ngl_FragColor.rgb += texture2D(shBloom,vUv).rgb;');
 composer.addPass(display);controls();resize();teleport(0);
 if(location.protocol==='file:')throw Error('请通过本地 HTTP 服务或 GitHub Pages 打开。');
 const resp=await fetch(new URL('assets/city.json',import.meta.url),{cache:'no-cache'});
 if(!resp.ok)throw Error('城市资产目录读取失败');const manifest=await resp.json();
 const hdr=new HDRLoader();
 const [sky,ibl]=await Promise.all([readHDR(hdr,manifest.environment.sky),readHDR(hdr,manifest.environment.light)]);
 sky.mapping=ibl.mapping=T.EquirectangularReflectionMapping;scene.background=sky;scene.environment=ibl;scene.backgroundIntensity=.73;scene.environmentIntensity=.80;
 const loader=new GLTFLoader(),draco=new DRACOLoader();draco.setDecoderPath('vendor/examples/jsm/libs/draco/gltf/');loader.setDRACOLoader(draco);
 let next=0,done=0;
 async function load(){while(next<manifest.chunks.length){
  const c=manifest.chunks[next++];const gltf=await readCity(loader,c.packet);
  const group=gltf.scene;scene.add(group);group.updateWorldMatrix(true,true);
  group.traverse(o=>{if(!o.isMesh)return;
   const rail=/ScrollworkBay|CastNewel/i.test(o.name+' '+(o.parent?.name||''));
   const towerLine=c.file==='light_lines.glb'&&/Shanghai_Tower|Jin_Mao|SWFC|IFC_North|IFC_South/.test(o.name+' '+(o.parent?.name||''));
   const mapped=m=>{if(towerLine&&m.name==='Surface')return opticalLine(m);
    if(!rail||m.name!=='Surface')return resource(m);if(!railMaterial){railMaterial=m.clone();railMaterial.name='AA_Facade_Rail';resource(railMaterial);}return railMaterial;};
   const mats=Array.isArray(o.material)?o.material.map(mapped):[mapped(o.material)];o.material=mats.length===1?mats[0]:mats;
   if(mats.every(m=>m.name.startsWith('AA_Mullion_'))){
    o.geometry.computeBoundingBox();detailBounds.push({obj:o,box:o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld)});
   }
   if(mats.some(m=>m.name==='Huangpu_Water'))waterMeshes.push(o);registerInstancing(o);});groups.push({obj:group,kind:c.kind,file:c.file});done++;message.textContent='载入城市　'+done+' / '+manifest.chunks.length;
 }}
 await Promise.all([load(),load(),load()]);draco.dispose();
 if(waterMeshes.length){const wb=new T.Box3();for(const w of waterMeshes)wb.expandByObject(w);waterY=(wb.min.y+wb.max.y)*.5;waterClipPlane.constant=-waterY+.08;}
 mirrorDirty=true;ready=true;perf.ready=true;perf.chunks=groups.length;message.textContent='';requestAnimationFrame(tick);
}
boot().catch(e=>{message.textContent=e.message;console.error(e);});
