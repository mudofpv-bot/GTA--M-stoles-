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
map.addControl(
  new maplibregl.NavigationControl({ visualizePitch: true }),
  "top-right"
);
let position = { ...start },
  heading = 0,
  speed = 0,
  cameraMode = 0,
  cameraOffset = 0;
const keys = new Set(),
  speedEl = document.getElementById("speed"),
  notice = document.getElementById("notice");
const carEl = document.createElement("div");
carEl.className = "car-marker";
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
      (l) => l.type === "symbol" && l.layout && l.layout["text-field"]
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
  map.jumpTo({
    center: [position.lng, position.lat],
    bearing: cameraMode === 0 ? cameraOffset : heading + cameraOffset,
    pitch: cameraMode === 0 ? 65 : 82,
    zoom: cameraMode === 0 ? 17.1 : 18.8,
  });
  carEl.style.display = cameraMode === 0 ? "block" : "none";
}
function move(dt) {
  const f = keys.has("ArrowUp") || keys.has("KeyW"),
    b = keys.has("ArrowDown") || keys.has("KeyS");
  const l = keys.has("ArrowLeft") || keys.has("KeyA"),
    r = keys.has("ArrowRight") || keys.has("KeyD"),
    brake = keys.has("Space");
  if (Math.abs(speed) > 0.8) {
    const turn = 95 * dt * Math.min(2, Math.abs(speed) / 8) * Math.sign(speed);
    if (l) heading -= turn;
    if (r) heading += turn;
  }
  if (f) speed += 18 * dt;
  else if (b) speed -= 15 * dt;
  else speed *= Math.pow(0.18, dt);
  if (brake) speed *= Math.pow(0.001, dt);
  const rad = (heading * Math.PI) / 180,
    metres = speed * dt;
  position.lat += (Math.cos(rad) * metres) / 111320;
  position.lng +=
    (Math.sin(rad) * metres) /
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
  move(dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
window.addEventListener("keydown", (e) => {
  if (
    ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(
      e.code
    )
  )
    e.preventDefault();
  keys.add(e.code);
});
window.addEventListener("keyup", (e) => keys.delete(e.code));
window.addEventListener("blur", () => keys.clear());
document.querySelectorAll("[data-key]").forEach((btn) => {
  const key = btn.dataset.key,
    down = (e) => {
      e.preventDefault();
      keys.add(key);
    },
    up = (e) => {
      e.preventDefault();
      keys.delete(key);
    };
  btn.addEventListener("pointerdown", down);
  ["pointerup", "pointercancel", "pointerleave"].forEach((ev) =>
    btn.addEventListener(ev, up)
  );
});

// Zona táctil independiente para mover la cámara. Se crea por encima del mapa,
// pero por debajo de los controles y HUD. Arrastrar horizontalmente para mirar.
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
let cameraPointer = null,
  lastX = 0;
cameraZone.addEventListener("pointerdown", (e) => {
  cameraPointer = e.pointerId;
  lastX = e.clientX;
  if (cameraZone.setPointerCapture) cameraZone.setPointerCapture(e.pointerId);
  e.preventDefault();
  e.stopPropagation();
});
cameraZone.addEventListener("pointermove", (e) => {
  if (cameraPointer !== e.pointerId) return;
  const dx = e.clientX - lastX;
  lastX = e.clientX;
  cameraOffset += dx * 0.55;
  e.preventDefault();
  e.stopPropagation();
});
function endDrag(e) {
  if (cameraPointer === e.pointerId) cameraPointer = null;
}
cameraZone.addEventListener("pointerup", endDrag);
cameraZone.addEventListener("pointercancel", endDrag);

document.getElementById("cameraBtn").addEventListener("click", () => {
  cameraMode = 1 - cameraMode;
  document.getElementById("cameraBtn").textContent =
    cameraMode === 0 ? "CÁMARA: TERCERA PERSONA" : "CÁMARA: PRIMERA PERSONA";
  updateCamera();
});
