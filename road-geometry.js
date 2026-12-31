// GTA Móstoles · geometría vial propia a partir de ejes OpenStreetMap.
// Superficies segmentadas con uniones redondeadas: evita huecos en curvas y cruces
// que aparecían al crear un único polígono largo por cada tramo de tesela.
export function createRoadGeometry(map) {
  const SOURCE = "gta-road-polygons";
  const LAYERS = ["gta-sidewalk-polygons", "gta-curb-polygons", "gta-asphalt-polygons", "gta-road-centerlines"];
  const road = {
    motorway: { width: 15.5, sidewalk: 2.2, lanes: 4 },
    trunk: { width: 13.5, sidewalk: 2.0, lanes: 4 },
    primary: { width: 12.5, sidewalk: 2.0, lanes: 4 },
    secondary: { width: 10.5, sidewalk: 1.8, lanes: 2 },
    tertiary: { width: 8.5, sidewalk: 1.7, lanes: 2 },
    street: { width: 7.0, sidewalk: 1.55, lanes: 2 },
    minor: { width: 7.0, sidewalk: 1.55, lanes: 2 },
    residential: { width: 7.0, sidewalk: 1.55, lanes: 2 },
    unclassified: { width: 6.8, sidewalk: 1.5, lanes: 2 },
    service: { width: 4.8, sidewalk: 1.25, lanes: 1 },
    living_street: { width: 5.5, sidewalk: 1.5, lanes: 1 },
    track: { width: 3.8, sidewalk: 0.8, lanes: 1 }
  };
  const CURB = 0.22, MAX_DISTANCE = 1050;
  let queued = false, forceQueued = false, lastSignature = "", lastRefresh = 0;
  const M = 111320;
  const mx = lat => M * Math.max(0.15, Math.cos(lat * Math.PI / 180));
  function local(p, origin) {
    return [(p[0] - origin[0]) * mx(origin[1]), (p[1] - origin[1]) * M];
  }
  function world(p, origin) {
    return [origin[0] + p[0] / mx(origin[1]), origin[1] + p[1] / M];
  }
  function ringFeature(points, props) {
    if (points.length < 3) return null;
    const ring = points.concat([points[0]]);
    return { type: "Feature", properties: props, geometry: { type: "Polygon", coordinates: [ring] } };
  }
  function circle(center, radius, origin, props, steps = 10) {
    const pts = [];
    for (let i = 0; i < steps; i++) {
      const a = i * Math.PI * 2 / steps;
      pts.push(world([center[0] + Math.cos(a) * radius, center[1] + Math.sin(a) * radius], origin));
    }
    return ringFeature(pts, props);
  }
  function segmentQuad(a, b, half, origin) {
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (len < 0.15) return null;
    const nx = -dy / len * half, ny = dx / len * half;
    return ringFeature([
      world([a[0] + nx, a[1] + ny], origin), world([b[0] + nx, b[1] + ny], origin),
      world([b[0] - nx, b[1] - ny], origin), world([a[0] - nx, a[1] - ny], origin)
    ], {});
  }
  function bandQuad(a, b, inner, outer, side, origin) {
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (len < 0.15) return null;
    const nx = -dy / len, ny = dx / len;
    const p = d => [a[0] + nx * d * side, a[1] + ny * d * side];
    const q = d => [b[0] + nx * d * side, b[1] + ny * d * side];
    return ringFeature([world(p(inner),origin),world(p(outer),origin),world(q(outer),origin),world(q(inner),origin)], {});
  }
  function addFeature(features, f, props) {
    if (f) { f.properties = props; features.push(f); }
  }
  function refresh(force = false) {
    queued = false;
    if (!map.isStyleLoaded() || !map.getSource("openmaptiles")) return;
    const now = performance.now();
    if (!force && now - lastRefresh < 900) return;
    lastRefresh = now;
    let sourceFeatures = [];
    try { sourceFeatures = map.querySourceFeatures("openmaptiles", { sourceLayer: "transportation" }) || []; }
    catch (_) { return; }
    const center = map.getCenter(), origin = [center.lng, center.lat];
    const seen = new Set(), features = [], centerLines = [];
    for (const f of sourceFeatures) {
      const p = f.properties || {};
      const cls = String(p.class || p.subclass || "").toLowerCase();
      const spec = road[cls];
      if (!spec || p.brunnel === "tunnel" || p.brunnel === "bridge" || p.service === "parking_aisle") continue;
      const lines = f.geometry?.type === "LineString" ? [f.geometry.coordinates]
        : f.geometry?.type === "MultiLineString" ? f.geometry.coordinates : [];
      for (const raw of lines) {
        const coords = raw.filter(x => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1]));
        if (coords.length < 2) continue;
        const mid = coords[Math.floor(coords.length / 2)];
        if (Math.hypot((mid[0]-center.lng)*mx(center.lat),(mid[1]-center.lat)*M) > MAX_DISTANCE) continue;
        const forward = coords.map(x => x[0].toFixed(5)+","+x[1].toFixed(5)).join("|");
        const reverse = coords.slice().reverse().map(x => x[0].toFixed(5)+","+x[1].toFixed(5)).join("|");
        const sig = cls + ":" + (forward < reverse ? forward : reverse);
        if (seen.has(sig)) continue;
        seen.add(sig);
        if (features.length > 6200) break;
        const pts = coords.map(x => local(x, origin));
        const half = spec.width / 2, sw = spec.sidewalk;
        const base = { class: cls, lanes: Number(p.lanes) || spec.lanes };
        for (let i=1;i<pts.length;i++) {
          const a=pts[i-1], b=pts[i];
          addFeature(features,segmentQuad(a,b,half+CURB+sw,origin),{...base,kind:"sidewalk"});
          addFeature(features,segmentQuad(a,b,half+CURB,origin),{...base,kind:"curb"});
          addFeature(features,segmentQuad(a,b,half,origin),{...base,kind:"asphalt"});
          if (i===1 || i===pts.length-1) {
            for (const point of [a,b]) {
              const key=Math.round(point[0]/3)+":"+Math.round(point[1]/3);
              const old=nodes.get(key);
              if (!old || old.radius < half) nodes.set(key,{point,radius:half,outer:half+CURB+sw,curb:half+CURB,base});
            }
          }
        }
        // Uniones redondeadas en cada vértice para que las curvas no dejen huecos.
        for (let i=0;i<pts.length;i++) {
          const point=pts[i], key=Math.round(point[0]/2)+":"+Math.round(point[1]/2);
          const props={...base,kind:"asphalt"};
          addFeature(features,circle(point,half,origin,props,12),props);
          addFeature(features,circle(point,half+CURB+sw,origin,{...base,kind:"sidewalk"},12),{...base,kind:"sidewalk"});
          addFeature(features,circle(point,half+CURB,origin,{...base,kind:"curb"},12),{...base,kind:"curb"});
          if (i>0 && i<pts.length-1) continue;
          const n=nodes.get(key);
          if(n) n.count=(n.count||0)+1;
        }
        centerLines.push({type:"Feature",properties:{class:cls,kind:"marking"},geometry:{type:"LineString",coordinates:coords}});
      }
    }
    // Remplir les nudos de intersección con una superficie de asfalto continua.
    for (const node of nodes.values()) {
      if ((node.count||0) < 3) continue;
      const props={...node.base,kind:"asphalt"};
      addFeature(features,circle(node.point,node.radius+0.35,origin,props,20),props);
    }
    for (const line of centerLines) features.push(line);
    let hash=2166136261;
    for(const key of seen) for(let i=0;i<key.length;i++){hash^=key.charCodeAt(i);hash=Math.imul(hash,16777619);}
    const signature=features.length+":"+(hash>>>0);
    if(!force && signature===lastSignature) return;
    lastSignature=signature;
    const data={type:"FeatureCollection",features};
    if(!map.getSource(SOURCE)) {
      map.addSource(SOURCE,{type:"geojson",data});
      const layers=map.getStyle().layers||[];
      const firstSymbol=layers.find(l=>l.type==="symbol"&&l.layout?.["text-field"]);
      const before=firstSymbol?.id;
      map.addLayer({id:LAYERS[0],type:"fill",source:SOURCE,filter:["==",["get","kind"],"sidewalk"],
        paint:{"fill-color":"#d0cbc2","fill-outline-color":"#b9b3aa","fill-opacity":1,"fill-antialias":true}},before);
      map.addLayer({id:LAYERS[1],type:"fill",source:SOURCE,filter:["==",["get","kind"],"curb"],
        paint:{"fill-color":"#96928a","fill-outline-color":"#77736d","fill-opacity":1}},before);
      map.addLayer({id:LAYERS[2],type:"fill",source:SOURCE,filter:["==",["get","kind"],"asphalt"],
        paint:{"fill-color":"#62696c","fill-opacity":1}},before);
      map.addLayer({id:LAYERS[3],type:"line",source:SOURCE,filter:["==",["get","kind"],"marking"],
        paint:{"line-color":["match",["get","class"],"primary","#e7d8a2","secondary","#e7e1cf","tertiary","#e8e5db","#f0eee7"],
          "line-width":["interpolate",["linear"],["zoom"],14,0.45,18,1.35],"line-opacity":0.82,
          "line-dasharray":[2.8,3.8]}},before);
    } else map.getSource(SOURCE).setData(data);
  }
  function schedule(force=false) {
    forceQueued = forceQueued || force;
    if(queued) return;
    queued=true;
    requestAnimationFrame(()=>{
      const runForce=forceQueued;
      forceQueued=false;
      refresh(runForce);
    });
  }
  const onIdle=()=>schedule(false), onMove=()=>schedule(true);
  const onSource=event=>{if(event.sourceId==="openmaptiles"&&event.isSourceLoaded)schedule(false);};
  map.on("idle",onIdle); map.on("moveend",onMove); map.on("sourcedata",onSource);
  return {refresh:()=>refresh(true),destroy(){
    map.off("idle",onIdle);map.off("moveend",onMove);map.off("sourcedata",onSource);
    for(const id of LAYERS)if(map.getLayer(id))map.removeLayer(id);
    if(map.getSource(SOURCE))map.removeSource(SOURCE);
  }};
}
