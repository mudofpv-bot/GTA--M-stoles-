const start = { lng: -3.8647, lat: 40.3226 };
const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [start.lng, start.lat],
  zoom: 15.1,
  pitch: 62,
  bearing: 0,
  antialias: true,
  maxPitch: 85
});
map.addControl(new maplibregl.NavigationControl({visualizePitch:true}), 'top-right');

let position = {...start};
let heading = 0;
let speed = 0;
let cameraMode = 0;
const keys = new Set();
const speedEl = document.getElementById('speed');
const notice = document.getElementById('notice');
const carEl = document.createElement('div');
carEl.className = 'car-marker';
const car = new maplibregl.Marker({element:carEl, rotationAlignment:'map', pitchAlignment:'map'})
  .setLngLat([position.lng,position.lat]).addTo(map);

function add3DBuildings(){
  const style = map.getStyle();
  if (!map.getSource('openmaptiles')) return;
  if (map.getLayer('mostoles-3d-buildings')) return;
  const labelLayer = style.layers.find(l => l.type === 'symbol' && l.layout && l.layout['text-field']);
  map.addLayer({
    id:'mostoles-3d-buildings',
    source:'openmaptiles',
    'source-layer':'building',
    type:'fill-extrusion',
    minzoom:13,
    paint:{
      'fill-extrusion-color':['case',['boolean',['feature-state','highlight'],false],'#b9e34b','#a9b5bd'],
      'fill-extrusion-height':['coalesce',['get','render_height'],['*',['coalesce',['get','building:levels'],2],3],6],
      'fill-extrusion-base':['coalesce',['get','render_min_height'],0],
      'fill-extrusion-opacity':0.88
    }
  }, labelLayer ? labelLayer.id : undefined);
}
map.on('load',()=>{
  add3DBuildings();
  notice.textContent='Mapa 3D listo · Datos cartográficos de OpenStreetMap';
  setTimeout(()=>notice.style.display='none',4500);
  map.setMaxBounds([[-3.96,40.285],[-3.79,40.365]]);
  map.easeTo({center:[position.lng,position.lat],zoom:15.5,pitch:62,duration:1200});
});
map.on('styledata',()=>{ if(map.isStyleLoaded()) add3DBuildings(); });

function updateCamera(){
  car.setLngLat([position.lng,position.lat]);
  car.setRotation(heading);
  const targetZoom = cameraMode===0 ? 17.1 : 18.8;
  const targetPitch = cameraMode===0 ? 65 : 82;
  map.jumpTo({center:[position.lng,position.lat],bearing:cameraMode===0?0:heading,pitch:targetPitch,zoom:targetZoom});
  carEl.style.display = cameraMode===0 ? 'block' : 'none';
}
function move(dt){
  const forward = keys.has('ArrowUp')||keys.has('KeyW');
  const backward = keys.has('ArrowDown')||keys.has('KeyS');
  const left = keys.has('ArrowLeft')||keys.has('KeyA');
  const right = keys.has('ArrowRight')||keys.has('KeyD');
  const braking = keys.has('Space');
  if(left) heading -= 95*dt*(Math.max(0.35,Math.abs(speed)/8));
  if(right) heading += 95*dt*(Math.max(0.35,Math.abs(speed)/8));
  if(forward) speed = Math.min(42,speed+18*dt);
  else if(backward) speed = Math.max(-12,speed-15*dt);
  else speed *= Math.pow(0.18,dt);
  if(braking) speed *= Math.pow(0.001,dt);
  const rad = heading*Math.PI/180;
  const metres = speed*dt;
  const latStep = (Math.cos(rad)*metres)/111320;
  const lngStep = (Math.sin(rad)*metres)/(111320*Math.cos(position.lat*Math.PI/180));
  position.lat += latStep;
  position.lng += lngStep;
  position.lat = Math.max(40.285,Math.min(40.365,position.lat));
  position.lng = Math.max(-3.96,Math.min(-3.79,position.lng));
  speedEl.textContent = Math.round(Math.abs(speed)*3.6);
  updateCamera();
}
let last = performance.now();
function frame(now){const dt=Math.min((now-last)/1000,0.05);last=now;move(dt);requestAnimationFrame(frame)}
requestAnimationFrame(frame);
window.addEventListener('keydown',e=>{if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'].includes(e.code))e.preventDefault();keys.add(e.code)});
window.addEventListener('keyup',e=>keys.delete(e.code));
window.addEventListener('blur',()=>keys.clear());
document.querySelectorAll('[data-key]').forEach(btn=>{
  const key=btn.dataset.key;
  const down=e=>{e.preventDefault();keys.add(key)};
  const up=e=>{e.preventDefault();keys.delete(key)};
  btn.addEventListener('pointerdown',down);
  ['pointerup','pointercancel','pointerleave'].forEach(ev=>btn.addEventListener(ev,up));
});
document.getElementById('cameraBtn').addEventListener('click',()=>{
  cameraMode=1-cameraMode;
  document.getElementById('cameraBtn').textContent=cameraMode===0?'CÁMARA: TERCERA PERSONA':'CÁMARA: PRIMERA PERSONA';
  updateCamera();
});
