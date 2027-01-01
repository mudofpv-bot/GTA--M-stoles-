import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.179.1/build/three.module.js";
import { createTrafficSystem } from "./traffic.js?v=20261231-218";
import { createRoadGeometry } from "./road-geometry.js?v=20261231-217";
import { createCityWorldLayer } from "./city-world.js?v=20261231-222";
import { GLTFLoader } from "https://cdn.jsdelivr.net/npm/three@0.179.1/examples/jsm/loaders/GLTFLoader.js";

// Nuevo punto de salida de pruebas en Avenida Carlos V, lejos de la glorieta problemática.
const start = { lng: -3.85372, lat: 40.31807 };
const MODEL_URL = "./Honda_Prelude_Autoescuela_Buendia_M-9419-XY.glb";
const ROUNDABOUT_BUILDING_CLEARANCE = 76;

const map = new maplibregl.Map({
  container: "map",
  style: "https://tiles.openfreemap.org/styles/bright",
  center: [start.lng, start.lat],
  zoom: 15.1,
  pitch: 80,
  bearing: 0,
  antialias: false,
  // En móviles de alta densidad, dibujar a DPR 3 multiplica por nueve
  // los píxeles frente a DPR 1.5. Limitamos resolución interna para ganar FPS.
  // En móviles, limitar el framebuffer a 1.25 evita renderizar más de 2x los píxeles necesarios.
  pixelRatio: Math.min(window.devicePixelRatio || 1, window.innerWidth < 900 ? 1.25 : 1.5),
  fadeDuration: 0,
  crossSourceCollisions: false,
  renderWorldCopies: false,
  maxTileCacheSize: 24,
  maxPitch: 85,
});
const minimap = new maplibregl.Map({
  container: "minimap",
  style: "https://tiles.openfreemap.org/styles/bright",
  center: [start.lng, start.lat],
  zoom: 16.2,
  pixelRatio: 1,
  interactive: true,
  attributionControl: false,
});

let position = { ...start };
let renderPosition = { ...start };
let previousPosition = { ...start };
let heading = 135, previousHeading = 135, renderHeading = 135, speed = 0, throttleInput = 0, steeringInput = 0, joystickAxis = 0, cameraMode = 0, cameraOffset = 0, cameraBearing = 135, cameraZoom = 20.25, paused = false;
const keys = new Set();
const speedEl = document.getElementById("speed");
const notice = document.getElementById("notice");
let carLayer;
const trafficSystem = createTrafficSystem(map, () => ({ ...position, heading, speed, onPedestrianHit: () => { speed *= 0.48; throttleInput = 0; } }));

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

function addRoadDetailLayers() {
  // V158: desactivado intencionadamente. La red de carreteras se dibuja
  // desde las capas vectoriales nativas de OpenMapTiles. No consultar teselas
  // para reconstruir polígonos GeoJSON: sus segmentos no forman una red
  // continua y su actualización provoca picos de CPU y desaparición de vías.
  return 0;
}

let roadGeometrySystem = null;
function addDrivingRoadLayers() {
  if (!map.getSource("openmaptiles")) return false;
  if (!roadGeometrySystem) roadGeometrySystem = createRoadGeometry(map);
  roadGeometrySystem.refresh();
  // Retirar las antiguas bandas lineales: las superficies poligonales
  // independientes de calzada, bordillo y acera son ahora la representación.
  for (const id of ["gta-road-sidewalk-band", "gta-road-curb-edge", "gta-road-surface", "gta-road-center-markings"]) {
    if (map.getLayer(id)) map.removeLayer(id);
  }
  return true;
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
    id: "mostoles-building-footprints", source: "openmaptiles", "source-layer": "building",
    type: "fill", minzoom: 13,
    filter: ["!", ["within", ["literal", { type: "Polygon", coordinates: [islandRing] }]]],
    paint: {
      "fill-color": "#9c9387",
      "fill-opacity": 0.22,
      "fill-outline-color": "#756f68"
    }
  }, label?.id);
  // Contorno fino de las cubiertas: rompe la apariencia de bloques lisos.
  if (!map.getLayer("mostoles-building-outlines")) {
    map.addLayer({
      id: "mostoles-building-outlines", source: "openmaptiles", "source-layer": "building",
      type: "line", minzoom: 14,
      filter: ["!", ["within", ["literal", { type: "Polygon", coordinates: [islandRing] }]]],
      paint: {
        "line-color": "#625d55",
        "line-opacity": 0.38,
        "line-width": ["interpolate", ["linear"], ["zoom"], 14, 0.25, 18, 0.75, 21, 1.15]
      }
    }, label?.id);
  }
  // Arbolado OSM: icono volumétrico sencillo, solo cuando hay puntos de árbol.
  try {
    const treeFeatures = map.querySourceFeatures("openmaptiles", { sourceLayer: "poi" }) || [];
    const hasTrees = treeFeatures.some(f => {
      const p = f.properties || {};
      return p.class === "tree" || p.subclass === "tree";
    });
    if (hasTrees && !map.hasImage("gta-tree-crown")) {
      const canvas = document.createElement("canvas");
      canvas.width = 64; canvas.height = 64;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "rgba(24,35,23,.28)";
      ctx.beginPath(); ctx.ellipse(32,43,23,12,0,0,Math.PI*2); ctx.fill();
      ctx.fillStyle = "#70563a"; ctx.fillRect(28,31,8,24);
      ctx.fillStyle = "#315c37";
      ctx.beginPath(); ctx.arc(32,25,20,0,Math.PI*2); ctx.fill();
      ctx.fillStyle = "#477a43";
      ctx.beginPath(); ctx.arc(23,21,11,0,Math.PI*2); ctx.fill();
      ctx.beginPath(); ctx.arc(39,18,10,0,Math.PI*2); ctx.fill();
      ctx.fillStyle = "rgba(173,202,119,.55)";
      ctx.beginPath(); ctx.arc(25,15,5,0,Math.PI*2); ctx.fill();
      map.addImage("gta-tree-crown", canvas, { pixelRatio: 2 });
    }
    if (hasTrees && !map.getLayer("mostoles-osm-trees") && map.hasImage("gta-tree-crown")) {
      map.addLayer({
        id: "mostoles-osm-trees", type: "symbol", source: "openmaptiles", "source-layer": "poi",
        minzoom: 15.2,
        filter: ["any", ["==", ["get", "class"], "tree"], ["==", ["get", "subclass"], "tree"]],
        layout: {
          "icon-image": "gta-tree-crown",
          "icon-size": ["interpolate", ["linear"], ["zoom"], 15.2, 0.42, 18, 0.82, 21, 1.12],
          "icon-anchor": "bottom",
          "icon-pitch-alignment": "map",
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": false,
          "icon-ignore-placement": false
        },
        paint: { "icon-opacity": 0.96 }
      });
    }
  } catch (error) {
    console.warn("Arbolado OSM no disponible en las teselas actuales", error);
  }
  map.addLayer({
    id: "mostoles-3d-buildings", source: "openmaptiles", "source-layer": "building",
    type: "fill-extrusion", minzoom: 13,
    // Excluir edificios dentro de la isleta con un polígono GeoJSON válido.
    // La expresión distance anterior tenía un único argumento y detenía addLayer().
    filter: ["!", ["within", ["literal", { type: "Polygon", coordinates: [islandRing] }]]],
    paint: {
      // Fachadas menos uniformes: tonos suaves por uso del edificio.
      "fill-extrusion-color": [
        "match", ["get", "class"],
        "commercial", "#a78369",
        "industrial", "#89969b",
        "school", "#b39a70",
        "public", "#aaa493",
        "apartments", "#9aa9a5",
        "house", "#b79a83",
        "office", "#879eaa",
        "retail", "#b18d76",
        "warehouse", "#92999a",
        "#a9a69c"
      ],
      "fill-extrusion-height": ["min",
        ["max", 4.5,
          ["coalesce", ["get", "render_height"],
            ["*", ["coalesce", ["to-number", ["get", "building:levels"]], 2.8], 3.15], 8]],
        58],
      "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
      "fill-extrusion-opacity": 0.98,
      "fill-extrusion-vertical-gradient": true
    }
  });
}

function tuneCityPalette() {
  if (!map.isStyleLoaded()) return;
  for (const layer of map.getStyle().layers || []) {
    const id = String(layer.id || "").toLowerCase();
    if (layer.type === "fill" && /(park|grass|wood|forest|green|garden|landcover)/.test(id)) {
      try { map.setPaintProperty(layer.id, "fill-color", "#a9bd91"); map.setPaintProperty(layer.id, "fill-opacity", 0.88); } catch (_) {}
    }
  }
}
function bringMapDetailsToFront() {
  if (!map.isStyleLoaded()) return;
  // No alterar el orden nativo de OpenFreeMap/MapLibre. El estilo ya ordena
  // correctamente fondos, rellenos de calzada, bordillos, puentes y símbolos.
  // Solo apagamos restos de las antiguas superficies GeoJSON personalizadas.
  const obsoleteRoadLayers = [
    "mostoles-road-surfaces", "mostoles-road-edges-casing", "mostoles-road-edges",
    "mostoles-road-centerlines-casing", "mostoles-road-centerlines",
    "mostoles-road-markings-casing", "mostoles-road-markings",
    "mostoles-crosswalk-markings", "mostoles-sidewalk-surfaces"
  ];
  for (const id of obsoleteRoadLayers) {
    if (map.getLayer(id)) {
      try { map.setLayoutProperty(id, "visibility", "none"); } catch (_) {}
    }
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
  const paint = new THREE.MeshStandardMaterial({ color: 0xaebbc4, metalness: 0.68, roughness: 0.31 });
  const paintLight = new THREE.MeshStandardMaterial({ color: 0xd4dce1, metalness: 0.64, roughness: 0.30 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x142737, metalness: 0.24, roughness: 0.22 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x101215, roughness: 0.92 });
  const alloy = new THREE.MeshStandardMaterial({ color: 0xcbd3d8, metalness: 0.82, roughness: 0.25 });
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
  // Carrocería del Prelude: silueta baja y afinada con pasos de rueda
  // redondeados, en lugar de un bloque rectangular.
  const bodyShape = new THREE.Shape();
  bodyShape.moveTo(-0.72,-2.16);
  bodyShape.quadraticCurveTo(-0.88,-2.12,-0.89,-1.82);
  bodyShape.lineTo(-0.91,-1.48);
  bodyShape.quadraticCurveTo(-0.98,-1.28,-0.98,-1.02);
  bodyShape.lineTo(-0.98,1.25);
  bodyShape.quadraticCurveTo(-0.96,1.63,-0.79,1.91);
  bodyShape.quadraticCurveTo(-0.70,2.13,-0.43,2.17);
  bodyShape.lineTo(0.43,2.17);
  bodyShape.quadraticCurveTo(0.70,2.13,0.79,1.91);
  bodyShape.quadraticCurveTo(0.96,1.63,0.98,1.25);
  bodyShape.lineTo(0.98,-1.02);
  bodyShape.quadraticCurveTo(0.98,-1.28,0.91,-1.48);
  bodyShape.lineTo(0.89,-1.82);
  bodyShape.quadraticCurveTo(0.88,-2.12,0.72,-2.16);
  bodyShape.closePath();
  const bodyGeometry=new THREE.ExtrudeGeometry(bodyShape,{depth:0.48,bevelEnabled:true,bevelSegments:3,steps:1,bevelSize:0.055,bevelThickness:0.045,curveSegments:8});
  bodyGeometry.translate(0,0,0.34);
  body.add(new THREE.Mesh(bodyGeometry,paint));
  // Capó y maletero con superficies suavemente redondeadas.
  const hoodShape=new THREE.Shape();
  hoodShape.moveTo(-0.77,-2.02);hoodShape.quadraticCurveTo(0,-2.18,0.77,-2.02);
  hoodShape.lineTo(0.78,-1.02);hoodShape.quadraticCurveTo(0,-0.94,-0.78,-1.02);hoodShape.closePath();
  const hood=new THREE.Mesh(new THREE.ShapeGeometry(hoodShape,8),paintLight);
  hood.position.z=0.865;body.add(hood);
  const trunkShape=new THREE.Shape();
  trunkShape.moveTo(-0.77,1.55);trunkShape.quadraticCurveTo(0,1.76,0.77,1.55);
  trunkShape.lineTo(0.70,2.06);trunkShape.quadraticCurveTo(0,2.14,-0.70,2.06);trunkShape.closePath();
  const trunk=new THREE.Mesh(new THREE.ShapeGeometry(trunkShape,8),paintLight);
  trunk.position.z=0.865;body.add(trunk);
  addBox(1.82,0.20,0.16,black,0,-2.17,0.42);
  addBox(1.82,0.20,0.16,black,0,2.17,0.42);
  // Habitáculo coupé con techo perfilado y luneta trasera inclinada.
  const cabinShape=new THREE.Shape();
  cabinShape.moveTo(-0.70,-0.92);cabinShape.quadraticCurveTo(-0.66,-1.02,-0.49,-1.02);
  cabinShape.lineTo(0.49,-1.02);cabinShape.quadraticCurveTo(0.66,-1.02,0.70,-0.92);
  cabinShape.lineTo(0.68,0.80);cabinShape.quadraticCurveTo(0.64,1.02,0.47,1.04);
  cabinShape.lineTo(-0.47,1.04);cabinShape.quadraticCurveTo(-0.64,1.02,-0.68,0.80);cabinShape.closePath();
  const cabinMesh=new THREE.Mesh(new THREE.ExtrudeGeometry(cabinShape,{depth:0.39,bevelEnabled:true,bevelSegments:3,bevelSize:0.035,bevelThickness:0.035,curveSegments:8}),paint);
  cabinMesh.position.set(0,0.02,0.99);body.add(cabinMesh);
  addBox(1.20,0.035,1.30,paintLight,0,0.02,1.405);
  addBox(1.22,0.035,0.11,glass,0,-0.96,1.25,-0.28);
  addBox(1.22,0.035,0.11,glass,0,1.00,1.25,0.28);
  // Cristales laterales y pilares oscuros, sin piezas que sobresalgan del techo.
  for (const side of [-1,1]) {
    addBox(0.035,0.40,1.12,glass,side*0.735,0.02,1.17);
    addBox(0.07,0.58,0.09,black,side*0.76,-0.78,1.18);
    addBox(0.07,0.58,0.09,black,side*0.76,0.83,1.18);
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
  // Retrovisores compactos, pegados a la carrocería para evitar
  // las antiguas "aletas" que sobresalían de forma exagerada.
  for (const side of [-1,1]) {
    addBox(0.10,0.045,0.10,black,side*0.83,-0.79,1.19);
    addBox(0.13,0.085,0.18,paintLight,side*0.91,-0.79,1.22);
    // Tirador de puerta y pequeño intermitente lateral.
    addBox(0.025,0.035,0.16,alloy,side*0.90,0.18,0.79);
    addBox(0.025,0.06,0.10,whiteLamp,side*0.90,-1.72,0.72);
  }
  // Ópticas traseras más anchas, con intermitente y luz de marcha atrás.
  const tailRed=new THREE.MeshStandardMaterial({color:0xb51220,emissive:0x240207,roughness:0.24});
  const tailClear=new THREE.MeshStandardMaterial({color:0xe6e5d9,emissive:0x171717,roughness:0.22});
  for(const x of [-0.56,0.56]) {
    addBox(0.49,0.16,0.055,tailRed,x,2.185,0.69);
    addBox(0.15,0.10,0.018,tailClear,x+(x<0?0.17:-0.17),2.218,0.69);
  }
  addBox(1.12,0.045,0.025,black,0,2.205,0.53);
  addBox(0.56,0.10,0.035,plateMat,0,2.224,0.50);
  // Tercera luz de freno y pequeños reflectantes del paragolpes.
  addBox(0.34,0.035,0.025,redLamp,0,1.96,1.12);
  for(const x of [-0.68,0.68]) addBox(0.12,0.045,0.025,redLamp,x,2.205,0.43);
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
  addBox(0.09,0.05,0.10,black,-0.27,0.02,1.43);
  addBox(0.09,0.05,0.10,black, 0.27,0.02,1.43);
  addBox(0.78,0.25,0.13,signWhite,0,0.02,1.56);
  // Panel azul V-14 en las dos caras. La L se construye con tres
  // trazos blancos gruesos, colocados por fuera de cada cara del panel.
  for (const y of [-0.058,0.082]) {
    addBox(0.22,0.18,0.012,signBlue,0,y,1.56);
    const face = y < 0 ? -1 : 1;
    const faceY = y + face * 0.012;
    const mirror = y > 0 ? -1 : 1;
    // Trazo vertical y base horizontal unidos: una L mayúscula inequívoca.
    addBox(0.040,0.14,0.018,signWhite,-0.043*mirror,faceY,1.57);
    addBox(0.13,0.040,0.018,signWhite,0.014*mirror,faceY,1.505);
    // Pequeño remate inferior para que la L no parezca una barra aislada.
  }
  // Texto lateral de identificación, en relieve sencillo.
  addBox(0.018,0.035,0.36,signDark,-0.38,0.02,1.56);
  addBox(0.018,0.035,0.36,signDark, 0.38,0.02,1.56);
  // Detalles de acabado de un Prelude noventero: parrilla baja, toma
  // de aire, difusor discreto y molduras de ventanillas.
  const grilleMat=new THREE.MeshStandardMaterial({color:0x20272c,metalness:0.48,roughness:0.42});
  addBox(0.72,0.075,0.035,grilleMat,0,-2.205,0.56);
  for(let i=0;i<5;i++) addBox(0.62,0.012,0.012,alloy,0,-2.226,0.535+i*0.012);
  // Sin aletas ni molduras arqueadas exteriores sobre las ruedas.
  // Los neumáticos quedan integrados en los pasos de rueda de la carrocería.
  // Antena corta y tercera luz de freno integrada.
  const antenna=new THREE.Mesh(new THREE.CylinderGeometry(0.012,0.018,0.28,6),black);
  antenna.position.set(0,1.58,1.16);antenna.rotation.x=-0.16;body.add(antenna);
  // Pulido visual ligero: reflejos de capó y centros de llanta.
  // Son detalles superficiales; no cambian dimensiones ni puntos de anclaje.
  const highlightMat = new THREE.MeshStandardMaterial({color:0xe1e7eb,metalness:0.72,roughness:0.28});
  const darkTrim = new THREE.MeshStandardMaterial({color:0x26323a,metalness:0.38,roughness:0.42});
  addBox(0.018,0.018,0.92,highlightMat,-0.43,-1.55,0.995);
  addBox(0.018,0.018,0.92,highlightMat,0.43,-1.55,0.995);
  addBox(0.76,0.025,0.018,darkTrim,0,-2.242,0.58);
  for(const x of [-0.91,0.91]) for(const y of [-1.38,1.38]) {
    const cap=new THREE.Mesh(new THREE.CylinderGeometry(0.045,0.045,0.242,16),highlightMat);
    cap.rotation.z=Math.PI/2;cap.position.set(x,y,0.36);body.add(cap);
  }
  // Insignia trasera y paragolpes trasero.
  addBox(0.16,0.045,0.025,alloy,0,2.22,0.77);
  addBox(1.78,0.15,0.18,paintLight,0,2.19,0.42);
  // Juntas de puertas, tiradores y molduras de ventanilla para romper
  // el aspecto de juguete y definir los paneles de la carrocería.
  for(const side of [-1,1]) {
    addBox(0.018,0.018,1.02,black,side*0.916,0.62,0.79);
    addBox(0.018,0.018,0.78,black,side*0.916,-0.53,0.79);
    addBox(0.026,0.035,0.20,alloy,side*0.925,0.27,0.86);
    addBox(0.025,0.025,1.05,black,side*0.77,0.02,1.51);
  }
  // Tubo de escape doble discreto bajo el paragolpes trasero.
  const exhaustMat=new THREE.MeshStandardMaterial({color:0x7d858b,metalness:0.85,roughness:0.28});
  for(const x of [-0.34,0.34]) {
    const exhaust=new THREE.Mesh(new THREE.CylinderGeometry(0.055,0.06,0.16,10),exhaustMat);
    exhaust.rotation.x=Math.PI/2;exhaust.position.set(x,2.24,0.39);body.add(exhaust);
  }
  // Franja discreta de autoescuela en ambas puertas, sin alterar la silueta.
  const stripeMat = new THREE.MeshStandardMaterial({ color: 0x174d78, metalness: 0.42, roughness: 0.32 });
  addBox(0.025,0.045,1.45,stripeMat,-0.902,0.02,0.67);
  addBox(0.025,0.045,1.45,stripeMat,0.902,0.02,0.67);
  // Panel claro pequeño como distintivo de Autoescuela BuenDia.
  addBox(0.028,0.18,0.48,plateMat,-0.91,0.42,0.70);
  addBox(0.028,0.18,0.48,plateMat,0.91,0.42,0.70);
  notice.textContent = "Honda Prelude 1993 · coupé refinado · Autoescuela BuenDia";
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
  tuneCityPalette();
  // Aislar subsistemas para que un fallo no detenga el arranque completo.
  try { add3DBuildings(); } catch (error) { console.error("Error en edificios 3D:", error); }
  try {
    const cityWorldLayer = createCityWorldLayer(map, THREE, maplibregl);
    const firstSymbolLayer = map.getStyle().layers.find(layer =>
      layer.type === "symbol" && layer.layout && layer.layout["text-field"]);
    map.addLayer(cityWorldLayer, firstSymbolLayer?.id);
    map.once("idle", () => cityWorldLayer.refresh());
  } catch (error) {
    console.error("Error inicializando mundo 3D propio:", error);
  }
  try { bringMapDetailsToFront(); } catch (error) { console.error("Error ordenando capas:", error); }
  try { addDrivingRoadLayers(); } catch (error) { console.error("Error creando superficies viales:", error); }
  map.once("idle", () => {
    try { addDrivingRoadLayers(); } catch (error) { console.error("Error actualizando superficies viales:", error); }
  });
  try {
    carLayer = createCarLayer();
    map.addLayer(carLayer);
  } catch (error) {
    console.error("Error inicializando el Honda 3D:", error);
    notice.textContent = "Error al iniciar el vehículo 3D";
    notice.style.display = "block";
  }
  if (!carLayer) notice.textContent = "Mapa cargado · vehículo no disponible";
  else notice.textContent = "Mapa 3D listo · Honda Prelude preparado";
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
// V159: no hay reconstrucción de carreteras durante la conducción.
// OpenMapTiles gestiona por sí mismo la carga y descarga de teselas nativas.
// Esto evita listeners idle/sourcedata que antes consultaban y recreaban
// grandes colecciones GeoJSON repetidamente.
let minimapCameraTimer = 0;
let lastMinimapCenter = { ...start };
let cameraFollowPosition = { ...start };
function updateCamera(dt = 1 / 60) {
  // La cámara principal sigue al Honda en cada frame; el minimapa, al ser
  // otra instancia completa de MapLibre, solo se recentra tras desplazarse 18 m.
  const cameraDt = Math.min(Math.max(dt, 1 / 120), 0.05);
  const followSmooth = 1 - Math.exp(-cameraDt / 0.12);
  cameraFollowPosition.lng += (renderPosition.lng - cameraFollowPosition.lng) * followSmooth;
  cameraFollowPosition.lat += (renderPosition.lat - cameraFollowPosition.lat) * followSmooth;
  minimapCameraTimer += cameraDt;
  if (minimapCameraTimer >= 1.0) {
    minimapCameraTimer = 0;
    const north = (position.lat - lastMinimapCenter.lat) * 111320;
    const east = (position.lng - lastMinimapCenter.lng) * 111320 * Math.cos(position.lat * Math.PI / 180);
    if (Math.hypot(north, east) >= 18 && minimap && minimap.loaded() && !minimapFrame?.classList.contains("expanded")) {
      lastMinimapCenter = { ...position };
      minimap.setCenter([position.lng, position.lat]);
    }
  }
  // En tercera persona el centro del mapa se desplaza hacia delante:
  // así el coche queda en la parte inferior de la pantalla y la cámara detrás.
  // Acercar la cámara al vehículo y bajar ligeramente el punto de mira:
  // el coche gana presencia en pantalla sin perder la vista de la calle.
  const distance = cameraMode === 0 ? 20 : 0;
  const rad = renderHeading * Math.PI / 180;
  const lat = cameraFollowPosition.lat + Math.cos(rad) * distance / 111320;
  const lng = cameraFollowPosition.lng + Math.sin(rad) * distance /
    (111320 * Math.cos(cameraFollowPosition.lat * Math.PI / 180));
  const targetBearing = renderHeading + cameraOffset;
  // La cámara acompaña el giro suavemente, sin sustituir la dirección del coche.
  let bearingDelta = ((targetBearing - cameraBearing + 540) % 360) - 180;
  // Suavizado independiente de los FPS para evitar tirones al girar rápido.
  const cameraSmooth = 1 - Math.exp(-cameraDt / 0.24);
  cameraBearing += bearingDelta * cameraSmooth;
  map.jumpTo({
    center: [lng, lat], bearing: cameraMode === 0 ? cameraBearing : targetBearing,
    // Evitar una cámara casi horizontal: aplasta el terreno y hace
    // que las calles parezcan simples rayas suspendidas en el horizonte.
    // Perspectiva menos cenital, con más horizonte y profundidad de calle.
    pitch: cameraMode === 0 ? 66 : 72,
    zoom: cameraMode === 0 ? 19.65 : Math.max(17.4, Math.min(21.5, cameraZoom - 0.8))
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
  // Límite urbano provisional: evitar velocidades irreales mientras afinamos
  // la escala física del mapa y el comportamiento del vehículo.
  speed = Math.max(-5.5, Math.min(13.9, speed));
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

  // queryRenderedFeatures añade carga al hilo principal. Limitar la
  // comprobación a 2 Hz reduce picos de CPU; la física sigue a 60 Hz.
  collisionTimer += dt;
  let blocked = false;
  if (collisionTimer >= 0.5) {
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


// GTA MOSTOLES RADIO — una sola pista, sin listas ni entrevistas.
(() => {
  const openButton = document.getElementById("radioBtn");
  const panel = document.getElementById("radioPanel");
  const closeButton = document.getElementById("radioClose");
  const playButton = document.getElementById("radioPlay");
  const status = document.getElementById("radioStatus");
  const playerHost = document.getElementById("youtubeRadioPlayer");
  if (!openButton || !panel || !closeButton || !playButton || !playerHost) return;

  const VIDEO_ID = "15vtGi9ftBE";
  let player = null;
  let apiReady = false;
  let isOpen = false;
  let isPlaying = false;

  function setStatus(message) { status.textContent = message; }
  function setPlaying(playing) {
    isPlaying = playing;
    playButton.textContent = playing ? "Ⅱ Pausar" : "▶ Reproducir";
    setStatus(playing ? "Reproduciendo · Sobrinus" : "En pausa · Sobrinus");
  }
  function playTrack() {
    if (!player || !apiReady) {
      setStatus("Conectando con YouTube…");
      return;
    }
    player.playVideo();
    setStatus("Iniciando reproducción…");
  }
  function closeRadio() {
    isOpen = false;
    panel.hidden = true;
    openButton.setAttribute("aria-label", "Abrir radio");
    openButton.classList.remove("radio-active");
    if (player && apiReady) player.stopVideo();
    setPlaying(false);
    setStatus("Radio apagada");
  }
  function openRadio() {
    isOpen = true;
    panel.hidden = false;
    openButton.setAttribute("aria-label", "Cerrar radio");
    openButton.classList.add("radio-active");
    playTrack();
  }

  openButton.addEventListener("click", () => isOpen ? closeRadio() : openRadio());
  closeButton.addEventListener("click", closeRadio);
  playButton.addEventListener("click", () => {
    if (!player || !apiReady) { playTrack(); return; }
    if (isPlaying) { player.pauseVideo(); setPlaying(false); }
    else playTrack();
  });

  window.onYouTubeIframeAPIReady = () => {
    player = new YT.Player("youtubeRadioPlayer", {
      width: "200",
      height: "200",
      videoId: VIDEO_ID,
      playerVars: { autoplay: 0, controls: 1, rel: 0, playsinline: 1, enablejsapi: 1, origin: window.location.origin },
      events: {
        onReady: () => {
          apiReady = true;
          setStatus(isOpen ? "Lista para reproducir" : "Radio apagada");
          if (isOpen) playTrack();
        },
        onStateChange: event => {
          if (event.data === YT.PlayerState.PLAYING) setPlaying(true);
          else if (event.data === YT.PlayerState.PAUSED || event.data === YT.PlayerState.ENDED) setPlaying(false);
        },
        onError: () => setStatus("YouTube no permite reproducir este vídeo aquí")
      }
    });
  };

  const apiScript = document.createElement("script");
  apiScript.src = "https://www.youtube.com/iframe_api";
  apiScript.async = true;
  document.head.appendChild(apiScript);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && player && apiReady) {
      player.pauseVideo();
      setPlaying(false);
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && isOpen) closeRadio();
  });
})();
