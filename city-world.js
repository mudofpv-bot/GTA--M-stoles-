// GTA Móstoles: capa de mundo 3D propia basada en edificios y árboles OSM.
// Three.js comparte cámara, framebuffer y profundidad con MapLibre.
export function createCityWorldLayer(map, THREE, maplibregl) {
  const ID="gta-city-world-3d", MAX_BUILDINGS=360, MAX_TREES=140, RADIUS=480;
  let renderer=null, scene=null, camera=null, root=null, dead=false, queued=false, signature="";
  let nativeBuildingsHidden=false;
  const walls=[0xb9a58f,0xa9aaa4,0xc3b49e,0x9ea8a8,0xb8a69b].map(color=>new THREE.MeshStandardMaterial({color,roughness:.95}));
  const roofs=[0x776b5e,0x8c8173,0x6f7473].map(color=>new THREE.MeshStandardMaterial({color,roughness:1}));
  const glass=new THREE.MeshStandardMaterial({color:0x344c5b,roughness:.4,metalness:.1,emissive:0x0b1720,emissiveIntensity:.15});
  const bark=new THREE.MeshStandardMaterial({color:0x66503a,roughness:1});
  const leaves=[0x47724a,0x66834d,0x385f43].map(color=>new THREE.MeshStandardMaterial({color,roughness:1}));
  const num=v=>{const n=parseFloat(String(v??"").replace(",","."));return Number.isFinite(n)?n:0;};
  const polygons=g=>g?.type==="Polygon"?[g.coordinates]:g?.type==="MultiPolygon"?g.coordinates||[]:[];
  const local=(c,o,cos)=>[(c[0]-o.lng)*111320*cos,-(c[1]-o.lat)*111320];
  const sig=f=>{const g=f.geometry?.coordinates;if(!g)return "";let c=g;
    while(Array.isArray(c)&&Array.isArray(c[0])&&Array.isArray(c[0][0]))c=c[0];
    const p=Array.isArray(c[0])?c[0]:c;
    return String(f.id??f.properties?.id??"")+":"+p.slice(0,2).map(v=>Number(v).toFixed(5)).join(",")+":"+(f.properties?.render_height||f.properties?.height||f.properties?.["building:levels"]||"");
  };
  function hideBaseBuildings(){
    if(nativeBuildingsHidden)return;
    for(const l of map.getStyle().layers||[]){
      if(l.id==="mostoles-3d-buildings"||(l.type==="fill-extrusion"&&l["source-layer"]==="building")){
        try{map.setLayoutProperty(l.id,"visibility","none");}catch(_){}
      }
    }
    nativeBuildingsHidden=true;
  }
  function clear(){
    if(!root)return;
    for(const child of [...root.children]){
      root.remove(child);
      child.geometry?.dispose?.();
    }
  }
  function build(){
    if(dead||!map.isStyleLoaded()||!map.getSource("openmaptiles"))return;
    let bs=[],ps=[];
    try{
      bs=map.querySourceFeatures("openmaptiles",{sourceLayer:"building"})||[];
      ps=map.querySourceFeatures("openmaptiles",{sourceLayer:"poi"})||[];
    }catch(e){console.warn("GTA city OSM query",e);return;}
    if(!bs.length)return;
    const c=map.getCenter(),o={lng:c.lng,lat:c.lat},cos=Math.cos(o.lat*Math.PI/180);
    const seen=new Set(),buildings=[];
    for(const f of bs){
      if(buildings.length>=MAX_BUILDINGS)break;
      if(!["Polygon","MultiPolygon"].includes(f.geometry?.type))continue;
      const key=sig(f);if(!key||seen.has(key))continue;seen.add(key);
      const ring=polygons(f.geometry)[0]?.[0];if(!ring||ring.length<4)continue;
      const mid=ring[Math.floor(ring.length/2)],dx=(mid[0]-o.lng)*111320*cos,dy=(mid[1]-o.lat)*111320;
      if(Math.hypot(dx,dy)>RADIUS)continue;
      buildings.push(f);
    }
    const trees=[],treeSeen=new Set();
    for(const f of ps){
      const p=f.properties||{},tag=String(p.subclass||p.class||p.type||"").toLowerCase();
      if(!tag.includes("tree")||f.geometry?.type!=="Point")continue;
      const q=f.geometry.coordinates,k=Number(q[0]).toFixed(5)+","+Number(q[1]).toFixed(5);
      if(treeSeen.has(k))continue;treeSeen.add(k);
      const xy=local(q,o,cos);if(Math.hypot(...xy)<RADIUS)trees.push(xy);
      if(trees.length>=MAX_TREES)break;
    }
    const next=buildings.map(sig).join("|")+"#"+trees.length;
    if(next===signature)return;signature=next;clear();
    const dummy=new THREE.Object3D(),windowMatrices=[];let windows=0;
    const winGeo=new THREE.BoxGeometry(.78,.075,.62);
    for(const f of buildings){
      const p=f.properties||{},h=Math.min(48,Math.max(4.5,num(p.render_height)||num(p.height)||(num(p["building:levels"])||2.6)*3.05));
      const base=Math.min(h-1,Math.max(0,num(p.render_min_height)||num(p.min_height)));
      const levels=Math.min(12,Math.max(1,Math.floor((h-base)/3.1)));
      const code=String(p.class||p.subclass||"house").split("").reduce((a,ch)=>a+ch.charCodeAt(0),0);
      for(const poly of polygons(f.geometry)){
        const ring=poly?.[0];if(!ring||ring.length<4)continue;
        const pts=ring.slice(0,-1).map(q=>local(q,o,cos));if(pts.length<3)continue;
        const shape=new THREE.Shape();shape.moveTo(...pts[0]);for(let i=1;i<pts.length;i++)shape.lineTo(...pts[i]);shape.closePath();
        const geo=new THREE.ExtrudeGeometry(shape,{depth:Math.max(1,h-base),bevelEnabled:false,curveSegments:1});
        geo.translate(0,0,base);geo.rotateX(Math.PI/2);geo.computeVertexNormals();
        const mesh=new THREE.Mesh(geo,[walls[Math.abs(code)%walls.length],roofs[Math.abs(code)%roofs.length]]);
        root.add(mesh);
        const edges=[];
        for(let i=0;i<pts.length;i++){const a=pts[i],b=pts[(i+1)%pts.length],dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);if(len>6)edges.push({a,b,dx,dy,len});}
        edges.sort((a,b)=>b.len-a.len);
        for(const e of edges.slice(0,4)){
          const count=Math.min(7,Math.max(1,Math.floor(e.len/3.7))),angle=Math.atan2(e.dy,e.dx);
          for(let floor=0;floor<levels;floor++)for(let j=0;j<count;j++){
            if(windows>=2800)break;
            const t=(j+.5)/count,z=base+1.35+floor*3.05;if(z>h-.6)continue;
            dummy.position.set(e.a[0]+e.dx*t,e.a[1]+e.dy*t,z);dummy.rotation.set(0,0,angle);dummy.updateMatrix();
            windowMatrices.push(dummy.matrix.clone());windows++;
          }
        }
      }
    }
    if(windowMatrices.length){
      const inst=new THREE.InstancedMesh(winGeo,glass,windowMatrices.length);
      windowMatrices.forEach((m,i)=>inst.setMatrixAt(i,m));inst.instanceMatrix.needsUpdate=true;root.add(inst);
    }else winGeo.dispose();
    if(trees.length){
      const tg=new THREE.CylinderGeometry(.12,.17,2.1,6);tg.rotateX(Math.PI/2);
      const cg=new THREE.ConeGeometry(1.05,3.3,7);cg.rotateX(Math.PI/2);
      const trunks=new THREE.InstancedMesh(tg,bark,trees.length),crowns=leaves.map(m=>new THREE.InstancedMesh(cg,m,trees.length));
      trees.forEach(([x,y],i)=>{
        dummy.position.set(x,y,1.05);dummy.rotation.set(0,0,0);dummy.updateMatrix();trunks.setMatrixAt(i,dummy.matrix);
        dummy.position.set(x,y,3.1);dummy.updateMatrix();crowns[i%3].setMatrixAt(Math.floor(i/3),dummy.matrix);
      });
      trunks.instanceMatrix.needsUpdate=true;root.add(trunks);
      crowns.forEach((m,i)=>{m.count=Math.floor((trees.length+2-i)/3);m.instanceMatrix.needsUpdate=true;root.add(m);});
    }
    const mc=maplibregl.MercatorCoordinate.fromLngLat([o.lng,o.lat],0),s=mc.meterInMercatorCoordinateUnits();
    root.matrix.makeTranslation(mc.x,mc.y,mc.z)
      .multiply(new THREE.Matrix4().makeScale(s,-s,s))
      .multiply(new THREE.Matrix4().makeRotationX(Math.PI/2));
    root.matrixAutoUpdate=false;root.matrixWorldNeedsUpdate=true;
    hideBaseBuildings();map.triggerRepaint();
    console.info("GTA 3D world:",buildings.length,"edificios,",windows,"ventanas,",trees.length,"árboles OSM");
  }
  function queue(){if(queued||dead)return;queued=true;requestAnimationFrame(()=>{queued=false;build();});}
  return {
    id:ID,type:"custom",renderingMode:"3d",
    onAdd(_map,gl){
      scene=new THREE.Scene();root=new THREE.Group();scene.add(root);
      scene.add(new THREE.AmbientLight(0xffffff,1.35));
      const sun=new THREE.DirectionalLight(0xffedda,2.1);sun.position.set(-80,-100,160);scene.add(sun);
      camera=new THREE.Camera();
      renderer=new THREE.WebGLRenderer({canvas:map.getCanvas(),context:gl,antialias:false});renderer.autoClear=false;
      map.on("idle",queue);map.on("moveend",queue);queue();
    },
    render(_gl,args){
      if(!renderer||dead)return;
      camera.projectionMatrix.fromArray(args.defaultProjectionData.mainMatrix);
      renderer.resetState();renderer.render(scene,camera);
    },
    onRemove(){
      dead=true;map.off("idle",queue);map.off("moveend",queue);clear();
      [...walls,...roofs,glass,bark,...leaves].forEach(m=>m.dispose());
      renderer?.dispose();renderer=null;scene=null;root=null;
    },
    refresh:queue
  };
}
