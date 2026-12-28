// Tráfico ambiental ligero para dar vida a las calles sin cargar el móvil.
// Los vehículos siguen tramos reales del vector tile de OpenStreetMap.
export function createTrafficSystem(map) {
  const SOURCE = "gta-ambient-traffic-source";
  const LAYER = "gta-ambient-traffic";
  let routes = [];
  let cars = [];
  let ready = false;
  let enabled = true;
  let elapsed = 0;
  let retryElapsed = 0;

  const distanceBetween = (a, b) => {
    const lat = (a[1] + b[1]) * 0.5 * Math.PI / 180;
    const dx = (b[0] - a[0]) * 111320 * Math.cos(lat);
    const dy = (b[1] - a[1]) * 111320;
    return Math.hypot(dx, dy);
  };

  function makeCarSprite(bodyColor, glassColor = "#b9d8e8") {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 112;
    const ctx = canvas.getContext("2d");
    ctx.scale(2, 2);
    ctx.fillStyle = "rgba(0,0,0,.32)";
    ctx.beginPath();
    ctx.ellipse(16, 55, 11, 25, 0, 0, Math.PI * 2);
    ctx.fill();

    // Ruedas y carrocería superior vista desde arriba.
    ctx.fillStyle = "#15191d";
    for (const x of [4, 25]) {
      ctx.beginPath(); ctx.roundRect(x, 17, 4, 13, 2); ctx.fill();
      ctx.beginPath(); ctx.roundRect(x, 43, 4, 13, 2); ctx.fill();
    }
    ctx.fillStyle = bodyColor;
    ctx.strokeStyle = "rgba(255,255,255,.55)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(5, 5, 22, 52, 7);
    ctx.fill(); ctx.stroke();

    ctx.fillStyle = glassColor;
    ctx.beginPath(); ctx.roundRect(8, 13, 16, 14, 4); ctx.fill();
    ctx.fillStyle = "#182b38";
    ctx.beginPath(); ctx.roundRect(8, 31, 16, 13, 3); ctx.fill();

    ctx.fillStyle = "#f4f1d8";
    ctx.fillRect(7, 7, 5, 2); ctx.fillRect(20, 7, 5, 2);
    ctx.fillStyle = "#ed3942";
    ctx.fillRect(7, 53, 5, 2); ctx.fillRect(20, 53, 5, 2);
    return { width: 64, height: 112, data: ctx.getImageData(0, 0, 64, 112).data };
  }

  function ensureLayers() {
    if (!map.isStyleLoaded()) return false;
    if (!map.getSource(SOURCE)) {
      map.addSource(SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] }
      });
    }
    if (!map.hasImage("gta-traffic-blue")) map.addImage("gta-traffic-blue", makeCarSprite("#1766a5"), { pixelRatio: 2 });
    if (!map.hasImage("gta-traffic-red")) map.addImage("gta-traffic-red", makeCarSprite("#bd3038"), { pixelRatio: 2 });
    if (!map.hasImage("gta-traffic-white")) map.addImage("gta-traffic-white", makeCarSprite("#d8dadd", "#7893a2"), { pixelRatio: 2 });
    if (!map.hasImage("gta-traffic-dark")) map.addImage("gta-traffic-dark", makeCarSprite("#4a535b", "#9eb6c4"), { pixelRatio: 2 });

    if (!map.getLayer(LAYER)) {
      map.addLayer({
        id: LAYER,
        type: "symbol",
        source: SOURCE,
        minzoom: 14.5,
        layout: {
          "icon-image": ["get", "sprite"],
          "icon-size": ["interpolate", ["linear"], ["zoom"], 14.5, 1.05, 17, 1.65, 20, 1.95],
          "icon-rotate": ["get", "bearing"],
          "icon-rotation-alignment": "map",
          "icon-pitch-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true
        },
        paint: { "icon-opacity": 0.94 }
      });
    }
    map.setLayoutProperty(LAYER, "visibility", enabled ? "visible" : "none");
    return true;
  }

  function readRoutes() {
    if (!map.isStyleLoaded()) return false;
    // La ruta alternativa también debe arrancar si el estilo no expone
    // el source vectorial openmaptiles o tarda en registrarlo.
    const features = map.getSource("openmaptiles")
      ? (map.querySourceFeatures("openmaptiles", { sourceLayer: "transportation" }) || [])
      : [];
    const seen = new Set();
    const found = [];

    for (const feature of features) {
      const cls = String(feature.properties?.class || feature.properties?.subclass || "").toLowerCase();
      if (!["primary", "secondary", "tertiary", "minor", "street", "residential", "unclassified", "service"].includes(cls)) continue;
      const geometry = feature.geometry;
      if (!geometry) continue;
      const lines = geometry.type === "LineString" ? [geometry.coordinates] :
        geometry.type === "MultiLineString" ? geometry.coordinates : [];

      for (const raw of lines) {
        const points = raw.filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
        if (points.length < 2) continue;
        const key = points.map(p => p[0].toFixed(5) + "," + p[1].toFixed(5)).join("|");
        if (seen.has(key)) continue;
        seen.add(key);

        const cumulative = [0];
        for (let i = 1; i < points.length; i++) cumulative.push(cumulative[i - 1] + distanceBetween(points[i - 1], points[i]));
        const length = cumulative[cumulative.length - 1];
        if (length < 38) continue;
        const oneWayValue = feature.properties?.oneway;
        const oneWay = oneWayValue === true || oneWayValue === 1 ||
          ["yes", "true", "1"].includes(String(oneWayValue).toLowerCase());
        const laneCount = Math.max(1, Math.min(4, Number(feature.properties?.lanes) || (oneWay ? 3 : 2)));
        found.push({ points, cumulative, length, cls, oneWay, laneCount });
      }
    }

    // Elegir primero los tramos más próximos al coche del jugador.
    // Los mosaicos contienen líneas que pueden medir cientos de metros:
    // repartir vehículos por porcentajes de toda la línea los dejaba fuera
    // de la cámara aunque el sistema estuviera activo.
    const center = map.getCenter();
    const nearestOnRoute = route => {
      let best = { distance: Infinity, along: 0 };
      for (let i = 1; i < route.points.length; i++) {
        const a = route.points[i - 1], b = route.points[i];
        const latRef = (a[1] + b[1] + center.lat) / 3 * Math.PI / 180;
        const toMeters = p => [
          (p[0] - center.lng) * 111320 * Math.cos(latRef),
          (p[1] - center.lat) * 111320
        ];
        const pa = toMeters(a), pb = toMeters(b);
        const vx = pb[0] - pa[0], vy = pb[1] - pa[1];
        const denom = vx * vx + vy * vy || 1;
        const t = Math.max(0, Math.min(1, -(pa[0] * vx + pa[1] * vy) / denom));
        const dx = pa[0] + vx * t, dy = pa[1] + vy * t;
        const lateral = Math.hypot(dx, dy);
        const segmentLength = route.cumulative[i] - route.cumulative[i - 1];
        const along = route.cumulative[i - 1] + segmentLength * t;
        if (lateral < best.distance) best = { distance: lateral, along };
      }
      return best;
    };
    for (const route of found) {
      const nearest = nearestOnRoute(route);
      route.spawnDistance = nearest.along;
      route.nearestMeters = nearest.distance;
    }
    found.sort((a, b) => a.nearestMeters - b.nearestMeters);
    routes = found.filter(route => route.nearestMeters < 95).slice(0, 8);

    // Respaldo para la zona inicial de Calle Simón Hernández.
    // Si el proveedor vectorial no entrega la capa transportation en los
    // mosaicos visibles, se mantiene tráfico funcional sobre el eje real
    // de la calle entre el punto de salida y la glorieta.
    if (!routes.length) {
      const center = [-3.850021, 40.316936];
      const start = [-3.85091, 40.31747];
      const latRef = (center[1] + start[1]) * 0.5 * Math.PI / 180;
      const east = (start[0] - center[0]) * 111320 * Math.cos(latRef);
      const north = (start[1] - center[1]) * 111320;
      const length = Math.hypot(east, north) || 1;
      const ux = east / length, uy = north / length;
      const toLngLat = (e, n) => [
        center[0] + e / (111320 * Math.cos(center[1] * Math.PI / 180)),
        center[1] + n / 111320
      ];
      const points = [
        toLngLat(-ux * 210, -uy * 210),
        toLngLat(ux * 210, uy * 210),
        toLngLat(ux * 430, uy * 430)
      ];
      const cumulative = [0];
      for (let i = 1; i < points.length; i++) {
        cumulative.push(cumulative[i - 1] + distanceBetween(points[i - 1], points[i]));
      }
      const fallback = { points, cumulative, length: cumulative[cumulative.length - 1], cls: "residential" };
      const fallbackNearest = nearestOnRoute(fallback);
      fallback.spawnDistance = fallbackNearest.along;
      fallback.nearestMeters = fallbackNearest.distance;
      if (fallback.nearestMeters < 180) routes = [fallback];
    }
    if (!routes.length) return false;

    const sprites = ["gta-traffic-white", "gta-traffic-blue", "gta-traffic-red", "gta-traffic-dark"];
    const spawnRoute = routes[0];
    const laneOffsets = spawnRoute.oneWay
      ? (spawnRoute.laneCount >= 3 ? [3.35, 0, -3.35] : [2.25, -2.25])
      : [2.15, -2.15];
    const spritesToUse = spawnRoute.oneWay ? Math.min(9, laneOffsets.length * 3) : 8;
    cars = Array.from({ length: spritesToUse }, (_, i) => {
      const laneIndex = i % laneOffsets.length;
      const direction = spawnRoute.oneWay ? 1 : (i % 2 === 0 ? 1 : -1);
      const offset = 20 + Math.floor(i / laneOffsets.length) * 34;
      const distance = Math.max(2, Math.min(spawnRoute.length - 2,
        spawnRoute.spawnDistance + direction * offset));
      return {
        route: spawnRoute,
        distance,
        direction,
        laneOffset: spawnRoute.oneWay ? laneOffsets[laneIndex] : (direction > 0 ? 2.15 : -2.15),
        speed: 5.2 + (i % 4) * 0.7,
        sprite: sprites[i % sprites.length]
      };
    });
    ready = true;
    return true;
  }

  function pointAt(route, distance, direction) {
    const d = Math.max(0, Math.min(route.length, distance));
    let i = 1;
    while (i < route.cumulative.length - 1 && route.cumulative[i] < d) i++;
    const start = route.points[i - 1];
    const end = route.points[i];
    const span = Math.max(0.001, route.cumulative[i] - route.cumulative[i - 1]);
    const t = (d - route.cumulative[i - 1]) / span;
    const lng = start[0] + (end[0] - start[0]) * t;
    const lat = start[1] + (end[1] - start[1]) * t;
    const latMean = (start[1] + end[1]) * 0.5 * Math.PI / 180;
    const east = (end[0] - start[0]) * Math.cos(latMean);
    const north = end[1] - start[1];
    let bearing = (Math.atan2(east, north) * 180 / Math.PI + 360) % 360;
    if (direction < 0) bearing = (bearing + 180) % 360;

    // Mantener cada sentido en su carril: el desplazamiento lateral
    // se calcula respecto al rumbo final del vehículo, no al eje del tile.
    const laneOffset = arguments.length > 3 && Number.isFinite(arguments[3])
      ? arguments[3] : (direction > 0 ? 2.15 : -2.15);
    const headingRad = bearing * Math.PI / 180;
    const eastOffset = Math.cos(headingRad) * laneOffset;
    const northOffset = -Math.sin(headingRad) * laneOffset;
    const adjustedLng = lng + eastOffset / (111320 * Math.cos(lat * Math.PI / 180));
    const adjustedLat = lat + northOffset / 111320;
    return { coordinates: [adjustedLng, adjustedLat], bearing };
  }

  function publish() {
    if (!ready || !map.getSource(SOURCE)) return;
    const features = cars.map(car => {
      const p = pointAt(car.route, car.distance, car.direction, car.laneOffset);
      const [lng, lat] = p.coordinates;
      const islandNorth = (lat - 40.316936) * 111320;
      const islandEast = (lng + 3.850021) * 111320 * Math.cos(40.316936 * Math.PI / 180);
      // Nunca dibujar tráfico sobre la isleta ajardinada ni la fuente.
      if (Math.hypot(islandNorth, islandEast) < 47) return null;
      return {
        type: "Feature",
        properties: { sprite: car.sprite, bearing: p.bearing },
        geometry: { type: "Point", coordinates: p.coordinates }
      };
    });
    map.getSource(SOURCE).setData({ type: "FeatureCollection", features });
  }

  map.on("idle", () => {
    if (!ready) {
      try {
        if (ensureLayers() && readRoutes()) publish();
      } catch (error) {
        console.error("No se pudo iniciar el tráfico ambiental", error);
      }
    }
  });

  return {
    update(dt) {
      if (!ready) {
        retryElapsed += dt;
        if (retryElapsed >= 2.5) {
          retryElapsed = 0;
          try {
            if (ensureLayers() && readRoutes()) publish();
          } catch (error) {
            console.error("Error al reintentar el tráfico ambiental", error);
          }
        }
        return;
      }
      if (!enabled) return;
      for (const car of cars) {
        car.distance += car.speed * dt * car.direction;
        if (car.distance > car.route.length) {
          car.distance = car.route.length;
          car.direction = -1;
        } else if (car.distance < 0) {
          car.distance = 0;
          car.direction = 1;
        }
      }
      elapsed += dt;
      if (elapsed >= 0.16) {
        elapsed = 0;
        publish();
      }
    },
    setEnabled(value) {
      enabled = Boolean(value);
      if (map.getLayer(LAYER)) map.setLayoutProperty(LAYER, "visibility", enabled ? "visible" : "none");
    },
    get count() { return cars.length; },
    get ready() { return ready; }
  };
}
