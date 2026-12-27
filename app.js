import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.179.1/build/three.module.js";
import { GLTFLoader } from "https://cdn.jsdelivr.net/npm/three@0.179.1/examples/jsm/loaders/GLTFLoader.js";

// Punto fijo de salida en Calle Simón Hernández, basado en el registro OSM way/28682405.
const start = { lng: -3.85091, lat: 40.31747 };
const MODEL_URL = "./Honda_Prelude_Autoescuela_Buendia_M-9419-XY.glb";

const map = new maplibregl.Map({
  container: "map",
  style: "https://tiles.openfreemap.org/styles/liberty",
  center: [start.lng, start.lat],
  zoom: 15.1,
  pitch: 62,
  bearing: 0,
  antialias: false,
  // En móviles de alta densidad, dibujar a DPR 3 multiplica por nueve
  // los píxeles frente a DPR 1.5. Limitamos resolución interna para ganar FPS.
  pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5),
  fadeDuration: 0,
  crossSourceCollisions: false,
  renderWorldCopies: false,
  maxTileCacheSize: 24,
  maxPitch: 85,
});
const minimap = new maplibregl.Map({
  container: "minimap",
  style: "https://tiles.openfreemap.org/styles/liberty",
  center: [start.lng, start.lat],
  zoom: 16.2,
  pixelRatio: 1,
  interactive: true,
  attributionControl: false,
});

let position = { ...start };
let renderPosition = { ...start };
let previousPosition = { ...start };
let heading = 135, previousHeading = 135, renderHeading = 135, speed = 0, throttleInput = 0, steeringInput = 0, cameraMode = 0, cameraOffset = 0, cameraBearing = 0, cameraZoom = 21.2, paused = false;
const keys = new Set();
const speedEl = document.getElementById("speed");
const notice = document.getElementById("notice");
let carLayer;

function addMinimapCollisionLayer() {
  if (!minimap.getSource("openmaptiles") || minimap.getLayer("collision-building-footprints")) return;
  minimap.addLayer({
    id: "collision-building-footprints",
    source: "openmaptiles",
    "source-layer": "building",
    type: "fill",
    minzoom: 13,
    paint: {
      "fill-color": "#000000",
      "fill-opacity": 0.01
    }
  });
}

function addSatelliteImagery() {
  // Se desactiva la ortofoto como fondo de conducción.
  // En esta zona la textura aérea tapa la calzada vectorial y hace que
  // el coche parezca circular sobre terrenos o parcelas. El estilo Liberty
  // conserva la red vial continua y sus geometrías cartográficas.
  if (map.getLayer("esri-satellite-base")) {
    map.setLayoutProperty("esri-satellite-base", "visibility", "none");
  }
}

function addRoadDetailLayers() {
  if (!map.isStyleLoaded() || !map.getSource("openmaptiles")) return;

  // Construye superficies GeoJSON a partir de las geometrías viales reales
  // del vector tile. Las anchuras son estimaciones iniciales por carriles/tipo.
  const toRoadPolygons = () => {
    const sourceFeatures = map.querySourceFeatures("openmaptiles", {
      sourceLayer: "transportation"
    });
    const features = [];
    const seen = new Set();

    const roadWidth = p => {
      const lanes = Number(p.lanes);
      if (Number.isFinite(lanes) && lanes > 0) return Math.max(4.2, Math.min(16.4, lanes * 3.2 + 1.2));
      const cls = p.class || "minor";
      return ({
        motorway: 15, trunk: 13, primary: 12, secondary: 10,
        tertiary: 8.5, minor: 7.2, street: 7.2, service: 4.5
      })[cls] || 6;
    };

    const offsetLine = (line, distance) => {
      const out = [];
      for (let i = 0; i < line.length; i++) {
        const p = line[i];
        const prev = line[Math.max(0, i - 1)];
        const next = line[Math.min(line.length - 1, i + 1)];
        const lat = p[1] * Math.PI / 180;
        const dx = (next[0] - prev[0]) * 111320 * Math.cos(lat);
        const dy = (next[1] - prev[1]) * 111320;
        const len = Math.hypot(dx, dy) || 1;
        const ox = -(dy / len) * distance;
        const oy = (dx / len) * distance;
        out.push([
          p[0] + ox / (111320 * Math.cos(lat)),
          p[1] + oy / 111320
        ]);
      }
      return out;
    };
    const makePolygon = (line, width) => {
      if (!Array.isArray(line) || line.length < 2) return null;
      const left = offsetLine(line, width / 2);
      const right = offsetLine(line, -width / 2).reverse();
      const ring = left.concat(right);
      ring.push(ring[0]);
      return ring;
    };
    const makeSidewalk = (line, roadWidth, side, sidewalkWidth) => {
      const inner = offsetLine(line, side * (roadWidth / 2 + 0.12));
      const outer = offsetLine(line, side * (roadWidth / 2 + sidewalkWidth));
      const ring = inner.concat(outer.reverse());
      if (ring.length < 4) return null;
      ring.push(ring[0]);
      return ring;
    };

    for (const feature of sourceFeatures) {
      const p = feature.properties || {};
      const cls = p.class || "";
      if (!["motorway","trunk","primary","secondary","tertiary","minor","street","service"].includes(cls)) continue;
      const geom = feature.geometry;
      if (!geom) continue;
      const lines = geom.type === "LineString" ? [geom.coordinates] :
        geom.type === "MultiLineString" ? geom.coordinates : [];
      for (const line of lines) {
        if (!line || line.length < 2) continue;
        const key = line.map(pt => pt[0].toFixed(6)+","+pt[1].toFixed(6)).join("|");
        if (seen.has(key)) continue;
        seen.add(key);
        const width = roadWidth(p);
        const ring = makePolygon(line, width);
        if (ring) features.push({
          type: "Feature",
          properties: { roadClass: cls, roadName: p.name || "" },
          geometry: { type: "Polygon", coordinates: [ring] }
        });
        if (!["motorway", "trunk"].includes(cls)) {
          const sidewalkWidth = ["primary", "secondary"].includes(cls) ? 2.2 :
            ["tertiary"].includes(cls) ? 1.9 : 1.5;
          for (const side of [-1, 1]) {
            const sidewalk = makeSidewalk(line, width, side, sidewalkWidth);
            if (sidewalk) features.push({
              type: "Feature",
              properties: { roadClass: cls, roadName: p.name || "" },
              geometry: { type: "Polygon", coordinates: [sidewalk] },
              id: key + ":sidewalk:" + side
            });
          }
        }
      }
    }
    return { type: "FeatureCollection", features };
  };

  if (!map.getSource("mostoles-road-surfaces")) {
    map.addSource("mostoles-road-surfaces", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] }
    });
    map.addLayer({
      id: "mostoles-road-surfaces",
      type: "fill",
      source: "mostoles-road-surfaces",
      paint: {
        "fill-color": [
          "match", ["get", "roadClass"],
          "motorway", "#343a40", "trunk", "#3b4146",
          "primary", "#41474c", "secondary", "#484e53",
          "tertiary", "#50565b", "minor", "#555b60",
          "street", "#555b60", "service", "#60666a",
          "#555b60"
        ],
        "fill-opacity": 0.96,
        "fill-outline-color": "#252a2e"
      }
    });
  }

  if (!map.getSource("mostoles-sidewalk-surfaces")) {
    map.addSource("mostoles-sidewalk-surfaces", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] }
    });
    map.addLayer({
      id: "mostoles-sidewalk-surfaces",
      type: "fill",
      source: "mostoles-sidewalk-surfaces",
      paint: {
        "fill-color": "#b8b7b0",
        "fill-opacity": 1,
        "fill-outline-color": "#666b6e"
      }
    });
  }

  // Geometría auxiliar de rotondas: detectar anillos cerrados en la capa
  // de transporte y dibujar su borde con una isleta interior discreta.
  const buildRoundaboutData = () => {
    const roundLines = [];
    const islands = [];
    const seenRings = new Set();
    const tileRoads = map.querySourceFeatures("openmaptiles", { sourceLayer: "transportation" });
    for (const feature of tileRoads) {
      const props = feature.properties || {};
      const geom = feature.geometry;
      if (!geom) continue;
      const candidates = geom.type === "LineString" ? [geom.coordinates] :
        geom.type === "MultiLineString" ? geom.coordinates : [];
      for (const line of candidates) {
        if (!line || line.length < 8) continue;
        const first = line[0], last = line[line.length - 1];
        const closeMeters = Math.hypot((first[0]-last[0])*85000, (first[1]-last[1])*111000);
        const tag = String(props.junction || props.subclass || props.class || "").toLowerCase();
        // Solo aceptar geometrías etiquetadas explícitamente como rotonda.
        if (!tag.includes("roundabout")) continue;
        const signature = line.map(p => p[0].toFixed(5)+","+p[1].toFixed(5)).join("|");
        if (seenRings.has(signature)) continue;
        seenRings.add(signature);
        const ring = line.slice();
        if (closeMeters > 0.5) ring.push(first);
        // Solo geometrías cerradas; evitamos convertir curvas normales en rotondas.
        if (closeMeters > 7) continue;
        roundLines.push({ type:"Feature", properties:{kind:"edge"}, geometry:{type:"LineString",coordinates:ring} });
        // Isleta central con retranqueo interior aproximado de 5,5 m.
        const center = ring.slice(0,-1).reduce((a,p)=>[a[0]+p[0],a[1]+p[1]],[0,0]);
        center[0] /= ring.length-1; center[1] /= ring.length-1;
        const inner = ring.slice(0,-1).map(p => {
          const dx=(p[0]-center[0])*85000, dy=(p[1]-center[1])*111000;
          const len=Math.hypot(dx,dy)||1;
          return [p[0]-(dx/len)*5.5/85000, p[1]-(dy/len)*5.5/111000];
        });
        inner.push(inner[0]);
        islands.push({type:"Feature",properties:{kind:"island"},geometry:{type:"Polygon",coordinates:[inner]}});
      }
    }
    return {
      edges:{type:"FeatureCollection",features:roundLines},
      islands:{type:"FeatureCollection",features:islands}
    };
  };
  const roundaboutData = buildRoundaboutData();

  // Bordillo físico elevado de la glorieta, construido con bandas poligonales.
  const buildRaisedRoundaboutCurb = () => {
    const blue=[], white=[];
    const offsetPoint=(a,b,d)=>{
      const lat=(a[1]+b[1])*0.5*Math.PI/180;
      const dx=(b[0]-a[0])*111320*Math.cos(lat), dy=(b[1]-a[1])*111320;
      const len=Math.hypot(dx,dy)||1;
      return [(-dy/len*d)/(111320*Math.cos(lat)),(dx/len*d)/111320];
    };
    for(const f of roundaboutData.edges.features){
      const line=f.geometry.coordinates;
      for(let i=0;i<line.length-1;i++){
        const a=line[i],b=line[i+1],o=offsetPoint(a,b,0.42);
        const ring=[[a[0]-o[0],a[1]-o[1]],[b[0]-o[0],b[1]-o[1]],
          [b[0]+o[0],b[1]+o[1]],[a[0]+o[0],a[1]+o[1]],[a[0]-o[0],a[1]-o[1]]];
        (i%2===0?blue:white).push({type:"Feature",properties:{},geometry:{type:"Polygon",coordinates:[ring]}});
      }
    }
    return {blue:{type:"FeatureCollection",features:blue},white:{type:"FeatureCollection",features:white}};
  };
  const raisedCurb=buildRaisedRoundaboutCurb();
  if(!map.getSource("mostoles-roundabout-curb-blue")){
    map.addSource("mostoles-roundabout-curb-blue",{type:"geojson",data:raisedCurb.blue});
    map.addLayer({id:"mostoles-roundabout-curb-blue",type:"fill-extrusion",source:"mostoles-roundabout-curb-blue",
      paint:{"fill-extrusion-color":"#176fc2","fill-extrusion-height":0.18,"fill-extrusion-base":0.02,"fill-extrusion-opacity":1}});
  }else map.getSource("mostoles-roundabout-curb-blue").setData(raisedCurb.blue);
  if(!map.getSource("mostoles-roundabout-curb-white")){
    map.addSource("mostoles-roundabout-curb-white",{type:"geojson",data:raisedCurb.white});
    map.addLayer({id:"mostoles-roundabout-curb-white",type:"fill-extrusion",source:"mostoles-roundabout-curb-white",
      paint:{"fill-extrusion-color":"#f4f2e9","fill-extrusion-height":0.18,"fill-extrusion-base":0.02,"fill-extrusion-opacity":1}});
  }else map.getSource("mostoles-roundabout-curb-white").setData(raisedCurb.white);

  // Monumento central de la glorieta: plataforma inclinada, pavimento y esculturas radiales.
  // Se construye a partir del anillo cartográfico real de la glorieta.
  const buildRoundaboutLandmark = () => {
    const mound=[], seams=[], poles=[], rays=[], grass=[];
    // Centro fijado en la glorieta de las esculturas junto al C.C. La Fuensanta,
    // referenciado por la estación Plenergy Móstoles I (C. Torres Quevedo, 2).
    // Usar el centroide de la isleta OSM, no el promedio de fragmentos de carretera.
    // Coordenada exacta confirmada por el usuario en Google Maps:
    // centro del monumento de la glorieta (lat 40.316936, lon -3.850021).
    // No inferir el centro desde fragmentos OSM: pueden pertenecer a otra isleta.
    const center=[-3.850021,40.316936];
    const toLngLat=(x,y)=>[center[0]+x/(111320*Math.cos(center[1]*Math.PI/180)),center[1]+y/111320];
    // Isleta compacta y cúpula baja: 64 bandas muy finas, sin terrazas visibles.
    // Isleta central compacta para dejar espacio real a los tres carriles.
    // La corona verde termina antes del borde interior de la calzada.
    const radius=14.6, grassOuter=Array.from({length:120},(_,n)=>{const a=2*Math.PI*n/120;return toLngLat(Math.cos(a)*15.9,Math.sin(a)*15.9);});
    const grassInner=Array.from({length:120},(_,n)=>{const a=-2*Math.PI*n/120;return toLngLat(Math.cos(a)*radius,Math.sin(a)*radius);});
    grassOuter.push(grassOuter[0]); grassInner.push(grassInner[0]);
    grass.push({type:"Feature",properties:{},geometry:{type:"Polygon",coordinates:[grassOuter,grassInner]}});
    const circle=(r)=>Array.from({length:96},(_,n)=>{const a=2*Math.PI*n/96;return toLngLat(Math.cos(a)*r,Math.sin(a)*r);});
    for(let k=0;k<64;k++){
      const r0=radius*(1-k/64),r1=radius*(1-(k+1)/64);
      const outer=circle(r0),inner=circle(r1).reverse(); outer.push(outer[0]);inner.push(inner[0]);
      const h0=0.08+3.05*Math.sin((k/64)*Math.PI/2);
      const h1=0.08+3.05*Math.sin(((k+1)/64)*Math.PI/2);
      mound.push({type:"Feature",properties:{height:h1,base:h0,band:k},geometry:{type:"Polygon",coordinates:[outer,inner]}});
    }
    for(let n=0;n<48;n++){
      const a=2*Math.PI*n/48;
      seams.push({type:"Feature",properties:{},geometry:{type:"LineString",coordinates:[toLngLat(Math.cos(a)*0.4,Math.sin(a)*0.4),toLngLat(Math.cos(a)*radius*.99,Math.sin(a)*radius*.99)]}});
    }
    // Cuatro esculturas tipo diente de león, a escala del montículo.
    const positions=[[-6.0,-3.6],[5.8,-3.8],[-3.4,5.5],[5.9,5.0]];
    for(const [ox,oy] of positions){
      const base=toLngLat(ox,oy), pole=[];
      for(let n=0;n<16;n++){const a=2*Math.PI*n/16;pole.push(toLngLat(ox+Math.cos(a)*.045,oy+Math.sin(a)*.045));}
      pole.push(pole[0]);
      poles.push({type:"Feature",properties:{height:6.4},geometry:{type:"Polygon",coordinates:[pole]}});
      for(let n=0;n<32;n++){
        const a=2*Math.PI*n/32,len=1.35+(n%3)*.10,w=.016;
        const x1=ox+Math.cos(a)*.045,y1=oy+Math.sin(a)*.045,x2=ox+Math.cos(a)*len,y2=oy+Math.sin(a)*len;
        const nx=-Math.sin(a)*w,ny=Math.cos(a)*w;
        const poly=[toLngLat(x1+nx,y1+ny),toLngLat(x2+nx,y2+ny),toLngLat(x2-nx,y2-ny),toLngLat(x1-nx,y1-ny),toLngLat(x1+nx,y1+ny)];
        rays.push({type:"Feature",properties:{height:6.65},geometry:{type:"Polygon",coordinates:[poly]}});
      }
    }
    return {mound:{type:"FeatureCollection",features:mound},seams:{type:"FeatureCollection",features:seams},poles:{type:"FeatureCollection",features:poles},rays:{type:"FeatureCollection",features:rays},grass:{type:"FeatureCollection",features:grass}};
  };
  const landmark=buildRoundaboutLandmark();
  // Monumento central real: anclado al centroide de la isleta OSM detectada,
  // nunca a la posición inicial del vehículo.
  const landmarkLayers=[];
  const addLandmarkLayer=(id,data,type,paint,layout={})=>{
    if(!map.getSource(id)) map.addSource(id,{type:"geojson",data});
    else map.getSource(id).setData(data);
    if(!map.getLayer(id)) map.addLayer({id,type,source:id,layout,paint});
    landmarkLayers.push(id);
  };
  addLandmarkLayer("mostoles-landmark-grass",landmark.grass,"fill",{
    "fill-color":"#477b35","fill-opacity":1,"fill-outline-color":"#315b29"
  });
  addLandmarkLayer("mostoles-landmark-mound",landmark.mound,"fill-extrusion",{
    "fill-extrusion-color":["interpolate",["linear"],["get","band"],0,"#b8b4a7",32,"#d1cbb9",63,"#e0d9c8"],
    "fill-extrusion-height":["get","height"],"fill-extrusion-base":["get","base"],"fill-extrusion-opacity":1
  });
  addLandmarkLayer("mostoles-landmark-seams",landmark.seams,"line",{
    "line-color":"#a59f91","line-width":0.65,"line-opacity":0.8
  },{"line-cap":"round"});
  addLandmarkLayer("mostoles-landmark-poles",landmark.poles,"fill-extrusion",{
    "fill-extrusion-color":"#3f4545","fill-extrusion-height":["get","height"],"fill-extrusion-base":0,"fill-extrusion-opacity":1
  });
  addLandmarkLayer("mostoles-landmark-rays",landmark.rays,"fill-extrusion",{
    "fill-extrusion-color":"#777b78","fill-extrusion-height":["get","height"],"fill-extrusion-base":4.65,"fill-extrusion-opacity":1
  });

  // Tres carriles circulares: dos separadores discontinuos alrededor de la isleta.
  // Se dibujan como arcos geográficos y no como círculos completos sobre las salidas.
  const buildThreeLaneRoundaboutMarkings = () => {
    const features=[];
    const radii=[19.15,22.35];
    const segmentCount=48, dashEvery=2;
    for(const radius of radii){
      for(let segment=0;segment<segmentCount;segment+=dashEvery){
        const coords=[];
        for(let step=0;step<=2;step++){
          const a=2*Math.PI*(segment+step*0.72)/segmentCount;
          coords.push([center[0]+Math.cos(a)*radius/(111320*Math.cos(center[1]*Math.PI/180)),center[1]+Math.sin(a)*radius/111320]);
        }
        features.push({type:"Feature",properties:{},geometry:{type:"LineString",coordinates:coords}});
      }
    }
    return {type:"FeatureCollection",features};
  };
  const threeLaneMarkings=buildThreeLaneRoundaboutMarkings();
  if(!map.getSource("mostoles-roundabout-three-lanes")){
    map.addSource("mostoles-roundabout-three-lanes",{type:"geojson",data:threeLaneMarkings});
    map.addLayer({id:"mostoles-roundabout-three-lanes",type:"line",source:"mostoles-roundabout-three-lanes",
      layout:{"line-cap":"butt","line-join":"round"},
      paint:{"line-color":"#f5f2e9","line-width":["interpolate",["linear"],["zoom"],15,0.65,18,1.15,21,1.7],
        "line-opacity":0.9,"line-dasharray":[2.8,2.4]}});
  }else map.getSource("mostoles-roundabout-three-lanes").setData(threeLaneMarkings);


  // Pasos de peatones en los accesos: se colocan como bandas cortas
  // perpendiculares al eje de cada vía que llega a la rotonda.
  const buildRoundaboutCrossings = () => {
    const features = [];
    const roads = map.querySourceFeatures("openmaptiles", {sourceLayer:"transportation"});
    const rings = roundaboutData.edges.features.map(f => f.geometry.coordinates);
    const seen = new Set();
    const meters = (a,b) => Math.hypot((a[0]-b[0])*85000,(a[1]-b[1])*111000);
    for (const road of roads) {
      const p=road.properties||{};
      if (!["primary","secondary","tertiary","minor","street"].includes(p.class)) continue;
      const g=road.geometry;
      const lines=g?.type==="LineString"?[g.coordinates]:g?.type==="MultiLineString"?g.coordinates:[];
      for (const line of lines) {
        if (!line || line.length<3) continue;
        for (const ring of rings) {
          let best={d:Infinity,index:-1};
          for(let i=0;i<line.length;i++) for(const q of ring) {
            const d=meters(line[i],q);
            if(d<best.d) best={d,index:i};
          }
          if(best.d>19 || best.index<1 || best.index>line.length-2) continue;
          const idx=best.index;
          const a=line[idx-1], b=line[idx+1], lat=line[idx][1];
          const dx=(b[0]-a[0])*111320*Math.cos(lat*Math.PI/180);
          const dy=(b[1]-a[1])*111320;
          const len=Math.hypot(dx,dy)||1;
          const nx=-dy/len, ny=dx/len;
          const cx=line[idx][0], cy=line[idx][1];
          const key=cx.toFixed(5)+","+cy.toFixed(5);
          if(seen.has(key)) continue;
          seen.add(key);
          // Seis bandas blancas de 0,45 m de ancho, distribuidas en 3,6 m.
          for(let s=-1.35;s<=1.36;s+=0.54) {
            const ox=nx*s, oy=ny*s;
            const half=2.2;
            const coords=[
              [cx+(ox+nx*half)/(111320*Math.cos(lat*Math.PI/180)),cy+(oy+ny*half)/111320],
              [cx+(ox-nx*half)/(111320*Math.cos(lat*Math.PI/180)),cy+(oy-ny*half)/111320],
              [cx+(ox-nx*half+nx*0.42)/(111320*Math.cos(lat*Math.PI/180)),cy+(oy-ny*half+ny*0.42)/111320],
              [cx+(ox+nx*half+nx*0.42)/(111320*Math.cos(lat*Math.PI/180)),cy+(oy+ny*half+ny*0.42)/111320]
            ];
            coords.push(coords[0]);
            features.push({type:"Feature",properties:{},geometry:{type:"Polygon",coordinates:[coords]}});
          }
        }
      }
    }
    return {type:"FeatureCollection",features};
  };
  const crossingData=buildRoundaboutCrossings();
  if(!map.getSource("mostoles-roundabout-crossings")) {
    map.addSource("mostoles-roundabout-crossings",{type:"geojson",data:crossingData});
    map.addLayer({id:"mostoles-roundabout-crossings",type:"fill",source:"mostoles-roundabout-crossings",
      paint:{"fill-color":"#f5f5ef","fill-opacity":0.92}});
  } else map.getSource("mostoles-roundabout-crossings").setData(crossingData);

  if (!map.getSource("mostoles-roundabout-edges")) {
    map.addSource("mostoles-roundabout-edges",{type:"geojson",data:roundaboutData.edges});
    map.addLayer({id:"mostoles-roundabout-edges",type:"line",source:"mostoles-roundabout-edges",
      paint:{"line-color":"#f5f1df","line-width":["interpolate",["linear"],["zoom"],15,1,19,2.4],"line-opacity":0.95}});
  } else map.getSource("mostoles-roundabout-edges").setData(roundaboutData.edges);
  if (!map.getSource("mostoles-roundabout-islands")) {
    map.addSource("mostoles-roundabout-islands",{type:"geojson",data:roundaboutData.islands});
    map.addLayer({id:"mostoles-roundabout-islands",type:"fill",source:"mostoles-roundabout-islands",
      paint:{"fill-color":"#668b55","fill-opacity":0.92,"fill-outline-color":"#d4d0c4"}});
  } else map.getSource("mostoles-roundabout-islands").setData(roundaboutData.islands);

  // Marcas viales aproximadas para la primera zona de trabajo.
  // Las teselas vectoriales no siempre incluyen el nombre de la calle:
  // usamos una ventana geográfica alrededor de Simón Hernández/Empecinado
  // y los ejes reales de las vías locales que ya están cargados.
  const buildPriorityStreetMarkings = () => {
    const features = [];
    const seen = new Set();
    const roads = map.querySourceFeatures("openmaptiles", { sourceLayer: "transportation" });
    const bounds = { west: -3.8615, east: -3.8380, south: 40.3090, north: 40.3265 };
    const allowed = new Set(["primary","secondary","tertiary","minor","street"]);
    for (const road of roads) {
      const p = road.properties || {};
      if (!allowed.has(String(p.class || ""))) continue;
      const g = road.geometry;
      const lines = g?.type === "LineString" ? [g.coordinates] :
        g?.type === "MultiLineString" ? g.coordinates : [];
      for (const line of lines) {
        if (!line || line.length < 2) continue;
        const inside = line.filter(pt => pt[0] >= bounds.west && pt[0] <= bounds.east &&
          pt[1] >= bounds.south && pt[1] <= bounds.north);
        if (inside.length < 2) continue;
        const key = inside.map(pt => pt[0].toFixed(6)+","+pt[1].toFixed(6)).join("|");
        if (seen.has(key)) continue;
        seen.add(key);
        const oneWay = p.oneway === true || p.oneway === "yes" || p.oneway === 1;
        const lanes = Number(p.lanes || 0);
        // En doble sentido: eje central discontinuo. En vías anchas de un
        // sentido: separación de carriles cuando el dato de carriles existe.
        if (!oneWay) {
          features.push({type:"Feature",properties:{kind:"center"},
            geometry:{type:"LineString",coordinates:inside}});
        } else if (lanes >= 2 || ["primary","secondary"].includes(p.class)) {
          features.push({type:"Feature",properties:{kind:"lane"},
            geometry:{type:"LineString",coordinates:inside}});
        }
      }
    }
    return {type:"FeatureCollection",features};
  };
  const priorityMarkings = buildPriorityStreetMarkings();
  if (!map.getSource("mostoles-priority-street-markings")) {
    map.addSource("mostoles-priority-street-markings",{type:"geojson",data:priorityMarkings});
    map.addLayer({id:"mostoles-priority-street-markings",type:"line",
      source:"mostoles-priority-street-markings",
      layout:{"line-cap":"butt","line-join":"round"},
      paint:{
        "line-color":"#f7f4e9",
        "line-width":["interpolate",["linear"],["zoom"],15,1.1,18,2.1,21,3.0],
        "line-opacity":0.95,
        "line-dasharray":[2.4,2.0]
      }});
  } else map.getSource("mostoles-priority-street-markings").setData(priorityMarkings);
  // Desactivar las marcas automáticas de la ventana geográfica:
  // mezclaban ejes de calles transversales y producían rayas atravesadas.
  if (map.getLayer("mostoles-priority-street-markings")) {
    map.setLayoutProperty("mostoles-priority-street-markings", "visibility", "none");
  }

  const source = map.getSource("mostoles-road-surfaces");
  const sidewalkSource = map.getSource("mostoles-sidewalk-surfaces");
  let generatedRoadCount = 0;
  if (source && sidewalkSource) {
    const data = toRoadPolygons();
    const roadFeatures = data.features.filter(feature => !String(feature.id || "").includes(":sidewalk:"));
    const sidewalkFeatures = data.features.filter(feature => String(feature.id || "").includes(":sidewalk:"));
    generatedRoadCount = roadFeatures.length;
    source.setData({ type: "FeatureCollection", features: roadFeatures });
    sidewalkSource.setData({ type: "FeatureCollection", features: sidewalkFeatures });
  }
  // Durante la reconstrucción vial usamos las calzadas nativas de OpenFreeMap.
  // Los polígonos generados a partir de ejes centrales se desactivan porque
  // ensanchaban curvas, invadían carriles y dejaban huecos al cambiar de tesela.
  for (const id of [
    "mostoles-curb-edges",
    "mostoles-roundabout-edges",
    "mostoles-roundabout-islands",
    "mostoles-roundabout-curb-blue",
    "mostoles-roundabout-curb-white",
    "mostoles-roundabout-three-lanes",
    "mostoles-priority-street-markings"
  ]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
  }
  if (map.getLayer("mostoles-road-surfaces") && map.getLayer("mostoles-sidewalk-surfaces")) {
    map.moveLayer("mostoles-sidewalk-surfaces", "mostoles-road-surfaces");
  }
  // Las marcas deben quedar por encima de la superficie de asfalto.
  // Se creaban antes que la calzada y quedaban tapadas por su relleno opaco.
  if (map.getLayer("mostoles-priority-street-markings") && map.getLayer("mostoles-road-surfaces")) {
    map.moveLayer("mostoles-priority-street-markings");
  }
  if (!map.getLayer("mostoles-curb-edges")) {
    map.addLayer({
      id: "mostoles-curb-edges",
      type: "line",
      source: "mostoles-sidewalk-surfaces",
      paint: {
        "line-color": "#666a6b",
        "line-opacity": 0.98,
        "line-width": ["interpolate", ["linear"], ["zoom"], 15, 1.5, 18, 3, 21, 5]
      }
    });
  }
  // Los bordes de los polígonos de acera dibujaban líneas paralelas
  // dentro de la calzada. Se ocultan hasta generar bordillos por tramos reales.
  if (map.getLayer("mostoles-curb-edges")) {
    map.setLayoutProperty("mostoles-curb-edges", "visibility", "none");
  }
  // No usar la línea central cruda de OSM como si fuera una raya de carril:
  // en calles paralelas/segmentadas produce trazos duplicados y cruces.
  if (map.getLayer("mostoles-lane-markings")) {
    map.setLayoutProperty("mostoles-lane-markings", "visibility", "none");
  }
  // Mantener visibles las capas viales nativas de OpenFreeMap.
  // Son la única base fiable para que las calles y glorietas sigan conectadas
  // mientras sustituimos gradualmente los detalles generados por geometrías propias.
  for (const layer of (map.getStyle().layers || [])) {
    const sourceLayer = layer["source-layer"] || "";
    if (layer.source === "openmaptiles" &&
        (sourceLayer === "transportation" || sourceLayer === "transportation_name")) {
      try { map.setLayoutProperty(layer.id, "visibility", "visible"); } catch (_) {}
    }
  }

  // Mostrar las calzadas y aceras generadas a partir de los ejes OSM.
  // La capa nativa Liberty dibuja principalmente líneas; estas superficies
  // convierten cada eje vial en una calzada con anchura física visible.
  const firstSymbolLayer = (map.getStyle().layers || []).find(layer => layer.type === "symbol");
  for (const id of ["mostoles-sidewalk-surfaces", "mostoles-road-surfaces"]) {
    if (!map.getLayer(id)) continue;
    map.setLayoutProperty(id, "visibility", "visible");
    if (firstSymbolLayer && map.getLayer(firstSymbolLayer.id)) {
      map.moveLayer(id, firstSymbolLayer.id);
    } else {
      map.moveLayer(id);
    }
  }

  // El coche debe quedar por encima de las superficies viales.
  if (map.getLayer("honda-prelude-3d")) map.moveLayer("honda-prelude-3d");
  return generatedRoadCount;
  // Las marcas específicas por carril se añadirán desde ejes viales
  // depurados; por ahora se ocultan las líneas centrales ambiguas de OSM.

  // Asegurar que el Honda 3D queda por encima de todas las capas cartográficas.
  // Los eventos styledata/idle pueden reordenar capas después de cargar el coche.
  if (map.getLayer("honda-prelude-3d")) {
    map.moveLayer("honda-prelude-3d");
  }
}

function add3DBuildings() {
  if (!map.getSource("openmaptiles") || map.getLayer("mostoles-3d-buildings")) return;
  const label = map.getStyle().layers.find(layer =>
    layer.type === "symbol" && layer.layout && layer.layout["text-field"]);
  map.addLayer({
    id: "mostoles-3d-buildings", source: "openmaptiles", "source-layer": "building",
    type: "fill-extrusion", minzoom: 14,
    paint: {
      "fill-extrusion-color": "#a9b5bd",
      "fill-extrusion-height": ["coalesce", ["get", "render_height"],
        ["*", ["coalesce", ["get", "building:levels"], 2], 3], 6],
      "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
      "fill-extrusion-opacity": 0.82
    }
  });
}

function bringMapDetailsToFront() {
  const layers = map.getStyle().layers || [];
  // Las calzadas vectoriales deben quedar por encima de las extrusiones
  // de edificios: si se dejan debajo, los edificios pueden tapar visualmente
  // las calles en la cámara inclinada del juego.
  const firstSymbol = layers.find(layer => layer.type === "symbol");
  const roadLayers = layers.filter(layer =>
    layer.source === "openmaptiles" &&
    layer["source-layer"] === "transportation"
  );
  for (const layer of roadLayers) {
    if (!map.getLayer(layer.id)) continue;
    if (firstSymbol && map.getLayer(firstSymbol.id)) {
      map.moveLayer(layer.id, firstSymbol.id);
    } else {
      map.moveLayer(layer.id);
    }
    try { map.setLayoutProperty(layer.id, "visibility", "visible"); } catch (_) {}
  }

  // Los nombres de las calles y demás etiquetas permanecen por encima
  // de las calzadas, conservando el orden original del estilo.
  const symbols = layers.filter(layer => layer.type === "symbol");
  for (let i = symbols.length - 1; i >= 0; i--) {
    if (map.getLayer(symbols[i].id)) map.moveLayer(symbols[i].id);
  }
}

function createCarLayer() {
  const merc = maplibregl.MercatorCoordinate.fromLngLat(
    [position.lng, position.lat], 0.15
  );
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x59616b, 2.0));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-30, -70, 100);
  scene.add(sun);
  const camera = new THREE.Camera();
  const root = new THREE.Group();
  scene.add(root);
  const body = new THREE.Group();
  root.add(body);
  const wheelGroups = [];
  let wheelSpin = 0;
  // Sombra suave bajo el chasis: una malla sencilla, barata de renderizar.
  const shadowMaterial = new THREE.MeshBasicMaterial({
    color: 0x080d12, transparent: true, opacity: 0.30,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1
  });
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 24), shadowMaterial);
  shadow.scale.set(1.08, 2.25, 1);
  shadow.position.set(0, 0, 0.035);
  root.add(shadow);

  const renderer = new THREE.WebGLRenderer({
    canvas: map.getCanvas(), context: map.painter.context.gl, antialias: true
  });
  renderer.autoClear = false;

  // Honda Prelude 1993 reconstruido con geometría propia y proporciones coherentes.
  // Eje local: morro hacia -Y, trasera hacia +Y, Z vertical.
  const paint = new THREE.MeshStandardMaterial({ color: 0x073b70, metalness: 0.62, roughness: 0.28 });
  const paintLight = new THREE.MeshStandardMaterial({ color: 0x14558c, metalness: 0.58, roughness: 0.3 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x142a3a, metalness: 0.25, roughness: 0.18 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x101215, roughness: 0.92 });
  const alloy = new THREE.MeshStandardMaterial({ color: 0xaeb8c0, metalness: 0.82, roughness: 0.22 });
  const whiteLamp = new THREE.MeshStandardMaterial({ color: 0xf4f5ee, emissive: 0x252525, roughness: 0.22 });
  const redLamp = new THREE.MeshStandardMaterial({ color: 0xb51220, emissive: 0x31040a, roughness: 0.25 });
  const black = new THREE.MeshStandardMaterial({ color: 0x101820, roughness: 0.55 });
  const plateMat = new THREE.MeshStandardMaterial({ color: 0xf4f0dc, roughness: 0.5 });
  const addBox = (w,h,l, material, x,y,z, rz=0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w,l,h), material);
    mesh.position.set(x,y,z);
    mesh.rotation.z = rz;
    body.add(mesh);
    return mesh;
  };
  // Chasis y carrocería baja, capó largo y maletero corto.
  addBox(1.78,0.52,4.35,paint,0,0,0.58);
  addBox(1.72,0.20,1.05,paintLight,0,-1.62,0.88);
  addBox(1.72,0.18,0.72,paint,0,1.73,0.86);
  addBox(1.82,0.20,0.16,black,0,-2.17,0.42);
  addBox(1.82,0.20,0.16,black,0,2.17,0.42);
  // Habitáculo bajo tipo coupé: techo, parabrisas y luneta oscurecidos.
  addBox(1.48,0.66,1.92,paint,0,0.02,1.13);
  addBox(1.40,0.035,1.48,glass,0,0.03,1.48);
  addBox(1.43,0.055,0.10,glass,0,-0.94,1.20,-0.28);
  addBox(1.43,0.055,0.10,glass,0,0.99,1.20,0.28);
  // Cristales laterales y pilares oscuros, sin piezas que sobresalgan del techo.
  for (const side of [-1,1]) {
    addBox(0.035,0.43,1.18,glass,side*0.755,0.02,1.22);
    addBox(0.07,0.58,0.09,black,side*0.76,-0.78,1.18);
    addBox(0.07,0.58,0.09,black,side*0.76,0.83,1.18);
    // Moldura lateral fina y discreta.
    addBox(0.035,0.045,2.7,alloy,side*0.895,0.02,0.57);
  }
  // Cuatro conjuntos de rueda independientes: giran con la velocidad del coche.
  for (const x of [-0.91,0.91]) for (const y of [-1.38,1.38]) {
    const wheel = new THREE.Group();
    wheel.position.set(x,y,0.36);
    body.add(wheel);
    wheelGroups.push(wheel);
    const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.34,0.34,0.22,20),rubber);
    tire.rotation.z = Math.PI/2;
    wheel.add(tire);
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.205,0.205,0.235,20),alloy);
    rim.rotation.z = Math.PI/2;
    wheel.add(rim);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.075,0.075,0.245,12),black);
    hub.rotation.z = Math.PI/2;
    wheel.add(hub);
    for (let spoke = 0; spoke < 5; spoke++) {
      const angle = spoke * Math.PI * 2 / 5;
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.025,0.16,0.035),plateMat);
      bar.position.set(0,Math.cos(angle)*0.105,Math.sin(angle)*0.105);
      wheel.add(bar);
    }
  }
  // Retrovisores compactos montados junto a los pilares delanteros.
  for (const side of [-1,1]) {
    addBox(0.13,0.07,0.12,black,side*0.86,-0.79,1.19);
    addBox(0.18,0.11,0.24,paintLight,side*0.98,-0.79,1.23);
    addBox(0.012,0.07,0.15,alloy,side*1.075,-0.79,1.23);
    // Tirador de puerta y pequeño intermitente lateral.
    addBox(0.035,0.035,0.20,alloy,side*0.90,0.18,0.79);
    addBox(0.035,0.06,0.12,whiteLamp,side*0.90,-1.72,0.72);
  }
  // Faros delanteros en el morro (-Y); pilotos traseros rojos (+Y).
  for (const x of [-0.59,0.59]) {
    addBox(0.43,0.13,0.055,whiteLamp,x,-2.19,0.69);
    addBox(0.42,0.14,0.055,redLamp,x,2.19,0.68);
  }
  addBox(0.70,0.09,0.055,black,0,-2.20,0.53);
  // Paragolpes delantero y labio inferior; capó con nervios sutiles.
  addBox(1.78,0.15,0.18,paintLight,0,-2.19,0.43);
  addBox(1.20,0.055,0.10,black,0,-2.235,0.34);
  addBox(0.035,0.025,1.15,paintLight,-0.48,-1.56,0.99);
  addBox(0.035,0.025,1.15,paintLight,0.48,-1.56,0.99);
  addBox(0.66,0.10,0.055,plateMat,0,2.205,0.50);
  // Cartel de techo blanco de autoescuela con señal V-14 en ambas caras.
  // Se apoya sobre el techo y queda por encima de la línea del parabrisas.
  const signWhite = new THREE.MeshStandardMaterial({ color: 0xf6f5ed, roughness: 0.48 });
  const signBlue = new THREE.MeshStandardMaterial({ color: 0x0755a4, roughness: 0.42 });
  const signDark = new THREE.MeshStandardMaterial({ color: 0x17212a, roughness: 0.5 });
  // Dos apoyos cortos y la placa blanca rectangular.
  addBox(0.12,0.07,0.16,black,-0.34,0.02,1.56);
  addBox(0.12,0.07,0.16,black, 0.34,0.02,1.56);
  addBox(1.02,0.34,0.18,signWhite,0,0.02,1.76);
  // Panel azul V-14 en las dos caras. La L se construye con tres
  // trazos blancos gruesos, colocados por fuera de cada cara del panel.
  for (const y of [-0.078,0.118]) {
    addBox(0.28,0.25,0.012,signBlue,0,y,1.76);
    const face = y < 0 ? -1 : 1;
    const faceY = y + face * 0.012;
    const mirror = y > 0 ? -1 : 1;
    // Trazo vertical y base horizontal unidos: una L mayúscula inequívoca.
    addBox(0.052,0.19,0.025,signWhite,-0.055*mirror,faceY,1.775);
    addBox(0.17,0.052,0.025,signWhite,0.018*mirror,faceY,1.692);
    // Pequeño remate inferior para que la L no parezca una barra aislada.
  }
  // Texto lateral de identificación, en relieve sencillo.
  addBox(0.025,0.045,0.48,signDark,-0.49,0.02,1.76);
  addBox(0.025,0.045,0.48,signDark, 0.49,0.02,1.76);
  // Insignia trasera y paragolpes trasero.
  addBox(0.16,0.045,0.025,alloy,0,2.22,0.77);
  addBox(1.78,0.15,0.18,paintLight,0,2.19,0.42);
  // Franja discreta de autoescuela en ambas puertas, sin alterar la silueta.
  const stripeMat = new THREE.MeshStandardMaterial({ color: 0xe7d28a, metalness: 0.28, roughness: 0.42 });
  addBox(0.025,0.045,1.45,stripeMat,-0.902,0.02,0.67);
  addBox(0.025,0.045,1.45,stripeMat,0.902,0.02,0.67);
  // Panel claro pequeño como distintivo de Autoescuela BuenDia.
  addBox(0.028,0.18,0.48,plateMat,-0.91,0.42,0.70);
  addBox(0.028,0.18,0.48,plateMat,0.91,0.42,0.70);
  notice.textContent = "Honda Prelude 1993 · Autoescuela BuenDia · M-9419-XY";
  notice.style.display = "block";
  setTimeout(() => notice.style.display = "none", 3500);
  map.triggerRepaint();

  return {
    id: "honda-prelude-3d",
    type: "custom",
    renderingMode: "3d",
    onAdd() {},
    update(dt, velocity, steering, throttle) {
      wheelSpin -= velocity * dt / 0.34;
      // Geometría Ackermann: la rueda interior gira un poco más que la exterior.
      const wheelbase = 2.76;
      const track = 1.82;
      const centerAngle = THREE.MathUtils.clamp(Math.abs(steering) * 0.42, 0, 0.42);
      const radius = centerAngle > 0.001 ? wheelbase / Math.tan(centerAngle) : Infinity;
      const innerAngle = centerAngle > 0.001
        ? Math.atan(wheelbase / Math.max(0.25, radius - track / 2)) : 0;
      const outerAngle = centerAngle > 0.001
        ? Math.atan(wheelbase / (radius + track / 2)) : 0;
      const braking = keys.has("ArrowDown") || keys.has("KeyS") || keys.has("Space");
      // Transferencia de peso amortiguada: morro baja al frenar y sube al acelerar.
      const loadTarget = THREE.MathUtils.clamp(
        (braking && velocity > 0 ? 0.075 : 0) - throttle * 0.045, -0.045, 0.075
      );
      this.suspensionLoad = THREE.MathUtils.damp(
        this.suspensionLoad || 0, loadTarget, 7.5, dt
      );
      for (const wheel of wheelGroups) {
        wheel.rotation.x = wheelSpin;
        const isFrontAxle = wheel.position.y < 0;
        const isRightSide = wheel.position.x > 0;
        wheel.rotation.order = "ZXY";
        let steerAngle = 0;
        if (isFrontAxle) {
          const isInner = steering > 0 ? isRightSide : !isRightSide;
          steerAngle = (steering >= 0 ? -1 : 1) * (isInner ? innerAngle : outerAngle);
        }
        wheel.rotation.z = steerAngle;
        const front = isFrontAxle;
        const suspension = this.suspensionLoad * (front ? 1 : -0.62);
        wheel.position.z = 0.36 - suspension;
      }
      redLamp.emissive.setHex(braking && velocity > 0.15 ? 0xff1010 : 0x31040a);
      redLamp.emissiveIntensity = braking && velocity > 0.15 ? 1.15 : 0.32;
      whiteLamp.emissiveIntensity = 0.28;
      const speedBlend = Math.min(Math.abs(velocity) / 13, 1);
      body.rotation.y = THREE.MathUtils.clamp(-steering * speedBlend * 0.035,-0.035,0.035);
      body.rotation.x = THREE.MathUtils.clamp(
        throttle * 0.012 - (braking ? 0.018 : 0), -0.018, 0.012
      );
      shadowMaterial.opacity = 0.27 + speedBlend * 0.05;
    },
    render(gl, args) {
      const current = maplibregl.MercatorCoordinate.fromLngLat(
        [renderPosition.lng, renderPosition.lat], 0.15
      );
      const scale = current.meterInMercatorCoordinateUnits();
      root.position.set(0, 0, 0);
      // El GLB mira hacia el frente local. El eje Y de Three.js se proyecta
      // hacia el norte del mapa (la escala Mercator invierte Y), por eso
      // el giro visual debe tener signo contrario al rumbo geográfico.
      root.rotation.z = Math.PI - THREE.MathUtils.degToRad(renderHeading);
      const modelMatrix = new THREE.Matrix4()
        .makeTranslation(current.x, current.y, current.z)
        .scale(new THREE.Vector3(scale, -scale, scale));
      const projection = new THREE.Matrix4().fromArray(
        args.defaultProjectionData.mainMatrix
      );
      camera.projectionMatrix = projection.multiply(modelMatrix);
      renderer.resetState();
      renderer.render(scene, camera);
    },
    onRemove() { renderer.dispose(); }
  };
}

function findClearStart() {
  if (!minimap.loaded() || !minimap.getLayer("collision-building-footprints")) return;

  const occupied = (lng, lat) => {
    const pixel = minimap.project([lng, lat]);
    return minimap.queryRenderedFeatures(pixel, {
      layers: ["collision-building-footprints"]
    }).length > 0;
  };

  if (!occupied(position.lng, position.lat)) return;
  const origin = { ...position };

  // Buscar una ubicación libre en anillos de 4 a 120 metros.
  for (let radius = 4; radius <= 120; radius += 2) {
    const steps = Math.max(24, Math.ceil(2 * Math.PI * radius / 3));
    for (let i = 0; i < steps; i++) {
      const angle = (i / steps) * Math.PI * 2;
      const north = Math.cos(angle) * radius;
      const east = Math.sin(angle) * radius;
      const lat = origin.lat + north / 111320;
      const lng = origin.lng + east / (111320 * Math.cos(origin.lat * Math.PI / 180));
      if (!occupied(lng, lat)) {
        position = { lng, lat };
        minimap.setCenter([lng, lat]);
        map.jumpTo({ center: [lng, lat] });
        notice.textContent = "Salida recolocada fuera de edificios";
        notice.style.display = "block";
        setTimeout(() => { notice.style.display = "none"; }, 2800);
        return;
      }
    }
  }
  notice.textContent = "No se encontró una salida libre cercana";
  notice.style.display = "block";
}

minimap.on("load", addMinimapCollisionLayer);
minimap.on("styledata", () => { if (minimap.isStyleLoaded()) addMinimapCollisionLayer(); });

// Minimapa ampliable: tocar un punto crea un destino y permite trasladar allí el coche.
const minimapFrame=document.querySelector(".minimap-frame");
minimapFrame?.addEventListener("click",event=>{ if(!minimapFrame.classList.contains("expanded") && !event.target.closest(".map-expand")) openExpandedMap(); });
const minimapExpand=document.getElementById("minimapExpand");
const minimapClose=document.getElementById("minimapClose");
const goDestination=document.getElementById("goDestination");
let selectedDestination=null, destinationMarker=null;
function openExpandedMap(){
  minimapFrame.classList.add("expanded");
  document.getElementById("mapPicker").hidden=false;
  minimap.resize();
  minimap.setCenter([position.lng,position.lat]);
  minimap.setZoom(17.8);
}
function closeExpandedMap(){
  minimapFrame.classList.remove("expanded");
  document.getElementById("mapPicker").hidden=true;
  selectedDestination=null;
  if(destinationMarker){destinationMarker.remove();destinationMarker=null;}
  minimap.resize();
  minimap.setZoom(16.2);
  minimap.setCenter([position.lng,position.lat]);
}
minimapExpand?.addEventListener("click",openExpandedMap);
minimapClose?.addEventListener("click",closeExpandedMap);
minimap.on("click",event=>{
  if(!minimapFrame.classList.contains("expanded")) return;
  selectedDestination={lng:event.lngLat.lng,lat:event.lngLat.lat};
  if(destinationMarker) destinationMarker.remove();
  destinationMarker=new maplibregl.Marker({color:"#e33b36"}).setLngLat([selectedDestination.lng,selectedDestination.lat]).addTo(minimap);
  goDestination.disabled=false;
  goDestination.textContent="Conducir hasta aquí";
});
goDestination?.addEventListener("click",()=>{
  if(!selectedDestination) return;
  position={...selectedDestination};
  renderPosition={...position};
  previousPosition={...position};
  speed=0; throttleInput=0; steeringInput=0;
  minimap.setCenter([position.lng,position.lat]);
  map.jumpTo({center:[position.lng,position.lat],zoom:17.2,pitch:62,bearing:0});
  updateCamera();
  closeExpandedMap();
  notice.textContent="Has llegado al destino seleccionado";
  notice.style.display="block";
  setTimeout(()=>{notice.style.display="none";},2200);
});

map.on("load", () => {
  // El cielo se pinta en la capa de fondo del estilo; no usar fog para evitar errores de inicialización del coche.
  for (const layer of (map.getStyle().layers || [])) {
    if (layer.type === "background") map.setPaintProperty(layer.id, "background-color", "#f8f4f0");
  }
  addSatelliteImagery();
  add3DBuildings();
  bringMapDetailsToFront();
  carLayer = createCarLayer();
  map.addLayer(carLayer);
  notice.textContent = "Mapa 3D listo · cargando Honda Prelude…";
  map.setMaxBounds([[-3.96, 40.285], [-3.79, 40.365]]);
  map.easeTo({ center: [position.lng, position.lat], zoom: 17.2, pitch: 62, bearing: 0, duration: 1200 });
});
map.on("styledata", () => {
  if (map.isStyleLoaded()) {
    addSatelliteImagery();
    add3DBuildings();
    bringMapDetailsToFront();
  }
});
// Las geometrías de carreteras se construyen cuando los mosaicos vectoriales
// ya están cargados. Antes de ese momento querySourceFeatures devuelve vacío.
// Los detalles viales iniciales se generan una sola vez en el evento "idle".
let roadDetailsReady = false;
// Actualizar los detalles cuando el coche se haya desplazado lo suficiente.
// Así se recuperan calzadas, aceras y rotondas de los nuevos sectores sin
// reconstruir toda la geometría en cada fotograma de cámara.
let lastRoadDetailUpdate = { lng: start.lng, lat: start.lat };
let roadDetailUpdateTimer = 0;
function refreshRoadDetailsWhenNeeded() {
  if (!roadDetailsReady || !map.loaded() || !map.getSource("openmaptiles")) return;
  const north = (position.lat - lastRoadDetailUpdate.lat) * 111320;
  const east = (position.lng - lastRoadDetailUpdate.lng) *
    111320 * Math.cos(position.lat * Math.PI / 180);
  // Refrescar con más frecuencia: las geometrías GeoJSON se derivan de
  // los mosaicos visibles y, si el coche avanza mucho, pueden quedarse atrás.
  if (Math.hypot(north, east) < 35) return;
  if (roadDetailUpdateTimer) return;
  roadDetailUpdateTimer = window.setTimeout(() => {
    roadDetailUpdateTimer = 0;
    if (!map.loaded() || !map.isSourceLoaded("openmaptiles")) return;
    addRoadDetailLayers();
    lastRoadDetailUpdate = { ...position };
  }, 450);
}
map.on("moveend", refreshRoadDetailsWhenNeeded);
// "idle" garantiza que los mosaicos visibles ya terminaron de cargarse.
// Es el punto fiable para crear las calzadas y aceras iniciales.
const tryBuildInitialRoadDetails = () => {
  if (roadDetailsReady || !map.isStyleLoaded() || !map.getSource("openmaptiles") ||
      !map.isSourceLoaded("openmaptiles")) return;
  const count = addRoadDetailLayers();
  // No marcar la fase como terminada si la consulta aún no devuelve geometrías.
  // Los eventos sourcedata/idle volverán a intentarlo cuando haya teselas útiles.
  if (count > 0) {
    roadDetailsReady = true;
    lastRoadDetailUpdate = { ...position };
  }
};
map.on("idle", tryBuildInitialRoadDetails);
map.on("sourcedata", event => {
  if (event.sourceId === "openmaptiles" && event.isSourceLoaded) tryBuildInitialRoadDetails();
});

let minimapCameraTimer = 0, cameraRenderTimer = 0;
function updateCamera(dt = 1 / 60) {
  // Actualizar la cámara al ritmo real del bucle de animación.
  // El límite anterior de 30 Hz hacía que el coche avanzase entre saltos
  // de cámara visibles incluso cuando la física calculaba 60 pasos por segundo.
  cameraRenderTimer += dt;
  if (cameraRenderTimer < 1 / 60) return;
  cameraRenderTimer %= 1 / 60;
  minimapCameraTimer += dt;
  if (minimapCameraTimer >= 2.0) {
    minimapCameraTimer = 0;
    if (minimap && minimap.loaded() && !minimapFrame?.classList.contains("expanded")) minimap.setCenter([position.lng, position.lat]);
  }
  // En tercera persona el centro del mapa se desplaza hacia delante:
  // así el coche queda en la parte inferior de la pantalla y la cámara detrás.
  const distance = cameraMode === 0 ? 7 : 0;
  const rad = renderHeading * Math.PI / 180;
  const lat = renderPosition.lat + Math.cos(rad) * distance / 111320;
  const lng = renderPosition.lng + Math.sin(rad) * distance /
    (111320 * Math.cos(renderPosition.lat * Math.PI / 180));
  const targetBearing = renderHeading + cameraOffset;
  // La cámara acompaña el giro suavemente, sin sustituir la dirección del coche.
  let bearingDelta = ((targetBearing - cameraBearing + 540) % 360) - 180;
  // Suavizado independiente de los FPS para evitar tirones al girar rápido.
  const cameraSmooth = 1 - Math.exp(-dt / 0.28);
  cameraBearing += bearingDelta * cameraSmooth;
  map.jumpTo({
    center: [lng, lat], bearing: cameraMode === 0 ? cameraBearing : targetBearing,
    // Evitar una cámara casi horizontal: aplasta el terreno y hace
    // que las calles parezcan simples rayas suspendidas en el horizonte.
    pitch: cameraMode === 0 ? 64 : 72,
    zoom: cameraMode === 0 ? cameraZoom : Math.max(17, Math.min(21, cameraZoom - 2.4))
  });
}

function hitsBuilding(lat, lng, direction) {
  // Consultar las huellas en el minimapa cenital evita falsos positivos
  // causados por las fachadas 3D y la perspectiva de la cámara principal.
  if (!minimap.loaded() || !minimap.getLayer("collision-building-footprints")) return false;

  const rad = direction * Math.PI / 180;
  const forwardNorth = Math.cos(rad), forwardEast = Math.sin(rad);
  const sideNorth = -forwardEast, sideEast = forwardNorth;
  const samples = [
    [0, 0], [2.15, 0.9], [2.15, -0.9], [-2.15, 0.9], [-2.15, -0.9]
  ];

  return samples.some(([forward, side]) => {
    const north = forwardNorth * forward + sideNorth * side;
    const east = forwardEast * forward + sideEast * side;
    const testLat = lat + north / 111320;
    const testLng = lng + east / (111320 * Math.cos(lat * Math.PI / 180));
    const pixel = minimap.project([testLng, testLat]);
    return minimap.queryRenderedFeatures(pixel, {
      layers: ["collision-building-footprints"]
    }).length > 0;
  });
}

function move(dt) {
  const forward = keys.has("ArrowUp") || keys.has("KeyW");
  const backward = keys.has("ArrowDown") || keys.has("KeyS");
  const left = keys.has("ArrowLeft") || keys.has("KeyA");
  const right = keys.has("ArrowRight") || keys.has("KeyD");
  // Acelerador: avance. El pedal inferior frena primero y,
  // al llegar a cero, mantiene la pulsación para iniciar la marcha atrás.
  if (forward && !backward) {
    speed += 10.5 * dt;
  } else if (backward || keys.has("Space")) {
    if (speed > 0.05) {
      speed = Math.max(0, speed - 22.0 * dt);
    } else if (speed >= 0) {
      speed = -Math.min(5.5, 5.5 * dt);
    } else {
      speed -= 5.5 * dt;
    }
  } else {
    speed *= Math.exp(-0.75 * dt);
    if (Math.abs(speed) < 0.025) speed = 0;
  }
  throttleInput = forward && !backward ? 1 : 0;
  // Dirección con transición: el volante no pasa instantáneamente de centro a tope.
  const steeringTarget = left === right ? 0 : (left ? -1 : 1);
  const steeringResponse = steeringTarget === 0 ? 2.8 : 3.8;
  steeringInput += (steeringTarget - steeringInput) *
    Math.min(1, steeringResponse * dt);

  // A baja velocidad gira con más facilidad; a alta velocidad suaviza el giro
  // para evitar cambios de rumbo bruscos. No se impone límite de velocidad.
  // Reducir progresivamente la velocidad de giro cuanto más rápido circula.
  // Evita cambios bruscos de orientación y movimientos nerviosos de cámara.
  const speedFactor = 1 / (1 + Math.abs(speed) / 24);
  const turnRate = 42 * speedFactor;
  if (Math.abs(speed) > 0.15 && Math.abs(steeringInput) > 0.01) {
    heading += steeringInput * turnRate * dt * Math.sign(speed);
  }
  const rad = heading * Math.PI / 180;
  const metres = speed * dt;
  const nextLat = position.lat + Math.cos(rad) * metres / 111320;
  const nextLng = position.lng + Math.sin(rad) * metres /
    (111320 * Math.cos(position.lat * Math.PI / 180));
  const boundedLat = Math.max(40.285, Math.min(40.365, nextLat));
  const boundedLng = Math.max(-3.96, Math.min(-3.79, nextLng));

  // Las consultas de colisión al mapa son costosas en móviles.
  // Se realizan a 4 Hz; la física y el movimiento siguen actualizándose
  // en cada paso para evitar tirones durante la aceleración.
  collisionTimer += dt;
  let blocked = false;
  if (collisionTimer >= 0.25) {
    collisionTimer = 0;
    blocked = hitsBuilding(boundedLat, boundedLng, heading);
  }
  if (!blocked) {
    position.lat = boundedLat;
    position.lng = boundedLng;
  } else {
    speed = 0;
  }
  speedEl.textContent = Math.round(Math.abs(speed) * 3.6);
}

let collisionTimer = 0;
let last = performance.now();
let physicsAccumulator = 0;
const PHYSICS_STEP = 1 / 60;
function frame(now) {
  // Física a paso fijo para estabilizar la conducción en móviles con FPS variables.
  const frameDt = Math.min((now - last) / 1000, 0.05);
  last = now;
  if (!paused) {
    physicsAccumulator = Math.min(physicsAccumulator + frameDt, 0.1);
    let steps = 0;
    while (physicsAccumulator >= PHYSICS_STEP && steps < 6) {
      previousPosition = { ...position };
      previousHeading = heading;
      move(PHYSICS_STEP);
      physicsAccumulator -= PHYSICS_STEP;
      steps++;
    }
    const alpha = physicsAccumulator / PHYSICS_STEP;
    renderPosition = {
      lng: previousPosition.lng + (position.lng - previousPosition.lng) * alpha,
      lat: previousPosition.lat + (position.lat - previousPosition.lat) * alpha
    };
    let headingDelta = ((heading - previousHeading + 540) % 360) - 180;
    renderHeading = previousHeading + headingDelta * alpha;
    if (carLayer && carLayer.update) carLayer.update(frameDt, speed, steeringInput, throttleInput);
    updateCamera(frameDt);
  } else {
    physicsAccumulator = 0;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

window.addEventListener("keydown", event => {
  if (["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Space"].includes(event.code)) event.preventDefault();
  keys.add(event.code);
});
window.addEventListener("keyup", event => keys.delete(event.code));
window.addEventListener("blur", () => keys.clear());

document.querySelectorAll("[data-key]").forEach(button => {
  const key = button.dataset.key;
  button.addEventListener("pointerdown", event => {
    event.preventDefault();
    keys.add(key);
    button.classList.add("pressed");
    if (button.setPointerCapture) button.setPointerCapture(event.pointerId);
  });
  const release = event => {
    event.preventDefault();
    keys.delete(key);
    button.classList.remove("pressed");
  };
  button.addEventListener("pointerup", release);
  button.addEventListener("pointercancel", release);
  button.addEventListener("lostpointercapture", () => {
    keys.delete(key);
    button.classList.remove("pressed");
  });
});

const cameraZone = document.createElement("div");
cameraZone.id = "camera-touch-zone";
Object.assign(cameraZone.style, {
  position:"fixed", right:"0", top:"145px", bottom:"240px", width:"50%",
  zIndex:"4", background:"transparent", touchAction:"none",
  userSelect:"none", WebkitUserSelect:"none"
});
document.body.appendChild(cameraZone);
let cameraPointer = null, lastX = 0;
cameraZone.addEventListener("pointerdown", event => {
  cameraPointer = event.pointerId; lastX = event.clientX;
  if (cameraZone.setPointerCapture) cameraZone.setPointerCapture(event.pointerId);
  event.preventDefault(); event.stopPropagation();
});
cameraZone.addEventListener("pointermove", event => {
  if (cameraPointer !== event.pointerId) return;
  cameraOffset += (event.clientX - lastX) * 0.22;
  lastX = event.clientX;
  event.preventDefault(); event.stopPropagation();
});
function endCameraDrag(event) { if (cameraPointer === event.pointerId) cameraPointer = null; }
cameraZone.addEventListener("pointerup", endCameraDrag);
cameraZone.addEventListener("pointercancel", endCameraDrag);

document.getElementById("cameraBtn").addEventListener("click", () => {
  cameraMode = 1 - cameraMode;
  const button = document.getElementById("cameraBtn");
  button.querySelector(".camera-mode-label").textContent = cameraMode === 0 ? "3ª" : "1ª";
  button.title = cameraMode === 0 ? "Vista tercera persona" : "Vista primera persona";
  button.setAttribute("aria-label", button.title);
  updateCamera();
});
document.getElementById("pauseBtn").addEventListener("click", () => {
  paused = !paused;
  const button = document.getElementById("pauseBtn");
  button.textContent = paused ? "▶" : "Ⅱ";
  button.setAttribute("aria-label", paused ? "Reanudar" : "Pausar");
  notice.textContent = paused ? "Juego en pausa" : "Continuamos conduciendo";
  notice.style.display = "block";
  if (!paused) setTimeout(() => { if (!paused) notice.style.display = "none"; }, 1600);
});

// La ayuda permanece oculta durante la conducción; se abre solo a petición.
const helpToggle=document.getElementById("helpToggle");
const helpPanel=document.getElementById("helpPanel");
if(helpToggle&&helpPanel){
  const closeHelp=()=>{
    helpPanel.hidden=true;
    helpToggle.setAttribute("aria-label","Mostrar manual");
    helpToggle.textContent="?";
  };
  helpToggle.addEventListener("click",()=>{
    helpPanel.hidden=!helpPanel.hidden;
    helpToggle.setAttribute("aria-label",helpPanel.hidden?"Mostrar manual":"Cerrar manual");
    helpToggle.textContent=helpPanel.hidden?"?":"×";
  });
  document.getElementById("helpClose")?.addEventListener("click",closeHelp);
  document.addEventListener("keydown",event=>{if(event.key==="Escape")closeHelp();});
}
