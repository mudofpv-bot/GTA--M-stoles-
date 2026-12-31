import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.179.1/build/three.module.js";
import { createTrafficSystem } from "./traffic.js?v=20261231-202";
import { createRoadGeometry } from "./road-geometry.js?v=20261231-195";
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
    id: "mostoles-3d-buildings", source: "openmaptiles", "source-layer": "building",
    type: "fill-extrusion", minzoom: 13,
    // Excluir edificios dentro de la isleta con un polígono GeoJSON válido.
    // La expresión distance anterior tenía un único argumento y detenía addLayer().
    filter: ["!", ["within", ["literal", { type: "Polygon", coordinates: [islandRing] }]]],
    paint: {
      // Fachadas menos uniformes: tonos suaves por uso del edificio.
      "fill-extrusion-color": [
        "match", ["get", "class"],
        "commercial", "#b9aa9b",
        "industrial", "#a8afb1",
        "school", "#c5b99f",
        "public", "#bdbdaf",
        "apartments", "#aeb8b6",
        "house", "#c7b9aa",
        "office", "#a8b7c0",
        "retail", "#c1b1a1",
        "warehouse", "#a9adae",
        "#b8b9b5"
      ],
      "fill-extrusion-height": ["min",
        ["max", 4.5,
          ["coalesce", ["get", "render_height"],
            ["*", ["coalesce", ["to-number", ["get", "building:levels"]], 2.4], 3.05], 7]],
        46],
      "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
      "fill-extrusion-opacity": 0.98,
      "fill-extrusion-vertical-gradient": true
    }
  });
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

  // Honda Prelude IV (1992-1996): coupé bajo, capó largo y cabina retrasada.
  // Se evita la acumulación de cajas decorativas; las superficies principales
  // forman una carrocería continua y una cabina claramente diferenciada.
  const paint = new THREE.MeshStandardMaterial({color:0x9ca8b1,metalness:0.72,roughness:0.29});
  const paintLight = new THREE.MeshStandardMaterial({color:0xc4cbd0,metalness:0.68,roughness:0.27});
  const glass = new THREE.MeshStandardMaterial({color:0x101f2a,metalness:0.28,roughness:0.18});
  const glassRef = new THREE.MeshStandardMaterial({color:0x334a59,metalness:0.38,roughness:0.2});
  const rubber = new THREE.MeshStandardMaterial({color:0x111315,roughness:0.9});
  const alloy = new THREE.MeshStandardMaterial({color:0xc9d0d4,metalness:0.88,roughness:0.2});
  const black = new THREE.MeshStandardMaterial({color:0x171d22,roughness:0.52});
  const redLamp = new THREE.MeshStandardMaterial({color:0xb51e2b,emissive:0x260408,roughness:0.25});
  const amberLamp = new THREE.MeshStandardMaterial({color:0xd88a32,emissive:0x211006,roughness:0.28});
  const clearLamp = new THREE.MeshStandardMaterial({color:0xe6e9e8,emissive:0x202426,roughness:0.2});
  const plateMat = new THREE.MeshStandardMaterial({color:0xf2f0e8,roughness:0.5});
  const addBox=(w,l,h,material,x,y,z,rz=0)=>{
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(w,l,h),material);
    mesh.position.set(x,y,z);mesh.rotation.z=rz;body.add(mesh);return mesh;
  };
  const makePanel=(points,z,material)=>{
    const shape=new THREE.Shape();
    shape.moveTo(points[0][0],points[0][1]);
    for(let i=1;i<points.length;i++)shape.lineTo(points[i][0],points[i][1]);
    shape.closePath();
    const mesh=new THREE.Mesh(new THREE.ShapeGeometry(shape,10),material);
    mesh.position.z=z;body.add(mesh);return mesh;
  };

  // Planta con morro afilado, hombros redondeados y pasos de rueda integrados.
  const shell=new THREE.Shape();
  shell.moveTo(-0.68,-2.18);
  shell.quadraticCurveTo(-0.88,-2.16,-0.91,-1.88);
  shell.lineTo(-0.96,-1.40);
  shell.quadraticCurveTo(-1.00,-1.18,-1.00,-0.92);
  shell.lineTo(-0.99,1.34);
  shell.quadraticCurveTo(-0.97,1.78,-0.78,2.04);
  shell.quadraticCurveTo(-0.65,2.18,-0.40,2.19);
  shell.lineTo(0.40,2.19);
  shell.quadraticCurveTo(0.65,2.18,0.78,2.04);
  shell.quadraticCurveTo(0.97,1.78,0.99,1.34);
  shell.lineTo(1.00,-0.92);
  shell.quadraticCurveTo(1.00,-1.18,0.96,-1.40);
  shell.lineTo(0.91,-1.88);
  shell.quadraticCurveTo(0.88,-2.16,0.68,-2.18);
  shell.closePath();
  const shellMesh=new THREE.Mesh(new THREE.ExtrudeGeometry(shell,{depth:0.53,bevelEnabled:true,bevelSegments:4,bevelSize:0.07,bevelThickness:0.045,curveSegments:12}),paint);
  shellMesh.position.z=0.34;body.add(shellMesh);
  // Capó y maletero son paneles sutiles sobre la carrocería.
  makePanel([[-0.78,-2.02],[-0.68,-1.02],[0.68,-1.02],[0.78,-2.02]],0.925,paintLight);
  makePanel([[-0.76,1.53],[-0.68,2.05],[0.68,2.05],[0.76,1.53]],0.925,paintLight);
  // Paragolpes integrados, no sobresalen como bloques grandes.
  addBox(1.76,0.12,0.14,black,0,-2.17,0.46);
  addBox(1.76,0.12,0.14,black,0,2.17,0.46);
  addBox(1.48,0.035,0.045,paintLight,0,-2.205,0.50);
  addBox(1.48,0.035,0.045,paintLight,0,2.205,0.50);

  // Cabina baja tipo coupé: techo más estrecho, pilares inclinados y cristales.
  const cabinShape=new THREE.Shape();
  cabinShape.moveTo(-0.61,-0.93);
  cabinShape.quadraticCurveTo(-0.58,-1.04,-0.43,-1.06);
  cabinShape.lineTo(0.43,-1.06);
  cabinShape.quadraticCurveTo(0.58,-1.04,0.61,-0.93);
  cabinShape.lineTo(0.64,0.77);
  cabinShape.quadraticCurveTo(0.62,0.98,0.44,1.00);
  cabinShape.lineTo(-0.44,1.00);
  cabinShape.quadraticCurveTo(-0.62,0.98,-0.64,0.77);
  cabinShape.closePath();
  const cabin=new THREE.Mesh(new THREE.ExtrudeGeometry(cabinShape,{depth:0.43,bevelEnabled:true,bevelSegments:4,bevelSize:0.045,bevelThickness:0.035,curveSegments:10}),paintLight);
  cabin.position.z=0.86;body.add(cabin);
  // Cristales laterales oscuros, con pilares finos y marcos discretos.
  for(const side of [-1,1]){
    addBox(0.022,1.38,0.27,glass,side*0.625,-0.02,1.18);
    addBox(0.035,0.075,0.47,black,side*0.64,-0.79,1.19,-0.10);
    addBox(0.035,0.075,0.47,black,side*0.64,0.76,1.19,0.10);
    addBox(0.025,1.38,0.035,alloy,side*0.64,-0.02,1.035);
    // Línea de cintura y junta de puerta.
    addBox(0.025,2.18,0.025,paint,side*0.89,0.02,0.76);
    addBox(0.018,0.92,0.018,black,side*0.91,0.55,0.78);
    addBox(0.028,0.12,0.035,alloy,side*0.92,0.20,0.83);
  }
  // Parabrisas y luneta inclinados, enmarcados en negro.
  addBox(1.12,0.045,0.34,glass,0,-1.00,1.14,-0.20);
  addBox(1.12,0.045,0.32,glass,0,0.96,1.14,0.20);
  addBox(1.16,0.035,0.045,black,0,-1.00,1.31,-0.20);
  addBox(1.16,0.035,0.045,black,0,0.96,1.30,0.20);
  // Techo liso y ligeramente más pequeño que el habitáculo.
  addBox(1.17,1.48,0.055,paint,0,-0.01,1.325);

  // Ruedas proporcionadas, con neumático, llanta de cinco radios y buje.
  for(const x of [-0.91,0.91])for(const y of [-1.38,1.38]){
    const wheel=new THREE.Group();wheel.position.set(x,y,0.37);body.add(wheel);wheelGroups.push(wheel);
    const tire=new THREE.Mesh(new THREE.CylinderGeometry(0.335,0.335,0.205,24),rubber);
    tire.rotation.z=Math.PI/2;wheel.add(tire);
    const rim=new THREE.Mesh(new THREE.CylinderGeometry(0.225,0.225,0.218,24),alloy);
    rim.rotation.z=Math.PI/2;wheel.add(rim);
    const hub=new THREE.Mesh(new THREE.CylinderGeometry(0.065,0.065,0.23,16),black);
    hub.rotation.z=Math.PI/2;wheel.add(hub);
    for(let spoke=0;spoke<5;spoke++){
      const angle=spoke*Math.PI*2/5;
      const bar=new THREE.Mesh(new THREE.BoxGeometry(0.026,0.19,0.035),paintLight);
      bar.position.set(0,Math.cos(angle)*0.115,Math.sin(angle)*0.115);wheel.add(bar);
    }
  }
  // Pasos de rueda discretos, espejos compactos y faldones.
  for(const side of [-1,1]){
    for(const y of [-1.38,1.38]){
      const arch=new THREE.Mesh(new THREE.TorusGeometry(0.355,0.025,6,20,Math.PI),black);
      arch.rotation.z=Math.PI;arch.position.set(side*0.91,y,0.38);body.add(arch);
    }
    addBox(0.06,2.55,0.10,black,side*0.93,0.02,0.40);
    addBox(0.12,0.09,0.10,black,side*0.76,-0.88,1.18);
    addBox(0.18,0.12,0.10,paintLight,side*0.88,-0.88,1.21);
    addBox(0.025,0.06,0.12,glassRef,side*0.98,-0.88,1.21);
  }
  // Frente noventero: ópticas rectangulares bajas y parrilla central.
  for(const x of [-0.61,0.61]){
    addBox(0.48,0.055,0.14,clearLamp,x,-2.145,0.72);
    addBox(0.18,0.06,0.11,amberLamp,x+(x<0?-0.25:0.25),-2.14,0.70);
  }
  addBox(0.62,0.045,0.11,black,0,-2.15,0.65);
  for(let i=0;i<4;i++)addBox(0.54,0.012,0.012,alloy,0,-2.177,0.63+i*0.016);
  // Trasera limpia, pilotos horizontales y matrícula centrada.
  for(const x of [-0.57,0.57]){
    addBox(0.48,0.06,0.13,redLamp,x,2.145,0.72);
    addBox(0.15,0.065,0.10,clearLamp,x+(x<0?0.17:-0.17),2.18,0.72);
  }
  addBox(0.58,0.035,0.10,plateMat,0,2.18,0.56);
  addBox(0.30,0.025,0.025,redLamp,0,1.95,1.30);

  // Identidad de autoescuela sobria: placa de techo pequeña y franja lateral.
  const signWhite=new THREE.MeshStandardMaterial({color:0xf4f3ec,roughness:0.48});
  const signBlue=new THREE.MeshStandardMaterial({color:0x0755a4,roughness:0.4});
  addBox(0.78,0.27,0.12,signWhite,0,0.03,1.43);
  addBox(0.23,0.205,0.012,signBlue,0,0.03,1.50);
  addBox(0.042,0.16,0.016,signWhite,-0.045,0.03,1.51);
  addBox(0.13,0.042,0.016,signWhite,0.025,0.03,1.445);
  const stripe=new THREE.MeshStandardMaterial({color:0x174d78,metalness:0.35,roughness:0.34});
  for(const side of [-1,1]){
    addBox(0.022,1.35,0.045,stripe,side*0.91,0.02,0.69);
    addBox(0.025,0.42,0.15,plateMat,side*0.92,0.22,0.70);
  }
  // Escape doble y antena corta.
  const exhaustMat=new THREE.MeshStandardMaterial({color:0x7d858b,metalness:0.85,roughness:0.28});
  for(const x of [-0.32,0.32]){
    const exhaust=new THREE.Mesh(new THREE.CylinderGeometry(0.045,0.05,0.14,10),exhaustMat);
    exhaust.rotation.x=Math.PI/2;exhaust.position.set(x,2.20,0.39);body.add(exhaust);
  }
  const antenna=new THREE.Mesh(new THREE.CylinderGeometry(0.01,0.014,0.20,6),black);
  antenna.position.set(0,1.53,1.22);antenna.rotation.x=-0.16;body.add(antenna);
  notice.textContent = "Honda Prelude 1993 · Gris titanio metalizado · Autoescuela BuenDia";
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
  // Aislar subsistemas para que un fallo no detenga el arranque completo.
  try { add3DBuildings(); } catch (error) { console.error("Error en edificios 3D:", error); }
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
  const distance = cameraMode === 0 ? 29 : 0;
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
    pitch: cameraMode === 0 ? 68 : 70,
    zoom: cameraMode === 0 ? 19.9 : Math.max(17, Math.min(21.5, cameraZoom - 1.2))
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
