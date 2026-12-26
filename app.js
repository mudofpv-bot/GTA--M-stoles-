const start = { lng: -3.8647, lat: 40.3226 };

const map = new maplibregl.Map({
  container: "map",
  style: "https://tiles.openfreemap.org/styles/liberty",
  center: [start.lng, start.lat],
  zoom: 15.1,
  pitch: 62,
  bearing: 0,
  antialias: true,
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
let heading = 0;
let speed = 0;
let cameraMode = 0;
let cameraOffset = 0;
let paused = false;

const keys = new Set();
const speedEl = document.getElementById("speed");
const notice = document.getElementById("notice");

const carEl = document.createElement("div");
carEl.className = "car-marker";
carEl.setAttribute("aria-label", "Honda Prelude 1993 blanco, Autoescuela BuenDia, matrícula M-9419-XY");
carEl.innerHTML = `
  <div class="prelude-shadow"></div>
  <div class="prelude-body">
    <div class="prelude-glass front-glass"></div>
    <div class="prelude-roof"></div>
    <div class="prelude-glass rear-glass"></div>
    <div class="prelude-hood"></div>
    <div class="prelude-trunk"></div>
    <div class="prelude-side side-left"><b>BuenDia</b><small>AUTOESCUELA</small></div>
    <div class="prelude-side side-right"><b>BuenDia</b><small>AUTOESCUELA</small></div>
    <div class="prelude-wheel wheel-fl"></div><div class="prelude-wheel wheel-fr"></div>
    <div class="prelude-wheel wheel-rl"></div><div class="prelude-wheel wheel-rr"></div>
    <div class="prelude-lights front-lights"></div>
    <div class="prelude-lights rear-lights"></div>
    <div class="prelude-plate">M-9419-XY</div>
    <div class="prelude-roof-sign"><strong> L </strong><span>Autoescuela<br><b>BuenDia</b></span></div>
  </div>`;

const car = new maplibregl.Marker({
  element: carEl,
  rotationAlignment: "map",
  pitchAlignment: "map",
})
  .setLngLat([position.lng, position.lat])
  .addTo(map);

function add3DBuildings() {
  if (!map.getSource("openmaptiles") || map.getLayer("mostoles-3d-buildings"))
    return;

  const label = map
    .getStyle()
    .layers.find(
      (layer) =>
        layer.type === "symbol" && layer.layout && layer.layout["text-field"]
    );

  map.addLayer(
    {
      id: "mostoles-3d-buildings",
      source: "openmaptiles",
      "source-layer": "building",
      type: "fill-extrusion",
      minzoom: 13,
      paint: {
        "fill-extrusion-color": "#a9b5bd",
        "fill-extrusion-height": [
          "coalesce",
          ["get", "render_height"],
          ["*", ["coalesce", ["get", "building:levels"], 2], 3],
          6,
        ],
        "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
        "fill-extrusion-opacity": 0.88,
      },
    },
    label ? label.id : undefined
  );
}

map.on("load", () => {
  add3DBuildings();
  notice.textContent = "Mapa 3D listo · OpenStreetMap";
  setTimeout(() => (notice.style.display = "none"), 4500);

  map.setMaxBounds([
    [-3.96, 40.285],
    [-3.79, 40.365],
  ]);

  map.easeTo({
    center: [position.lng, position.lat],
    zoom: 15.5,
    pitch: 62,
    bearing: 0,
    duration: 1200,
  });
});

map.on("styledata", () => {
  if (map.isStyleLoaded()) add3DBuildings();
});

function updateCamera() {
  car.setLngLat([position.lng, position.lat]);
  car.setRotation(heading);
  if (minimap && minimap.loaded()) {
    minimap.setCenter([position.lng, position.lat]);
  }

  // Chase camera: keep the car below screen center and look along its direction.
  const chaseDistance = cameraMode === 0 ? 36 : 0;
  const headingRad = (heading * Math.PI) / 180;
  const cameraCenterLat = position.lat + (Math.cos(headingRad) * chaseDistance) / 111320;
  const cameraCenterLng = position.lng + (Math.sin(headingRad) * chaseDistance) /
    (111320 * Math.cos((position.lat * Math.PI) / 180));

  map.jumpTo({
    center: [cameraCenterLng, cameraCenterLat],
    bearing: heading + cameraOffset,
    pitch: cameraMode === 0 ? 78 : 82,
    zoom: cameraMode === 0 ? 19.2 : 18.8,
  });

  carEl.style.display = cameraMode === 0 ? "block" : "none";
}

function move(dt) {
  const forward = keys.has("ArrowUp") || keys.has("KeyW");
  const backward = keys.has("ArrowDown") || keys.has("KeyS");
  const left = keys.has("ArrowLeft") || keys.has("KeyA");
  const right = keys.has("ArrowRight") || keys.has("KeyD");
  const brake = keys.has("Space");

  // Acelerar hacia delante y permitir marcha atrás.
  if (forward && !backward) {
    speed += 18 * dt;
  } else if (backward && !forward) {
    speed -= 15 * dt;
  } else if (!forward && !backward) {
    speed *= Math.pow(0.18, dt);
  }

  if (brake) speed *= Math.pow(0.001, dt);

  // La dirección responde también a poca velocidad.
  // Al dar marcha atrás, el giro se invierte como en un coche real.
  if (left !== right && Math.abs(speed) > 0.15) {
    const steering =
      105 * dt * Math.max(0.3, Math.min(1.5, Math.abs(speed) / 5));
    heading += (left ? -1 : 1) * steering * Math.sign(speed);
  }

  const radians = (heading * Math.PI) / 180;
  const metres = speed * dt;

  position.lat += (Math.cos(radians) * metres) / 111320;
  position.lng +=
    (Math.sin(radians) * metres) /
    (111320 * Math.cos((position.lat * Math.PI) / 180));

  position.lat = Math.max(40.285, Math.min(40.365, position.lat));
  position.lng = Math.max(-3.96, Math.min(-3.79, position.lng));

  speedEl.textContent = Math.round(Math.abs(speed) * 3.6);
  updateCamera();
}

let last = performance.now();

function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  if (!paused) move(dt);
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);

window.addEventListener("keydown", (event) => {
  if (
    ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(
      event.code
    )
  ) {
    event.preventDefault();
  }
  keys.add(event.code);
});

window.addEventListener("keyup", (event) => keys.delete(event.code));
window.addEventListener("blur", () => keys.clear());

// Controles táctiles: capturar el dedo evita que el botón se suelte
// accidentalmente al moverlo unos píxeles por la pantalla.
document.querySelectorAll("[data-key]").forEach((button) => {
  const key = button.dataset.key;

  button.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    keys.add(key);
    if (button.setPointerCapture) button.setPointerCapture(event.pointerId);
  });

  const release = (event) => {
    event.preventDefault();
    keys.delete(key);
  };

  button.addEventListener("pointerup", release);
  button.addEventListener("pointercancel", release);
  button.addEventListener("lostpointercapture", () => keys.delete(key));
});

// Zona táctil independiente para mover la cámara.
const cameraZone = document.createElement("div");
cameraZone.id = "camera-touch-zone";

Object.assign(cameraZone.style, {
  position: "fixed",
  right: "0",
  top: "145px",
  bottom: "155px",
  width: "50%",
  zIndex: "4",
  background: "transparent",
  touchAction: "none",
  userSelect: "none",
  WebkitUserSelect: "none",
});

document.body.appendChild(cameraZone);

let cameraPointer = null;
let lastX = 0;

cameraZone.addEventListener("pointerdown", (event) => {
  cameraPointer = event.pointerId;
  lastX = event.clientX;
  if (cameraZone.setPointerCapture)
    cameraZone.setPointerCapture(event.pointerId);
  event.preventDefault();
  event.stopPropagation();
});

cameraZone.addEventListener("pointermove", (event) => {
  if (cameraPointer !== event.pointerId) return;

  const dx = event.clientX - lastX;
  lastX = event.clientX;
  cameraOffset += dx * 0.55;

  event.preventDefault();
  event.stopPropagation();
});

function endCameraDrag(event) {
  if (cameraPointer === event.pointerId) cameraPointer = null;
}

cameraZone.addEventListener("pointerup", endCameraDrag);
cameraZone.addEventListener("pointercancel", endCameraDrag);

document.getElementById("cameraBtn").addEventListener("click", () => {
  cameraMode = 1 - cameraMode;
  const cameraButton = document.getElementById("cameraBtn");
  const modeLabel = cameraButton.querySelector(".camera-mode-label");
  modeLabel.textContent = cameraMode === 0 ? "3ª" : "1ª";
  cameraButton.title = cameraMode === 0 ? "Vista tercera persona (toca para primera)" : "Vista primera persona (toca para tercera)";
  cameraButton.setAttribute("aria-label", cameraButton.title);
  updateCamera();
});

document.getElementById("pauseBtn").addEventListener("click", () => {
  paused = !paused;
  const button = document.getElementById("pauseBtn");
  button.textContent = paused ? "▶" : "Ⅱ";
  button.setAttribute("aria-label", paused ? "Reanudar" : "Pausar");
  notice.textContent = paused ? "Juego en pausa" : "Continuamos conduciendo";
  notice.style.display = "block";
  if (!paused) setTimeout(() => {
    if (!paused) notice.style.display = "none";
  }, 1600);
});
