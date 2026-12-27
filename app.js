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
  fadeDuration: 0,
  crossSourceCollisions: false,
  renderWorldCopies: false,
  maxTileCacheSize: 48,
  maxPitch: 85,
});
const minimap = new maplibregl.Map({
  container: "minimap",
  style: "https://tiles.openfreemap.org/styles/liberty",
  center: [start.lng, start.lat],
  zoom: 16.2,
  interactive: false,
  attributionControl: false,
});

let position = { ...start };
let renderPosition = { ...start };
let previousPosition = { ...start };
let heading = 135, previousHeading = 135, renderHeading = 135, speed = 0, throttleInput = 0, steeringInput = 0, cameraMode = 0, cameraOffset = 0, cameraBearing = 0, paused = false;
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
  if (!map.isStyleLoaded()) return;
  if (!map.getSource("esri-world-imagery")) {
    map.addSource("esri-world-imagery", {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
      ],
      tileSize: 256,
      maxzoom: 19,
      attribution: "Imagery Sources: Esri, Maxar, Earthstar Geographics, and the GIS User Community"
    });
  }
  if (!map.getLayer("esri-satellite-base")) {
    const layers = map.getStyle().layers || [];
    const firstSymbol = layers.find(layer => layer.type === "symbol");
    // Colocar la imagen por encima de las capas de suelo vectoriales,
    // que eran las que estaban tapando la fotografía satelital.
    map.addLayer({
      id: "esri-satellite-base",
      type: "raster",
      source: "esri-world-imagery",
      paint: { "raster-opacity": 1, "raster-fade-duration": 0 }
    });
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
        if (closeMeters > 7 && !tag.includes("roundabout")) continue;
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

  const source = map.getSource("mostoles-road-surfaces");
  const sidewalkSource = map.getSource("mostoles-sidewalk-surfaces");
  if (source && sidewalkSource) {
    const data = toRoadPolygons();
    source.setData({
      type: "FeatureCollection",
      features: data.features.filter(feature => !String(feature.id || "").includes(":sidewalk:"))
    });
    sidewalkSource.setData({
      type: "FeatureCollection",
      features: data.features.filter(feature => String(feature.id || "").includes(":sidewalk:"))
    });
  }
  if (map.getLayer("mostoles-road-surfaces") && map.getLayer("mostoles-sidewalk-surfaces")) {
    map.moveLayer("mostoles-sidewalk-surfaces", "mostoles-road-surfaces");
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
  // Orden visual: calzada, marcas viales y coche.
  // La calzada se mueve primero para no tapar las líneas centrales.
  if (map.getLayer("mostoles-road-surfaces") && map.getLayer("mostoles-lane-markings")) {
    map.moveLayer("mostoles-road-surfaces", "mostoles-lane-markings");
  }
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
    type: "fill-extrusion", minzoom: 13,
    paint: {
      "fill-extrusion-color": "#a9b5bd",
      "fill-extrusion-height": ["coalesce", ["get", "render_height"],
        ["*", ["coalesce", ["get", "building:levels"], 2], 3], 6],
      "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
      "fill-extrusion-opacity": 0.88
    }
  });
}

function bringMapDetailsToFront() {
  const symbols = map.getStyle().layers.filter(layer => layer.type === "symbol");
  // Reinsertar símbolos en orden inverso para conservar su jerarquía visual.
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

  const renderer = new THREE.WebGLRenderer({
    canvas: map.getCanvas(), context: map.painter.context.gl, antialias: true
  });
  renderer.autoClear = false;

  const loader = new GLTFLoader();
  loader.load(MODEL_URL, gltf => {
    const model = gltf.scene;
    const bounds = new THREE.Box3().setFromObject(model);
    const size = new THREE.Vector3();
    bounds.getSize(size);
    const longest = Math.max(size.x, size.y, size.z) || 1;
    model.scale.setScalar(4.55 / longest);
    // El GLB del Prelude usa Y como eje vertical; MapLibre/Three.js aquí
    // necesitan Z vertical. Convertimos el modelo antes de medirlo y añadir luces.
    model.rotation.x = Math.PI / 2;
    model.updateMatrixWorld(true);
    const scaledBounds = new THREE.Box3().setFromObject(model);
    const center = new THREE.Vector3();
    scaledBounds.getCenter(center);
    model.position.sub(center);
    // Convert the model's upright Y axis to the map's ground plane.
    // El GLB ya viene con el eje vertical correcto; no aplicar giro que lo deje de canto.
    root.add(model);

    // Detalles colocados a partir de las dimensiones reales del GLB.
    // Detectamos automáticamente si el largo del coche está en X o en Y;
    // así evitamos que los pilotos queden sobre el techo o en los laterales.
    const dims = scaledBounds.getSize(new THREE.Vector3());
    const min = scaledBounds.min.clone();
    const max = scaledBounds.max.clone();
    const lengthAxis = dims.x >= dims.y ? "x" : "y";
    const length = Math.max(dims[lengthAxis], 0.1);
    const width = Math.max(dims[lengthAxis === "x" ? "y" : "x"], 0.1);
    const height = Math.max(dims.z, 0.1);
    const halfLength = length * 0.5;
    const halfWidth = width * 0.5;
    const zLamp = min.z + height * 0.43;
    const lampDepth = Math.max(0.055, length * 0.025);
    const lampHeight = Math.max(0.075, height * 0.18);
    const lampWidth = Math.max(0.18, width * 0.30);
    const sideAxis = lengthAxis === "x" ? "y" : "x";
    const makeEndPart = (material, along, side, z, longSize, sideSize, tallSize) => {
      const geometry = lengthAxis === "x"
        ? new THREE.BoxGeometry(longSize, sideSize, tallSize)
        : new THREE.BoxGeometry(sideSize, longSize, tallSize);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position[lengthAxis] = along;
      mesh.position[sideAxis] = side;
      mesh.position.z = z;
      root.add(mesh);
      return mesh;
    };
    const lampWhite = new THREE.MeshStandardMaterial({
      color: 0xf5f7fa, emissive: 0x20242a, emissiveIntensity: 0.12,
      roughness: 0.24, metalness: 0.12
    });
    const lampRed = new THREE.MeshStandardMaterial({
      color: 0xb51220, emissive: 0x260307, emissiveIntensity: 0.12,
      roughness: 0.28, metalness: 0.05
    });
    const dark = new THREE.MeshStandardMaterial({ color: 0x111820, roughness: 0.5 });
    const plate = new THREE.MeshStandardMaterial({ color: 0xf4f3e9, roughness: 0.4 });
    // Frontal: dos faros blancos en el extremo delantero del modelo (-eje largo).
    for (const side of [-halfWidth * 0.58, halfWidth * 0.58]) {
      makeEndPart(lampWhite, -halfLength * 0.96, side, zLamp,
        lampWidth, lampDepth, lampHeight);
      makeEndPart(lampRed, halfLength * 0.96, side, zLamp,
        lampWidth, lampDepth, lampHeight);
    }
    // Parrilla delantera y matrícula/panel trasero, todos pegados a los paragolpes.
    makeEndPart(dark, -halfLength * 0.975, 0, min.z + height * 0.32,
      width * 0.52, lampDepth * 1.15, Math.max(0.045, height * 0.08));
    makeEndPart(plate, halfLength * 0.985, 0, min.z + height * 0.30,
      width * 0.28, lampDepth * 1.2, Math.max(0.035, height * 0.065));
    // No se añaden piezas sobre el techo: se conserva la silueta del GLB original.
    notice.textContent = "Honda Prelude 3D cargado · M-9419-XY";
    notice.style.display = "block";
    setTimeout(() => notice.style.display = "none", 3500);
    map.triggerRepaint();
  }, undefined, error => {
    console.error("No se pudo cargar el Honda 3D", error);
    notice.textContent = "No se pudo cargar el coche 3D";
    notice.style.display = "block";
  });

  return {
    id: "honda-prelude-3d",
    type: "custom",
    renderingMode: "3d",
    onAdd() {},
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

map.on("load", () => {
  addSatelliteImagery();
  addRoadDetailLayers();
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
    scheduleRoadDetailBuild();
  }
});
// Las geometrías de carreteras se construyen cuando los mosaicos vectoriales
// ya están cargados. Antes de ese momento querySourceFeatures devuelve vacío.
let roadBuildTimer = 0;
let roadDetailsReady = false;
function scheduleRoadDetailBuild() {
  if (!map.isStyleLoaded() || !map.getSource("openmaptiles") || roadBuildTimer) return;
  roadBuildTimer = window.setTimeout(() => {
    roadBuildTimer = 0;
    if (!map.isStyleLoaded() || !map.isSourceLoaded("openmaptiles")) return;
    addRoadDetailLayers();
    roadDetailsReady = true;
    lastRoadDetailUpdate = { ...position };
  }, 650);
}
map.on("sourcedata", event => {
  if (event.sourceId === "openmaptiles" && event.isSourceLoaded) scheduleRoadDetailBuild();
});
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
  if (Math.hypot(north, east) < 150) return;
  if (roadDetailUpdateTimer) return;
  roadDetailUpdateTimer = window.setTimeout(() => {
    roadDetailUpdateTimer = 0;
    if (!map.loaded()) return;
    addRoadDetailLayers();
    lastRoadDetailUpdate = { ...position };
  }, 900);
}
map.on("moveend", refreshRoadDetailsWhenNeeded);
// "idle" garantiza que los mosaicos visibles ya terminaron de cargarse.
// Es el punto fiable para crear las calzadas y aceras iniciales.
map.on("idle", () => {
  if (roadDetailsReady || !map.isStyleLoaded() || !map.isSourceLoaded("openmaptiles")) return;
  addRoadDetailLayers();
  roadDetailsReady = true;
  lastRoadDetailUpdate = { ...position };
});

let minimapCameraTimer = 0, cameraRenderTimer = 0;
function updateCamera(dt = 1 / 60) {
  // Limitar las actualizaciones de cámara evita forzar un render completo
  // de MapLibre en cada fotograma en móviles.
  cameraRenderTimer += dt;
  if (cameraRenderTimer < 1 / 30) return;
  cameraRenderTimer %= 1 / 30;
  minimapCameraTimer += dt;
  if (minimapCameraTimer >= 1.0) {
    minimapCameraTimer = 0;
    if (minimap && minimap.loaded()) minimap.setCenter([position.lng, position.lat]);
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
    pitch: cameraMode === 0 ? 78 : 82,
    zoom: cameraMode === 0 ? 21.2 : 18.8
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
  position:"fixed", right:"0", top:"145px", bottom:"155px", width:"50%",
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
