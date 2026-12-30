import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.179.1/build/three.module.js";
import { createTrafficSystem } from "./traffic.js?v=20261230-150";
import { GLTFLoader } from "https://cdn.jsdelivr.net/npm/three@0.179.1/examples/jsm/loaders/GLTFLoader.js";

// Nuevo punto de salida de pruebas en Avenida Carlos V, lejos de la glorieta problemática.
const start = { lng: -3.85372, lat: 40.31807 };
const MODEL_URL = "./Honda_Prelude_Autoescuela_Buendia_M-9419-XY.glb";
const ROUNDABOUT_BUILDING_CLEARANCE = 76;

const map = new maplibregl.Map({
  container: "map",
  style: "https://tiles.openfreemap.org/styles/liberty",
  center: [start.lng, start.lat],
  zoom: 15.1,
  pitch: 80,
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
let heading = 135, previousHeading = 135, renderHeading = 135, speed = 0, throttleInput = 0, steeringInput = 0, joystickAxis = 0, cameraMode = 0, cameraOffset = 0, cameraBearing = 0, cameraZoom = 20.25, paused = false;
const keys = new Set();
const speedEl = document.getElementById("speed");
const notice = document.getElementById("notice");
let carLayer;
const trafficSystem = createTrafficSystem(map, () => ({ ...position, heading }));

function addMinimapCollisionLayer() {
  if (!minimap.getSource("openmaptiles") || minimap.getLayer("collision-building-footprints")) return;
  minimap.addLayer({
    id: "collision-building-footprints",
    source: "openmaptiles",
    "source-layer": "building",
    type: "fill",
    minzoom: 13,
    // La misma exclusión que la capa visual: la isla central no contiene
    // edificios y tampoco debe generar colisiones invisibles.
    filter: [">=", ["distance", ["literal", { type: "Point", coordinates: [-3.850021, 40.316936] } ]], ROUNDABOUT_BUILDING_CLEARANCE],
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

// Caché espacial limitada de carreteras: conserva las teselas ya vistas
// sin acumular indefinidamente geometría ni disparar el coste de renderizado.
const roadFeatureCache = new Map();
function retainNearbyRoadFeatures(kind, features, maxItems = 900, radiusMeters = 950) {
  let cache = roadFeatureCache.get(kind);
  if (!cache) { cache = new Map(); roadFeatureCache.set(kind, cache); }
  const getPoints = feature => {
    const g = feature?.geometry;
    if (!g) return [];
    if (g.type === "LineString") return g.coordinates || [];
    if (g.type === "MultiLineString") return (g.coordinates || []).flat();
    if (g.type === "Polygon") return g.coordinates?.[0] || [];
    if (g.type === "MultiPolygon") return (g.coordinates || []).flat(2);
    return [];
  };
  for (const feature of features || []) {
    const pts = getPoints(feature);
    if (pts.length < 2) continue;
    const first = pts[0], middle = pts[Math.floor(pts.length / 2)], last = pts[pts.length - 1];
    const props = feature.properties || {};
    const key = [props.roadClass || props.kind || "", props.name || "", feature.geometry.type,
      pts.length, first[0].toFixed(5), first[1].toFixed(5),
      middle[0].toFixed(5), middle[1].toFixed(5),
      last[0].toFixed(5), last[1].toFixed(5)].join("|");
    cache.set(key, feature);
  }
  const playerLat = Number.isFinite(position?.lat) ? position.lat : 40.316936;
  const playerLng = Number.isFinite(position?.lng) ? position.lng : -3.850021;
  for (const [key, feature] of cache) {
    const pts = getPoints(feature);
    if (!pts.length) { cache.delete(key); continue; }
    const p = pts[Math.floor(pts.length / 2)];
    const north = (p[1] - playerLat) * 111320;
    const east = (p[0] - playerLng) * 111320 * Math.cos(playerLat * Math.PI / 180);
    if (Math.hypot(north, east) > radiusMeters) cache.delete(key);
  }
  while (cache.size > maxItems) cache.delete(cache.keys().next().value);
  return Array.from(cache.values());
}

function addRoadDetailLayers() {
  // Generación de calzadas y aceras a partir de los ejes viales OSM.
  // Esta función se mantiene deliberadamente independiente de monumentos,
  // glorietas y marcas viales para que un detalle secundario nunca impida
  // que se dibujen las superficies principales.
  if (!map.isStyleLoaded() || !map.getSource("openmaptiles")) return 0;

  const sourceFeatures = map.querySourceFeatures("openmaptiles", {
    sourceLayer: "transportation"
  }) || [];

  const roadFeatures = [];
  const roadLineFeatures = [];
  const sidewalkFeatures = [];
  const seen = new Set();

  const roadWidths = {
    motorway: 13, motorway_link: 7, trunk: 11, trunk_link: 6.5,
    primary: 9.5, primary_link: 6.5, secondary: 8.5, secondary_link: 6,
    tertiary: 7.5, tertiary_link: 5.2, minor: 6.5, street: 6.5,
    residential: 6.8, unclassified: 6.4, living_street: 5.8,
    service: 4.2, pedestrian: 4.0, track: 3.0,
    cycleway: 2.2, footway: 1.8, path: 1.8, steps: 1.5
  };

  const offsetLine = (line, distance) => {
    const left = [], right = [];
    for (let i = 0; i < line.length; i++) {
      const p = line[i];
      const prev = line[Math.max(0, i - 1)];
      const next = line[Math.min(line.length - 1, i + 1)];
      const lat = p[1] * Math.PI / 180;
      const cosLat = Math.max(0.1, Math.cos(lat));
      const dx = (next[0] - prev[0]) * 111320 * cosLat;
      const dy = (next[1] - prev[1]) * 111320;
      const len = Math.hypot(dx, dy) || 1;
      const ox = -(dy / len) * distance;
      const oy = (dx / len) * distance;
      left.push([p[0] + ox / (111320 * cosLat), p[1] + oy / 111320]);
      right.push([p[0] - ox / (111320 * cosLat), p[1] - oy / 111320]);
    }
    return { left, right };
  };

  // Extender unos metros los extremos de cada tramo para que los segmentos
  // consecutivos de las teselas se solapen. Evita cortes blancos en uniones
  // sin añadir discos ni ensanchar artificialmente los cruces.
  const extendRoadEnds = (line, metres = 2.4) => {
    if (!Array.isArray(line) || line.length < 2) return line;
    const out = line.map(p => [p[0], p[1]]);
    const shift = (a, b, sign) => {
      const lat = a[1] * Math.PI / 180;
      const cosLat = Math.max(0.1, Math.cos(lat));
      const dx = (b[0] - a[0]) * 111320 * cosLat;
      const dy = (b[1] - a[1]) * 111320;
      const len = Math.hypot(dx, dy) || 1;
      return [a[0] + sign * dx / len * metres / (111320 * cosLat),
        a[1] + sign * dy / len * metres / 111320];
    };
    out[0] = shift(out[0], out[1], -1);
    const last = out.length - 1;
    out[last] = shift(out[last], out[last - 1], -1);
    return out;
  };
  const polygonForLine = (line, halfWidth) => {
    if (!Array.isArray(line) || line.length < 2) return null;
    const joinedLine = extendRoadEnds(line);
    const offsets = offsetLine(joinedLine, halfWidth);
    const ring = offsets.left.concat(offsets.right.reverse());
    if (ring.length < 4) return null;
    ring.push(ring[0]);
    return ring;
  };

  for (const feature of sourceFeatures) {
    const props = feature.properties || {};
    const roadClass = String(props.class || props.subclass || "minor").toLowerCase();
    const width = roadWidths[roadClass];
    if (!width || !feature.geometry) continue;

    const geometry = feature.geometry;
    const lines = geometry.type === "LineString" ? [geometry.coordinates] :
      geometry.type === "MultiLineString" ? geometry.coordinates : [];

    for (const line of lines) {
      if (!Array.isArray(line) || line.length < 2) continue;
      const middle = line[Math.floor(line.length/2)];
      const middleNorth = (middle[1]-40.316936)*111320;
      const middleEast = (middle[0]+3.850021)*111320*Math.cos(40.316936*Math.PI/180);
      const nearRoundabout = Math.hypot(middleNorth,middleEast)<105;
      const clean = line.filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
      if (clean.length < 2) continue;
      const key = roadClass + ":" + clean.map(p => p[0].toFixed(6) + "," + p[1].toFixed(6)).join("|");
      if (seen.has(key)) continue;
      seen.add(key);

      const roadProps = { roadClass, name: props.name || "" };
      // V137: guardar el eje vial como línea continua. Los polígonos buffer
      // independientes de cada tesela crean cintas separadas y huecos blancos
      // en cruces; una línea ancha con joins redondeados conecta las uniones.
      roadLineFeatures.push({
        type: "Feature",
        properties: { roadClass, widthMeters: width, name: props.name || "" },
        geometry: { type: "LineString", coordinates: clean }
      });
      const ring = polygonForLine(clean, width / 2);
      if (ring) roadFeatures.push({
        type: "Feature",
        properties: roadProps,
        geometry: { type: "Polygon", coordinates: [ring] }
      });

      // V134: no añadir discos por vértice. Se solapaban y generaban
      // círculos visibles y ensanchamientos artificiales en cada segmento.

      // En la zona intervenida se conserva la misma calzada gris de las calles
      // buenas, pero se suprimen las aceras paralelas artificiales que forman
      // el bordillo y las cuñas superpuestas.
      if (nearRoundabout) continue;
      // Aceras en calles urbanas. No se generan en caminos, carriles bici
      // ni vías peatonales para evitar duplicar su propia superficie.
      if (["motorway","motorway_link","trunk","trunk_link","track","cycleway","footway","path","steps","pedestrian"].includes(roadClass)) continue;
      const sidewalkWidth = ["primary","primary_link","secondary","secondary_link"].includes(roadClass) ? 1.65 :
        ["tertiary","tertiary_link","minor","street","residential","unclassified"].includes(roadClass) ? 1.25 : 1.0;
      const offsets = offsetLine(clean, width / 2 + sidewalkWidth / 2);
      for (const side of [-1, 1]) {
        const inner = offsetLine(clean, width / 2);
        const outer = offsetLine(clean, width / 2 + sidewalkWidth);
        // Las dos líneas de borde deben pertenecer al mismo lado del eje.
        // Mezclar left/right crea polígonos cruzados y los rellenos desaparecen.
        const ringSide = side === 1
          ? inner.left.concat(outer.left.slice().reverse())
          : inner.right.concat(outer.right.slice().reverse());
        if (ringSide.length < 4) continue;
        ringSide.push(ringSide[0]);
        sidewalkFeatures.push({
          type: "Feature",
          properties: { roadClass, name: props.name || "" },
          geometry: { type: "Polygon", coordinates: [ringSide] }
        });
      }
    }
  }

  // Conservar carreteras ya vistas y sumar solo geometrías nuevas. La caché
  // está limitada por distancia y cantidad para evitar el tirón de V154.
  const stableRoadFeatures = retainNearbyRoadFeatures("road-surfaces", roadFeatures, 850, 950);
  const stableRoadLines = retainNearbyRoadFeatures("road-lines", roadLineFeatures, 850, 950);
  const stableSidewalks = retainNearbyRoadFeatures("sidewalks", sidewalkFeatures, 650, 850);
  const roadData = { type: "FeatureCollection", features: stableRoadFeatures };
  const roadLineData = { type: "FeatureCollection", features: stableRoadLines };
  const sidewalkData = { type: "FeatureCollection", features: stableSidewalks };

  // V141: recuperar aceras y representar zonas verdes del mapa OSM para
  // eliminar el aspecto de terreno vacío. Se limita a parques/jardines,
  // césped, plazas ajardinadas y zonas recreativas.
  const landuseFeatures = (map.querySourceFeatures("openmaptiles", {
    sourceLayer: "landuse"
  }) || []).filter(feature => {
    const cls = String(feature.properties?.class || feature.properties?.subclass || "").toLowerCase();
    return ["park","garden","grass","meadow","village_green","recreation_ground",
      "playground","golf_course","pitch","cemetery","forest","wood"].includes(cls) &&
      feature.geometry && ["Polygon","MultiPolygon"].includes(feature.geometry.type);
  }).map(feature => ({
    type: "Feature",
    properties: { kind: String(feature.properties?.class || feature.properties?.subclass || "grass").toLowerCase() },
    geometry: feature.geometry
  }));
  const landuseData = { type: "FeatureCollection", features: landuseFeatures };
  if (!map.getSource("mostoles-landcover")) {
    map.addSource("mostoles-landcover", { type: "geojson", data: landuseData });
    map.addLayer({
      id: "mostoles-landcover", type: "fill", source: "mostoles-landcover",
      paint: {
        "fill-color": ["match", ["get", "kind"],
          "park", "#b6c99c", "garden", "#bfd0a5", "grass", "#c5d5ad",
          "meadow", "#c8d6ad", "village_green", "#b8ca9d",
          "recreation_ground", "#bdd0a4", "playground", "#c6cba8",
          "golf_course", "#b6cb9b", "pitch", "#a9c49b",
          "cemetery", "#b9c9a6", "forest", "#a8bf96", "wood", "#a8bf96",
          "#c5d5ad"],
        "fill-opacity": 0.88
      }
    });
  } else {
    map.getSource("mostoles-landcover").setData(landuseData);
    if (!map.getLayer("mostoles-landcover")) map.addLayer({
      id: "mostoles-landcover", type: "fill", source: "mostoles-landcover",
      paint: { "fill-color": "#bfd0a5", "fill-opacity": 0.88 }
    });
  }
  const nativeRoadLayer = (map.getStyle().layers || []).find(layer =>
    layer.source === "openmaptiles" && layer["source-layer"] === "transportation"
  );
  if (nativeRoadLayer && map.getLayer("mostoles-landcover")) map.moveLayer("mostoles-landcover", nativeRoadLayer.id);
  if (map.getLayer("mostoles-sidewalk-surfaces")) {
    map.setLayoutProperty("mostoles-sidewalk-surfaces", "visibility", "visible");
    map.moveLayer("mostoles-sidewalk-surfaces", nativeRoadLayer?.id);
  }
  // Ejes discontinuos blancos para las vías principales, como en la señalización real.
  const markingFeatures = sourceFeatures.flatMap(feature => {
    const props = feature.properties || {};
    const cls = String(props.class || props.subclass || "").toLowerCase();
    // Marcas longitudinales solo en vías principales: en calles locales
    // estrechas una línea central continua de guiones parece una etiqueta o
    // una raya arbitraria, no señalización real.
    if (!["primary","secondary","tertiary"].includes(cls) || !feature.geometry) return [];
    const sampleLine = feature.geometry.type === "LineString" ? feature.geometry.coordinates :
      feature.geometry.type === "MultiLineString" ? feature.geometry.coordinates[0] : [];
    const edgeLines = feature.geometry.type === "LineString" ? [feature.geometry.coordinates] :
      feature.geometry.type === "MultiLineString" ? feature.geometry.coordinates : [];
    const touchesEditedArea = edgeLines.some(line => line.some(point => {
      const north = (point[1]-40.316936)*111320;
      const east = (point[0]+3.850021)*111320*Math.cos(40.316936*Math.PI/180);
      return Math.hypot(north,east)<105;
    }));
    if (touchesEditedArea) return [];
    const lines = feature.geometry.type === "LineString" ? [feature.geometry.coordinates] :
      feature.geometry.type === "MultiLineString" ? feature.geometry.coordinates : [];
    return lines.filter(line => Array.isArray(line) && line.length > 1).map(line => ({
      type: "Feature", properties: { roadClass: cls }, geometry: { type: "LineString", coordinates: line }
    }));
  });
  // Pasos peatonales: las vías OSM etiquetadas como footway/crossing
  // se convierten en bandas blancas transversales, no en líneas de acera.
  const crosswalkFeatures = [];
  const markingOrigin = [-3.850021,40.316936];
  const toLocal = ([lng,lat]) => [
    (lng - markingOrigin[0]) * 111320 * Math.cos(markingOrigin[1] * Math.PI / 180),
    (lat - markingOrigin[1]) * 111320
  ];
  const fromLocal = ([east,north]) => [
    markingOrigin[0] + east / (111320 * Math.cos(markingOrigin[1] * Math.PI / 180)),
    markingOrigin[1] + north / 111320
  ];
  for (const feature of sourceFeatures) {
    const props = feature.properties || {};
    const cls = String(props.class || "").toLowerCase();
    const sub = String(props.subclass || "").toLowerCase();
    if (cls !== "footway" || !sub.includes("crossing") || !feature.geometry) continue;
    const lines = feature.geometry.type === "LineString" ? [feature.geometry.coordinates] :
      feature.geometry.type === "MultiLineString" ? feature.geometry.coordinates : [];
    for (const line of lines) {
      if (!Array.isArray(line) || line.length < 2) continue;
      const pts = line.map(toLocal);
      let total = 0;
      const lengths = [0];
      for (let i=1;i<pts.length;i++) { total += Math.hypot(pts[i][0]-pts[i-1][0],pts[i][1]-pts[i-1][1]); lengths.push(total); }
      if (total < 2 || total > 30) continue;
      const dx=pts[pts.length-1][0]-pts[0][0], dy=pts[pts.length-1][1]-pts[0][1];
      const len=Math.hypot(dx,dy)||1, px=-dy/len, py=dx/len;
      const count=Math.max(4,Math.min(9,Math.floor(total/1.05)));
      for(let stripe=0;stripe<count;stripe++) {
        const d=(stripe+.5)*total/count;
        let seg=1; while(seg<lengths.length-1&&lengths[seg]<d) seg++;
        const span=lengths[seg]-lengths[seg-1]||1, f=(d-lengths[seg-1])/span;
        const x=pts[seg-1][0]+(pts[seg][0]-pts[seg-1][0])*f;
        const y=pts[seg-1][1]+(pts[seg][1]-pts[seg-1][1])*f;
        const half=2.1;
        crosswalkFeatures.push({
          type:"Feature",properties:{kind:"crosswalk"},
          geometry:{type:"LineString",coordinates:[
            fromLocal([x-px*half,y-py*half]),fromLocal([x+px*half,y+py*half])
          ]}
        });
      }
    }
  }
  const stableMarkings = retainNearbyRoadFeatures("markings", markingFeatures, 420, 800);
  const markingData = { type: "FeatureCollection", features: stableMarkings };
  const roadEdgeFeatures = sourceFeatures.flatMap(feature => {
    const props = feature.properties || {};
    const cls = String(props.class || props.subclass || "").toLowerCase();
    const halfWidth = roadWidths[cls] ? roadWidths[cls] / 2 - 0.28 : 0;
    if (halfWidth < 1.7 || !feature.geometry) return [];
    const sampleLine = feature.geometry.type === "LineString" ? feature.geometry.coordinates :
      feature.geometry.type === "MultiLineString" ? feature.geometry.coordinates[0] : [];
    if (sampleLine?.length) {
      const mid = sampleLine[Math.floor(sampleLine.length/2)];
      const north = (mid[1]-40.316936)*111320;
      const east = (mid[0]+3.850021)*111320*Math.cos(40.316936*Math.PI/180);
      if (Math.hypot(north,east)<88) return [];
    }
    const lines = feature.geometry.type === "LineString" ? [feature.geometry.coordinates] :
      feature.geometry.type === "MultiLineString" ? feature.geometry.coordinates : [];
    return lines.flatMap(line => {
      if (!Array.isArray(line) || line.length < 2) return [];
      const clean = line.filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
      if (clean.length < 2) return [];
      const edge = offsetLine(clean, halfWidth);
      return [edge.left, edge.right].map(coordinates => ({
        type: "Feature", properties: { roadClass: cls },
        geometry: { type: "LineString", coordinates }
      }));
    });
  });
  const stableRoadEdges = retainNearbyRoadFeatures("road-edges", roadEdgeFeatures, 650, 850);
  const roadEdgeData = { type: "FeatureCollection", features: stableRoadEdges };

  if (!map.getSource("mostoles-sidewalk-surfaces")) {
    map.addSource("mostoles-sidewalk-surfaces", { type: "geojson", data: sidewalkData });
    map.addLayer({
      id: "mostoles-sidewalk-surfaces",
      type: "fill",
      source: "mostoles-sidewalk-surfaces",
      paint: { "fill-color": "#d2cfc6", "fill-opacity": 0.94, "fill-outline-color": "#aaa69c" }
    });
  } else {
    map.getSource("mostoles-sidewalk-surfaces").setData(sidewalkData);
    map.setLayoutProperty("mostoles-sidewalk-surfaces", "visibility", "visible");
  }

  // Calzada principal V137: una sola red de líneas gruesas con uniones
  // redondeadas. Se dibuja debajo de las marcas y evita huecos entre buffers.
  if (!map.getSource("mostoles-road-centerlines")) {
    map.addSource("mostoles-road-centerlines", { type: "geojson", data: roadLineData });
  } else {
    map.getSource("mostoles-road-centerlines").setData(roadLineData);
  }
  if (!map.getLayer("mostoles-road-centerlines-casing")) map.addLayer({
    id: "mostoles-road-centerlines-casing", type: "line", source: "mostoles-road-centerlines",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": "#4d5355",
      "line-width": ["*", ["get", "widthMeters"], ["interpolate", ["linear"], ["zoom"], 14.5, 1.25, 17, 2.55, 20, 4.55, 21, 5.1]],
      "line-opacity": 1
    }
  });
  if (!map.getLayer("mostoles-road-centerlines")) map.addLayer({
    id: "mostoles-road-centerlines", type: "line", source: "mostoles-road-centerlines",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": [
        "match", ["get", "roadClass"],
        "motorway", "#66696b", "trunk", "#696c6e",
        "primary", "#707477", "secondary", "#74787a",
        "tertiary", "#777b7d", "minor", "#7b7f81",
        "street", "#7b7f81", "residential", "#7b7f81",
        "unclassified", "#7d8183", "living_street", "#85898b",
        "service", "#85898b", "pedestrian", "#92928d",
        "track", "#918d7e", "cycleway", "#858e83",
        "footway", "#c9c6bd", "path", "#c9c6bd", "steps", "#c9c6bd",
        "#7b7f81"
      ],
      "line-width": ["*", ["get", "widthMeters"], ["interpolate", ["linear"], ["zoom"], 14.5, 1.05, 17, 2.35, 20, 4.25, 21, 4.8]],
      "line-opacity": 1
    }
  });
  map.setLayoutProperty("mostoles-road-centerlines-casing", "visibility", "visible");
  map.setLayoutProperty("mostoles-road-centerlines", "visibility", "visible");

  if (!map.getSource("mostoles-road-surfaces")) {
    map.addSource("mostoles-road-surfaces", { type: "geojson", data: roadData });
    map.addLayer({
      id: "mostoles-road-surfaces",
      type: "fill",
      source: "mostoles-road-surfaces",
      paint: {
        "fill-color": [
          "match", ["get", "roadClass"],
          "motorway", "#66696b", "trunk", "#696c6e",
          "primary", "#707477", "secondary", "#74787a",
          "tertiary", "#777b7d", "minor", "#7b7f81",
          "street", "#7b7f81", "residential", "#7b7f81",
          "unclassified", "#7d8183", "living_street", "#85898b",
          "service", "#85898b", "pedestrian", "#92928d",
          "track", "#918d7e", "cycleway", "#858e83",
          "footway", "#c9c6bd", "path", "#c9c6bd", "steps", "#c9c6bd",
          "#7b7f81"
        ],
        "fill-opacity": 1,
        "fill-outline-color": "#3e4448"
      }
    });
  } else {
    map.getSource("mostoles-road-surfaces").setData(roadData);
    map.setLayoutProperty("mostoles-road-surfaces", "visibility", "visible");
  }

  if (!map.getSource("mostoles-road-markings")) {
    map.addSource("mostoles-road-markings", { type: "geojson", data: markingData });
    map.addLayer({
      id: "mostoles-road-markings-casing", type: "line", source: "mostoles-road-markings",
      layout: { "line-cap": "butt", "line-join": "round" },
      paint: {
        "line-color": "#55595a",
        "line-width": ["interpolate", ["linear"], ["zoom"], 15, 1.6, 18, 2.4, 21, 3.2],
        "line-opacity": 0.68,
        "line-dasharray": [3.2, 2.8]
      }
    });
    map.addLayer({
      id: "mostoles-road-markings", type: "line", source: "mostoles-road-markings",
      layout: { "line-cap": "butt", "line-join": "round" },
      paint: {
        "line-color": "#fffdf5",
        "line-width": ["interpolate", ["linear"], ["zoom"], 15, 1.0, 18, 1.6, 21, 2.2],
        "line-opacity": 0.92,
        "line-dasharray": [3.2, 2.8]
      }
    });
  } else {
    map.getSource("mostoles-road-markings").setData(markingData);
  }
  // Recuperar las capas aunque una actualización de estilo haya conservado
  // la fuente GeoJSON pero eliminado alguna de sus capas de dibujo.
  if (!map.getLayer("mostoles-road-markings-casing")) map.addLayer({
    id:"mostoles-road-markings-casing",type:"line",source:"mostoles-road-markings",
    layout:{"line-cap":"butt","line-join":"round"},
    paint:{"line-color":"#45494b","line-width":["interpolate",["linear"],["zoom"],15,2.4,18,3.8,21,5.0],"line-opacity":0.92,"line-dasharray":[3.2,2.0]}
  });
  if (!map.getLayer("mostoles-road-markings")) map.addLayer({
    id:"mostoles-road-markings",type:"line",source:"mostoles-road-markings",
    layout:{"line-cap":"butt","line-join":"round"},
    paint:{"line-color":"#fffdf5","line-width":["interpolate",["linear"],["zoom"],15,1.3,18,2.2,21,3.0],"line-opacity":1,"line-dasharray":[3.2,2.0]}
  });
  for (const id of ["mostoles-road-markings-casing","mostoles-road-markings"]) {
    map.setLayoutProperty(id,"visibility","visible");
  }
  if (!map.getSource("mostoles-crosswalk-markings")) {
    map.addSource("mostoles-crosswalk-markings",{type:"geojson",data:{type:"FeatureCollection",features:crosswalkFeatures}});
  } else map.getSource("mostoles-crosswalk-markings").setData({type:"FeatureCollection",features:crosswalkFeatures});
  if (!map.getLayer("mostoles-crosswalk-markings")) map.addLayer({
    id:"mostoles-crosswalk-markings",type:"line",source:"mostoles-crosswalk-markings",
    layout:{"line-cap":"butt","line-join":"round"},
    paint:{"line-color":"#fffdf5","line-width":["interpolate",["linear"],["zoom"],15,2.0,18,3.0,21,4.0],"line-opacity":0.98}
  });
  if (!map.getSource("mostoles-road-edges")) {
    map.addSource("mostoles-road-edges", { type: "geojson", data: roadEdgeData });
  } else {
    map.getSource("mostoles-road-edges").setData(roadEdgeData);
  }
  if (!map.getLayer("mostoles-road-edges-casing")) map.addLayer({
    id: "mostoles-road-edges-casing", type: "line", source: "mostoles-road-edges",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": "#55595a",
      "line-width": ["interpolate", ["linear"], ["zoom"], 15, 0.8, 18, 1.25, 21, 1.65],
      "line-opacity": 0.32
    }
  });
  if (!map.getLayer("mostoles-road-edges")) map.addLayer({
    id: "mostoles-road-edges", type: "line", source: "mostoles-road-edges",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": "#c9cbc8",
      "line-width": ["interpolate", ["linear"], ["zoom"], 15, 0.45, 18, 0.75, 21, 1.0],
      "line-opacity": 0.48
    }
  });

  // Las cintas poligonales antiguas y las aceras offset se ocultan:
  // la nueva red de ejes continuos dibuja el asfalto sin huecos ni parches.
  // V139: conservar el asfalto poligonal como respaldo visible. La red
  // de ejes continuos se superpone, pero no sustituye la superficie completa:
  // en algunas teselas el source devuelve geometrías parciales y deja el mapa
  // blanco si se ocultan los polígonos de calzada.
  if (map.getLayer("mostoles-road-surfaces")) {
    map.setLayoutProperty("mostoles-road-surfaces", "visibility", "visible");
    // La superficie de asfalto debe quedar por encima de las capas base
    // del mapa y de los edificios, pero por debajo de las etiquetas.
    if (firstLabel) map.moveLayer("mostoles-road-surfaces", firstLabel.id);
  }
  for (const id of ["mostoles-sidewalk-surfaces",
    "mostoles-road-edges-casing", "mostoles-road-edges"]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
  }

  // Glorieta real de referencia en C. Simón Hernández.
  // El punto de salida permanece al norte de la glorieta; el centro se ha
  // fijado con las coordenadas del lugar mostrado en las imágenes aéreas.
  const roundaboutCenter = [-3.850021, 40.316936];
  const metersToLngLat = (east, north) => [
    roundaboutCenter[0] + east / (111320 * Math.cos(roundaboutCenter[1] * Math.PI / 180)),
    roundaboutCenter[1] + north / 111320
  ];
  const circleRing = (radius, clockwise = false) => {
    const coords = [];
    for (let n = 0; n < 128; n++) {
      const angle = (clockwise ? -1 : 1) * 2 * Math.PI * n / 128;
      coords.push(metersToLngLat(Math.cos(angle) * radius, Math.sin(angle) * radius));
    }
    coords.push(coords[0]);
    return coords;
  };
  const circleFeature = (radius, kind) => ({
    type: "Feature",
    properties: { kind },
    geometry: { type: "Polygon", coordinates: [circleRing(radius)] }
  });
  // Calzada circular de la glorieta: anillo asfaltado de dos carriles.
  // El anillo tiene un hueco interior para que la isleta verde quede visible.
  const roundaboutRoad = {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      properties: { kind: "roundabout-road" },
      geometry: {
        type: "Polygon",
        coordinates: [
          circleRing(61.5, false),
          circleRing(43.5, true)
        ]
      }
    }]
  };
  // Tres carriles circulares: dos líneas discontinuas a radios
  // equivalentes a tres bandas de unos seis metros cada una.
  // Tres carriles circulares de 6 m, conservados solo sobre el anillo real.
  const roundaboutLaneDivider = {
    type: "FeatureCollection",
    features: [49.5, 55.5].map((radius, index) => ({
      type: "Feature",
      properties: { kind: "lane-divider", laneBoundary: index + 1 },
      geometry: { type: "LineString", coordinates: circleRing(radius, false) }
    }))
  };
  // Bordillo exterior de la calzada, más discreto que el interior.
  const outerRoundaboutCurb = {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      properties: { kind: "outer-curb" },
      geometry: { type: "LineString", coordinates: circleRing(61.5, false) }
    }]
  };
  // Los accesos NO se reconstruyen con rectángulos artificiales.
  // Se conservan las calzadas, medianas y alineaciones de los ejes OSM
  // generados arriba en mostoles-road-surfaces. La geometría personalizada
  // empieza únicamente en el anillo de la glorieta.
  const grassIsland = { type: "FeatureCollection", features: [circleFeature(43.5, "grass")] };
  const innerPlaza = { type: "FeatureCollection", features: [circleFeature(20.5, "plaza")] };
  // Montículo central de hormigón de la glorieta. Se construye en anillos
  // escalonados para aproximar la ladera inclinada visible en Street View.
  const fountainHill = {
    type: "FeatureCollection",
    features: [
      { type: "Feature", properties: { height: 1.0, base: 0.0, tone: "slope" },
        geometry: { type: "Polygon", coordinates: [circleRing(20.5), circleRing(16.0, true)] } },
      { type: "Feature", properties: { height: 2.2, base: 1.0, tone: "slope" },
        geometry: { type: "Polygon", coordinates: [circleRing(16.0), circleRing(12.0, true)] } },
      { type: "Feature", properties: { height: 3.5, base: 2.2, tone: "slope" },
        geometry: { type: "Polygon", coordinates: [circleRing(12.0), circleRing(8.0, true)] } },
      { type: "Feature", properties: { height: 4.4, base: 3.5, tone: "summit" },
        geometry: { type: "Polygon", coordinates: [circleRing(8.0)] } }
    ]
  };
  const centralFeature = { type: "FeatureCollection", features: [
    circleFeature(7.0, "central-art"),
    circleFeature(5.8, "central-ring"),
    circleFeature(2.6, "fountain")
  ] };
  // Esculturas de la glorieta: palmeras metálicas y torre alta.
  const rectangleFeature = (east, north, width, depth, angle, base, height, color) => {
    const ca = Math.cos(angle), sa = Math.sin(angle);
    const corners = [[-width/2,-depth/2],[width/2,-depth/2],[width/2,depth/2],[-width/2,depth/2]];
    const ring = corners.map(([x,y]) => metersToLngLat(
      east + x*ca - y*sa, north + x*sa + y*ca
    ));
    ring.push(ring[0]);
    return {
      type: "Feature",
      properties: { base, height, color },
      geometry: { type: "Polygon", coordinates: [ring] }
    };
  };
  const sculptureFeatures = [];
  // Cinco palmeras metálicas tipo diente de león, repartidas por la ladera.
  const palmPositions = [
    [-12.5, 2.0], [-6.0, 10.5], [2.0, 12.5], [10.5, 7.0], [12.0, -5.0]
  ];
  for (let p = 0; p < palmPositions.length; p++) {
    const [east, north] = palmPositions[p];
    const base = p === 2 ? 3.0 : 2.2;
    const top = p === 2 ? 13.5 : 10.5;
    sculptureFeatures.push(rectangleFeature(east, north, 0.22, 0.22, 0, base, top, "#666b69"));
    // Radios finos que forman la copa esférica metálica.
    for (let ray = 0; ray < 24; ray++) {
      const angle = 2 * Math.PI * ray / 24;
      const r0 = 0.12, r1 = 2.0;
      const points = [
        [east + Math.cos(angle)*r0, north + Math.sin(angle)*r0],
        [east + Math.cos(angle+0.035)*r1, north + Math.sin(angle+0.035)*r1],
        [east + Math.cos(angle-0.035)*r1, north + Math.sin(angle-0.035)*r1]
      ].map(([x,y]) => metersToLngLat(x,y));
      points.push(points[0]);
      sculptureFeatures.push({
        type: "Feature",
        properties: { base: top - 0.5, height: top + 0.35, color: "#777d7a" },
        geometry: { type: "Polygon", coordinates: [points] }
      });
    }
  }
  // Torre metálica alta con cuatro montantes, travesaños y remate superior.
  const towerEast = 1.5, towerNorth = -1.5, towerBase = 4.4, towerHeight = 25.0;
  for (const [dx,dy] of [[-0.65,-0.65],[0.65,-0.65],[0.65,0.65],[-0.65,0.65]]) {
    sculptureFeatures.push(rectangleFeature(towerEast+dx,towerNorth+dy,0.16,0.16,0,towerBase,towerHeight,"#555c5b"));
  }
  for (let level = 1; level < 9; level++) {
    const z = towerBase + level * 2.25;
    for (const side of [-1,1]) {
      sculptureFeatures.push(rectangleFeature(towerEast,towerNorth+side*0.65,1.35,0.10,0,z,z+0.12,"#626967"));
      sculptureFeatures.push(rectangleFeature(towerEast+side*0.65,towerNorth,0.10,1.35,0,z,z+0.12,"#626967"));
    }
  }
  sculptureFeatures.push(rectangleFeature(towerEast,towerNorth,1.8,1.8,0,towerBase+towerHeight,towerBase+towerHeight+2.2,"#b8b8b2"));
  const roundaboutSculptures = { type: "FeatureCollection", features: sculptureFeatures };

  const curbSegments = { type: "FeatureCollection", features: [] };
  for (let n = 0; n < 96; n++) {
    const a0 = 2 * Math.PI * n / 96;
    const a1 = 2 * Math.PI * (n + 1) / 96;
    const p0 = metersToLngLat(Math.cos(a0) * 43.9, Math.sin(a0) * 43.9);
    const p1 = metersToLngLat(Math.cos(a1) * 43.9, Math.sin(a1) * 43.9);
    curbSegments.features.push({
      type: "Feature",
      properties: { curb: n % 2 === 0 ? "blue" : "white" },
      geometry: { type: "LineString", coordinates: [p0, p1] }
    });
  }
  const addOrUpdateGeoJSON = (id, data, layer) => {
    if (!map.getSource(id)) {
      map.addSource(id, { type: "geojson", data });
      map.addLayer({ ...layer, id, source: id });
    } else {
      map.getSource(id).setData(data);
      if (!map.getLayer(id)) map.addLayer({ ...layer, id, source: id });
    }
  };
  addOrUpdateGeoJSON("mostoles-roundabout-road", roundaboutRoad, {
    type: "fill",
    paint: {
      "fill-color": "#747779",
      "fill-opacity": 1,
      "fill-outline-color": "#4c5051"
    }
  });
  addOrUpdateGeoJSON("mostoles-roundabout-lane-divider-casing", roundaboutLaneDivider, {
    type: "line",
    layout: { "line-cap": "butt", "line-join": "round" },
    paint: {
      "line-color": "#4b5052",
      "line-width": ["interpolate", ["linear"], ["zoom"], 15, 4.0, 18, 5.5, 20, 6.5],
      "line-dasharray": [3.2, 1.8],
      "line-opacity": 0.95
    }
  });
  addOrUpdateGeoJSON("mostoles-roundabout-lane-divider", roundaboutLaneDivider, {
    type: "line",
    layout: { "line-cap": "butt", "line-join": "round" },
    paint: {
      "line-color": "#fffdf5",
      "line-width": ["interpolate", ["linear"], ["zoom"], 15, 2.5, 18, 3.5, 20, 4.5],
      "line-dasharray": [3.2, 1.8],
      "line-opacity": 1
    }
  });
  addOrUpdateGeoJSON("mostoles-roundabout-outer-curb", outerRoundaboutCurb, {
    type: "line",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": "#eeeae1",
      "line-width": ["interpolate", ["linear"], ["zoom"], 15, 1.8, 18, 3.2, 20, 4.0],
      "line-opacity": 1
    }
  });
  addOrUpdateGeoJSON("mostoles-roundabout-grass", grassIsland, {
    type: "fill",
    paint: { "fill-color": "#557b3d", "fill-opacity": 1, "fill-outline-color": "#3e5f30" }
  });
  addOrUpdateGeoJSON("mostoles-roundabout-inner-plaza", innerPlaza, {
    type: "fill",
    paint: { "fill-color": "#a9a397", "fill-opacity": 1, "fill-outline-color": "#777268" }
  });
  addOrUpdateGeoJSON("mostoles-roundabout-fountain-hill", fountainHill, {
    type: "fill-extrusion",
    paint: {
      "fill-extrusion-color": [
        "match", ["get", "tone"],
        "summit", "#b8b2a5",
        "#a9a397"
      ],
      "fill-extrusion-base": ["get", "base"],
      "fill-extrusion-height": ["get", "height"],
      "fill-extrusion-opacity": 1
    }
  });
  addOrUpdateGeoJSON("mostoles-roundabout-sculptures", roundaboutSculptures, {
    type: "fill-extrusion",
    paint: {
      "fill-extrusion-color": ["get", "color"],
      "fill-extrusion-base": ["get", "base"],
      "fill-extrusion-height": ["get", "height"],
      "fill-extrusion-opacity": 1
    }
  });
  addOrUpdateGeoJSON("mostoles-roundabout-central-feature", centralFeature, {
    type: "fill",
    paint: {
      "fill-color": ["match", ["get", "kind"],
        "central-art", "#8d8171", "central-ring", "#c5bca9",
        "fountain", "#b8c5c6", "#a9a397"],
      "fill-opacity": 1,
      "fill-outline-color": "#6d665d"
    }
  });
  addOrUpdateGeoJSON("mostoles-roundabout-curb", curbSegments, {
    type: "line",
    layout: { "line-cap": "butt", "line-join": "round" },
    paint: {
      "line-color": ["match", ["get", "curb"], "blue", "#176fc2", "#f4f1e8"],
      "line-width": ["interpolate", ["linear"], ["zoom"], 15, 2.2, 18, 4.0, 20, 5.2],
      "line-opacity": 1
    }
  });

  // Retirar la reconstrucción artificial anterior de la glorieta.
  // La calzada y sus accesos proceden de OSM; solo se conserva una isleta
  // central compacta para no invadir los carriles ni dejar bordillos falsos.
  for (const id of [
    "mostoles-roundabout-road",
    "mostoles-roundabout-lane-divider-casing",
    "mostoles-roundabout-lane-divider",
    "mostoles-roundabout-outer-curb",
    "mostoles-roundabout-inner-plaza",
    "mostoles-roundabout-fountain-hill",
    "mostoles-roundabout-central-feature",
    "mostoles-roundabout-sculptures",
    "mostoles-roundabout-curb"
  ]) if (map.getLayer(id)) map.setLayoutProperty(id,"visibility","none");
  const compactIsland = {type:"FeatureCollection",features:[circleFeature(39,"grass")]};
  if (map.getSource("mostoles-roundabout-grass")) {
    // Eliminar la mancha verde artificial: se conserva el mapa base inferior.
    map.getSource("mostoles-roundabout-grass").setData({type:"FeatureCollection",features:[]});
    if (map.getLayer("mostoles-roundabout-grass")) map.setLayoutProperty("mostoles-roundabout-grass","visibility","none");
  }
  // La isleta y la fuente se dibujan primero. Después se recuperan
  // las superficies viales OSM por encima: así los accesos reales cortan
  // la isleta donde corresponde y nunca quedan tapados por el círculo.
  for (const id of [
    "mostoles-roundabout-grass"
  ]) if (map.getLayer(id)) map.moveLayer(id);

  // Aceras debajo del asfalto; calzadas, bordes y marcas sobre la isleta
  // para mantener abiertos los accesos y la geometría real de cada entrada.
  if (map.getLayer("mostoles-sidewalk-surfaces")) map.moveLayer("mostoles-sidewalk-surfaces");
  if (map.getLayer("mostoles-road-surfaces")) map.moveLayer("mostoles-road-surfaces");
  for (const id of ["mostoles-road-edges-casing","mostoles-road-edges","mostoles-road-markings-casing","mostoles-road-markings"]) {
    if (map.getLayer(id)) map.moveLayer(id);
  }
  // Las dos divisiones discontinuas de los tres carriles quedan arriba.
  // No dejar ningún resto de la glorieta artificial antigua encima del mapa.
  for (const id of [
    "mostoles-roundabout-road",
    "mostoles-roundabout-lane-divider-casing",
    "mostoles-roundabout-lane-divider",
    "mostoles-roundabout-outer-curb",
    "mostoles-roundabout-grass",
    "mostoles-roundabout-inner-plaza",
    "mostoles-roundabout-fountain-hill",
    "mostoles-roundabout-central-feature",
    "mostoles-roundabout-sculptures",
    "mostoles-roundabout-curb"
  ]) if (map.getLayer(id)) map.setLayoutProperty(id,"visibility","none");
  const symbols = (map.getStyle().layers || []).filter(layer => layer.type === "symbol");
  for (let i = symbols.length - 1; i >= 0; i--) {
    if (map.getLayer(symbols[i].id)) map.moveLayer(symbols[i].id);
  }

  // V131: conservar las calzadas y sus marcas, pero retirar los polígonos
  // de acera y los bordes paralelos generados desde cada eje. En curvas y
  // cruces esos offsets se solapan y producen cuñas blancas y dobles líneas.
  // El mapa base aporta la acera; la capa de calzada propia garantiza asfalto.
  for (const id of [
    "mostoles-sidewalk-surfaces",
    "mostoles-road-edges-casing",
    "mostoles-road-edges"
  ]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
  }

  // Diagnóstico visible temporal: confirma si el vector tile entrega ejes.
  if (roadFeatures.length === 0) {
    notice.textContent = "Mapa vial: esperando datos de calles…";
  } else {
    notice.textContent = "Calles cargadas: " + roadFeatures.length + " tramos · aceras: " + sidewalkFeatures.length;
  }
  notice.style.display = "block";
  window.setTimeout(() => { if (notice.textContent.startsWith("Calles cargadas:") || notice.textContent.startsWith("Mapa vial:")) notice.style.display = "none"; }, 4000);

  return roadFeatures.length;
}

function add3DBuildings() {
  if (!map.getSource("openmaptiles") || map.getLayer("mostoles-3d-buildings")) return;
  const label = map.getStyle().layers.find(layer =>
    layer.type === "symbol" && layer.layout && layer.layout["text-field"]);
  // Evitar que las extrusiones de edificios invadan la glorieta:
  // el círculo central está reservado para la isleta ajardinada y la fuente.
  const islandCenter = [-3.850021, 40.316936];
  const islandRadius = ROUNDABOUT_BUILDING_CLEARANCE;
  const islandRing = [];
  for (let i = 0; i <= 64; i++) {
    const angle = (i / 64) * Math.PI * 2;
    const east = Math.cos(angle) * islandRadius;
    const north = Math.sin(angle) * islandRadius;
    islandRing.push([
      islandCenter[0] + east / (111320 * Math.cos(islandCenter[1] * Math.PI / 180)),
      islandCenter[1] + north / 111320
    ]);
  }
  map.addLayer({
    id: "mostoles-3d-buildings", source: "openmaptiles", "source-layer": "building",
    type: "fill-extrusion", minzoom: 14,
    filter: [">=", ["distance", ["literal", { type: "Point", coordinates: islandCenter }]], islandRadius],
    paint: {
      // Fachadas menos uniformes: tonos suaves por uso del edificio.
      "fill-extrusion-color": [
        "match", ["get", "class"],
        "commercial", "#b8aa9b",
        "industrial", "#a9afb2",
        "school", "#c0b49f",
        "public", "#b8b8ad",
        "apartments", "#b2b7b5",
        "house", "#c1b6a8",
        "office", "#aeb9c0",
        "#b5b8b5"
      ],
      "fill-extrusion-height": ["min",
        ["coalesce", ["get", "render_height"],
          ["*", ["coalesce", ["get", "building:levels"], 2.4], 2.9], 7],
        24],
      "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
      "fill-extrusion-opacity": 0.97,
      "fill-extrusion-vertical-gradient": true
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
    // V140: recuperar las carreteras nativas del estilo Liberty. Las capas
    // OSM originales ya contienen geometría de calzada, anchuras y uniones
    // coherentes; los buffers propios fragmentados se ocultan por completo.
    try { map.setLayoutProperty(layer.id, "visibility", "visible"); } catch (_) {}
  }

  // Las capas de calzada propia deben quedar por encima de edificios y
  // debajo de las etiquetas: evita que extrusiones o polígonos de terreno
  // oculten el asfalto cuando la cámara se inclina.
  const firstLabel = (map.getStyle().layers || []).find(layer => layer.type === "symbol");
  // No mezclar la red nativa con los antiguos buffers propios: sus
  // geometrías parciales generan cintas angulares y cruces desproporcionados.
  // V142: los polígonos buffer por tesela quedan apagados, pero se
  // recupera la calzada continua de líneas gruesas con uniones redondeadas.
  // Esas líneas sí se generan a partir de los ejes OSM y evitan las cintas
  // poligonales partidas que vimos en V138.
  // V143: recuperar la superficie de asfalto generada desde los ejes OSM.
  // Los polígonos dan cuerpo a la calzada; las líneas redondeadas cosen los
  // segmentos y las marcas se dibujan encima.
  for (const id of ["mostoles-road-edges-casing", "mostoles-road-edges"]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
  }
  if (map.getLayer("mostoles-road-surfaces")) {
    map.setLayoutProperty("mostoles-road-surfaces", "visibility", "visible");
  }
  for (const id of ["mostoles-road-centerlines-casing", "mostoles-road-centerlines",
    "mostoles-road-markings-casing", "mostoles-road-markings", "mostoles-crosswalk-markings"]) {
    if (map.getLayer(id)) {
      map.setLayoutProperty(id, "visibility", "visible");
      if (firstLabel) map.moveLayer(id, firstLabel.id);
    }
  }
  // V144: aceras debajo del asfalto, nunca por encima de la calzada.
  const firstNativeRoad = (map.getStyle().layers || []).find(layer =>
    layer.source === "openmaptiles" && layer["source-layer"] === "transportation"
  );
  if (map.getLayer("mostoles-sidewalk-surfaces")) {
    map.setLayoutProperty("mostoles-sidewalk-surfaces", "visibility", "visible");
    if (firstNativeRoad) map.moveLayer("mostoles-sidewalk-surfaces", firstNativeRoad.id);
    else if (firstLabel) map.moveLayer("mostoles-sidewalk-surfaces", firstLabel.id);
    try {
      map.setPaintProperty("mostoles-sidewalk-surfaces", "fill-color", "#c5c1b7");
      map.setPaintProperty("mostoles-sidewalk-surfaces", "fill-opacity", 0.96);
      map.setPaintProperty("mostoles-sidewalk-surfaces", "fill-outline-color", "#a9a59b");
    } catch (_) {}
  }

  // Evitar que los nombres de calles se impriman encima del asfalto:
  // los nombres siguen disponibles en el minimapa, pero no ensucian la vista de conducción.
  for (const layer of (map.getStyle().layers || [])) {
    const sourceLayer = String(layer["source-layer"] || "").toLowerCase();
    const id = String(layer.id || "").toLowerCase();
    const textField = JSON.stringify(layer.layout?.["text-field"] ?? "").toLowerCase();
    const isRoadText = sourceLayer.includes("transportation") ||
      sourceLayer.includes("road") || sourceLayer.includes("street") ||
      id.includes("road") || id.includes("street") || id.includes("highway") ||
      (textField.includes("name") && (sourceLayer.includes("transportation") || id.includes("label")));
    if (layer.type === "symbol" && isRoadText) {
      try {
        map.setLayoutProperty(layer.id, "visibility", "none");
        map.setPaintProperty(layer.id, "text-opacity", 0);
        map.setPaintProperty(layer.id, "icon-opacity", 0);
      } catch (_) {}
    }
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
  // Escala visual del vehículo ajustada para que tenga presencia de coche
  // jugable en pantalla, manteniendo proporciones internas y colisiones.
  root.scale.setScalar(1.16);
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
// No ejecutar bringMapDetailsToFront desde "styledata": esa función cambia
// visibilidad y orden de capas, lo que vuelve a disparar "styledata" en MapLibre.
// Repetirlo provoca un bucle de actualizaciones y el mapa termina desapareciendo.
// Las capas base se preparan en "load"; las capas dinámicas se ordenan al crearse.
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
  // Las teselas cambian continuamente al conducir. Reconstruir todas las
  // capas GeoJSON a cada pequeño desplazamiento provoca tirones y vacía
  // temporalmente la red. Actualizar solo tras un desplazamiento amplio y
  // cuando el mapa esté quieto.
  if (Math.hypot(north, east) < 110) return;
  if (roadDetailUpdateTimer) return;
  roadDetailUpdateTimer = window.setTimeout(() => {
    roadDetailUpdateTimer = 0;
    if (!map.loaded() || !map.isSourceLoaded("openmaptiles")) return;
    addRoadDetailLayers();
    lastRoadDetailUpdate = { ...position };
  }, 1300);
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
  const distance = cameraMode === 0 ? 17.2 : 0;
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
    // Perspectiva menos cenital, con más horizonte y profundidad de calle.
    pitch: cameraMode === 0 ? 58 : 68,
    zoom: cameraMode === 0 ? 19.8 : Math.max(17, Math.min(21.5, cameraZoom - 1.2))
  });
}

function hitsBuilding(lat, lng, direction) {
  // Zona de la glorieta: el antiguo edificio fue retirado del escenario.
  // Ignorar huellas vectoriales antiguas que el proveedor aún pueda devolver.
  const roundaboutNorth = (lat - 40.316936) * 111320;
  const roundaboutEast = (lng + 3.850021) * 111320 *
    Math.cos(40.316936 * Math.PI / 180);
  if (Math.hypot(roundaboutNorth, roundaboutEast) < ROUNDABOUT_BUILDING_CLEARANCE) return false;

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
  const steeringTarget = Math.abs(joystickAxis) > 0.12 ? joystickAxis : (left === right ? 0 : (left ? -1 : 1));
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

  // La isleta ajardinada de la glorieta es una zona no transitable.
  // Evitar que el coche atraviese el bordillo y acabe sobre el césped.
  const islandCenter = { lng: -3.850021, lat: 40.316936 };
  const islandNorth = (boundedLat - islandCenter.lat) * 111320;
  const islandEast = (boundedLng - islandCenter.lng) *
    111320 * Math.cos(islandCenter.lat * Math.PI / 180);
  const nextIslandDistance = Math.hypot(islandNorth, islandEast);
  const currentNorth = (position.lat - islandCenter.lat) * 111320;
  const currentEast = (position.lng - islandCenter.lng) *
    111320 * Math.cos(islandCenter.lat * Math.PI / 180);
  const currentIslandDistance = Math.hypot(currentNorth, currentEast);
  const enteringGrassIsland = nextIslandDistance < 39.5 &&
    nextIslandDistance < currentIslandDistance;

  // Las consultas de colisión al mapa son costosas en móviles.
  // Se realizan a 4 Hz; la física y el movimiento siguen actualizándose
  // en cada paso para evitar tirones durante la aceleración.
  collisionTimer += dt;
  let blocked = false;
  if (collisionTimer >= 0.25) {
    collisionTimer = 0;
    blocked = hitsBuilding(boundedLat, boundedLng, heading);
  }
  if (!blocked && !enteringGrassIsland) {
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
    trafficSystem.update(frameDt);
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

const driveJoystick = document.getElementById("driveJoystick");
const joystickKnob = document.getElementById("joystickKnob");
let joystickPointer = null;
function resetDriveJoystick() {
  joystickAxis = 0;
  joystickPointer = null;
  if (joystickKnob) joystickKnob.style.transform = "translate(0px, 0px)";
  driveJoystick?.classList.remove("active");
}
function updateDriveJoystick(event) {
  if (!driveJoystick || !joystickKnob) return;
  const rect = driveJoystick.getBoundingClientRect();
  const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
  const max = rect.width * 0.34;
  let dx = event.clientX - cx, dy = event.clientY - cy;
  const length = Math.hypot(dx, dy);
  if (length > max) { dx = dx / length * max; dy = dy / length * max; }
  joystickAxis = Math.max(-1, Math.min(1, dx / max));
  joystickKnob.style.transform = `translate(${dx}px, ${dy}px)`;
}
driveJoystick?.addEventListener("pointerdown", event => {
  event.preventDefault();
  joystickPointer = event.pointerId;
  driveJoystick.setPointerCapture?.(event.pointerId);
  driveJoystick.classList.add("active");
  updateDriveJoystick(event);
});
driveJoystick?.addEventListener("pointermove", event => {
  if (event.pointerId !== joystickPointer) return;
  event.preventDefault();
  updateDriveJoystick(event);
});
for (const type of ["pointerup","pointercancel","lostpointercapture"]) {
  driveJoystick?.addEventListener(type, event => {
    if (type === "lostpointercapture" || event.pointerId === joystickPointer) resetDriveJoystick();
  });
}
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
document.getElementById("trafficBtn")?.addEventListener("click", () => {
  const button = document.getElementById("trafficBtn");
  const active = button.dataset.active !== "true";
  button.dataset.active = String(active);
  trafficSystem.setEnabled(active);
  button.setAttribute("aria-label", active ? "Tráfico activado" : "Tráfico desactivado");
  button.title = active ? "Tráfico activado" : "Tráfico desactivado";
  button.textContent = active ? "🚗" : "🚫";
  notice.textContent = active ? "Tráfico urbano activado" : "Tráfico urbano desactivado";
  notice.style.display = "block";
  setTimeout(() => { notice.style.display = "none"; }, 1600);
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


// Los controles del juego no deben abrir el menú nativo de selección/copia de Android.
const gameControlSelector = ".controls, .controls *, .top-actions, .top-actions *, .traffic-toggle, .help-toggle, .help, .help *, .map-picker, .map-picker *";
document.addEventListener("contextmenu", (event) => {
  if (event.target instanceof Element && event.target.closest(gameControlSelector)) event.preventDefault();
}, { capture: true });
document.addEventListener("selectstart", (event) => {
  if (event.target instanceof Element && event.target.closest(gameControlSelector)) event.preventDefault();
}, { capture: true });
