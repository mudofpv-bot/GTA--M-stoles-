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
  // V158: desactivado intencionadamente. La red de carreteras se dibuja
  // desde las capas vectoriales nativas de OpenMapTiles. No consultar teselas
  // para reconstruir polígonos GeoJSON: sus segmentos no forman una red
  // continua y su actualización provoca picos de CPU y desaparición de vías.
  return 0;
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
  if (!map.isStyleLoaded()) return;
  const layers = map.getStyle().layers || [];
  const firstSymbol = layers.find(layer => layer.type === "symbol");
  // Usar exclusivamente las calzadas originales del estilo OpenMapTiles.
  // Sus polígonos y líneas ya comparten topología y no se cortan al cambiar
  // de tesela como los buffers GeoJSON calculados por nuestra aplicación.
  const nativeRoads = layers.filter(layer =>
    layer.source === "openmaptiles" &&
    layer["source-layer"] === "transportation"
  );
  for (const layer of nativeRoads) {
    if (!map.getLayer(layer.id)) continue;
    try { map.setLayoutProperty(layer.id, "visibility", "visible"); } catch (_) {}
    if (firstSymbol && map.getLayer(firstSymbol.id) && layer.id !== firstSymbol.id) {
      try { map.moveLayer(layer.id, firstSymbol.id); } catch (_) {}
    }
  }
  // Apagar todas las calzadas y aceras GeoJSON antiguas: no deben tapar
  // ni duplicar la red vial nativa.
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
  // Mantener los símbolos del estilo y los elementos cartográficos nativos.
  for (const layer of layers) {
    const sourceLayer = String(layer["source-layer"] || "").toLowerCase();
    if (["park","landuse","landcover","water","waterway","building"].includes(sourceLayer)) {
      try { map.setLayoutProperty(layer.id, "visibility", "visible"); } catch (_) {}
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
