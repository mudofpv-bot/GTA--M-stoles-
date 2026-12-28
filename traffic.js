// Tráfico ambiental alineado con la calzada 3D que construye app.js.
// No usa los ejes transportation del mapa base: esos ejes quedan debajo del
// asfalto y no representan los carriles visuales de este prototipo.
export function createTrafficSystem(map, getPlayerState = () => null) {
  const SOURCE = "gta-ambient-traffic-source";
  const LAYER = "gta-ambient-traffic";
  const CENTER = [-3.850021, 40.316936];
  const START = [-3.85091, 40.31747];
  const METERS_PER_DEGREE = 111320;
  let cars = [];
  let ready = false;
  let enabled = true;
  let elapsed = 0;
  let retryElapsed = 0;

  const meters = (a, b) => {
    const lat = (a[1] + b[1]) * 0.5 * Math.PI / 180;
    return [
      (b[0] - a[0]) * METERS_PER_DEGREE * Math.cos(lat),
      (b[1] - a[1]) * METERS_PER_DEGREE
    ];
  };
  const distanceBetween = (a, b) => Math.hypot(...meters(a, b));

  function makeCarSprite(bodyColor, glassColor = "#b9d8e8") {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 112;
    const ctx = canvas.getContext("2d");
    ctx.scale(2, 2);
    ctx.fillStyle = "rgba(0,0,0,.32)";
    ctx.beginPath(); ctx.ellipse(16, 55, 11, 25, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#15191d";
    for (const x of [4, 25]) {
      ctx.beginPath(); ctx.roundRect(x, 17, 4, 13, 2); ctx.fill();
      ctx.beginPath(); ctx.roundRect(x, 43, 4, 13, 2); ctx.fill();
    }
    ctx.fillStyle = bodyColor;
    ctx.strokeStyle = "rgba(255,255,255,.55)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(5, 5, 22, 52, 7); ctx.fill(); ctx.stroke();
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
      map.addSource(SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    }
    if (!map.hasImage("gta-traffic-blue")) map.addImage("gta-traffic-blue", makeCarSprite("#1766a5"), { pixelRatio: 2 });
    if (!map.hasImage("gta-traffic-red")) map.addImage("gta-traffic-red", makeCarSprite("#bd3038"), { pixelRatio: 2 });
    if (!map.hasImage("gta-traffic-white")) map.addImage("gta-traffic-white", makeCarSprite("#d8dadd", "#7893a2"), { pixelRatio: 2 });
    if (!map.hasImage("gta-traffic-dark")) map.addImage("gta-traffic-dark", makeCarSprite("#4a535b", "#9eb6c4"), { pixelRatio: 2 });
    if (!map.getLayer(LAYER)) {
      map.addLayer({
        id: LAYER, type: "symbol", source: SOURCE, minzoom: 14.5,
        layout: {
          "icon-image": ["get", "sprite"],
          "icon-size": ["interpolate", ["linear"], ["zoom"], 14.5, 1.05, 17, 1.65, 20, 1.95],
          "icon-rotate": ["get", "bearing"],
          "icon-rotation-alignment": "map",
          "icon-pitch-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true
        },
        paint: { "icon-opacity": 0.96 }
      });
    }
    map.setLayoutProperty(LAYER, "visibility", enabled ? "visible" : "none");
    return true;
  }

  // Eje del acceso principal: exactamente el mismo eje que usa app.js para
  // construir el asfalto y los tres carriles de la aproximación a la glorieta.
  function buildRoadRoute() {
    const axis = meters(CENTER, START);
    const length = Math.hypot(axis[0], axis[1]) || 1;
    const ux = axis[0] / length;
    const uy = axis[1] / length;
    const toLngLat = (east, north) => [
      CENTER[0] + east / (METERS_PER_DEGREE * Math.cos(CENTER[1] * Math.PI / 180)),
      CENTER[1] + north / METERS_PER_DEGREE
    ];
    // Recorrido desde la parte exterior de la calle hacia la glorieta.
    const points = [toLngLat(ux * 300, uy * 300), toLngLat(ux * 42, uy * 42)];
    const routeLength = distanceBetween(points[0], points[1]);
    return { points, length: routeLength, bearing: (Math.atan2(-axis[0], -axis[1]) * 180 / Math.PI + 360) % 360 };
  }

  function projectPlayer(route, player) {
    const a = route.points[0], b = route.points[1];
    const v = meters(a, b);
    const p = meters(a, [player.lng, player.lat]);
    const denom = v[0] * v[0] + v[1] * v[1] || 1;
    const t = Math.max(0, Math.min(1, (p[0] * v[0] + p[1] * v[1]) / denom));
    const along = t * route.length;
    const nearestEast = v[0] * t;
    const nearestNorth = v[1] * t;
    const dx = p[0] - nearestEast;
    const dy = p[1] - nearestNorth;
    const bearingRad = route.bearing * Math.PI / 180;
    // Coordenada lateral positiva = derecha respecto al sentido hacia la glorieta.
    const lateral = dx * Math.cos(bearingRad) - dy * Math.sin(bearingRad);
    return { along, lateral, distance: Math.hypot(dx, dy) };
  }

  function pointAt(route, along, laneOffset) {
    const t = Math.max(0, Math.min(1, along / route.length));
    const a = route.points[0], b = route.points[1];
    const lng = a[0] + (b[0] - a[0]) * t;
    const lat = a[1] + (b[1] - a[1]) * t;
    const rad = route.bearing * Math.PI / 180;
    // Desplazamiento perpendicular exacto al eje, hacia el centro del carril.
    const east = Math.cos(rad) * laneOffset;
    const north = -Math.sin(rad) * laneOffset;
    return {
      coordinates: [
        lng + east / (METERS_PER_DEGREE * Math.cos(lat * Math.PI / 180)),
        lat + north / METERS_PER_DEGREE
      ],
      bearing: route.bearing
    };
  }

  function readRoutes() {
    const route = buildRoadRoute();
    const player = getPlayerState?.() || {};
    const projected = Number.isFinite(player.lng) && Number.isFinite(player.lat)
      ? projectPlayer(route, player) : { along: 160, lateral: 0, distance: 0 };
    if (projected.distance > 28) return false;

    const sprites = ["gta-traffic-white", "gta-traffic-blue", "gta-traffic-red", "gta-traffic-dark"];
    // Los separadores de app.js están a -2,5 m y +2,5 m:
    // los centros de los tres carriles son -5, 0 y +5 m.
    const lanes = [-5, 0, 5];
    const offsets = [20, 58];
    cars = [];
    lanes.forEach((laneOffset, laneIndex) => {
      offsets.forEach((ahead, rowIndex) => {
        let along = projected.along + ahead;
        if (along > route.length - 8) along = route.length - 12 - rowIndex * 12;
        cars.push({
          route,
          distance: along,
          laneOffset,
          speed: 7.0 + ((laneIndex + rowIndex) % 3) * 1.1,
          sprite: sprites[(laneIndex + rowIndex) % sprites.length]
        });
      });
    });
    ready = true;
    return true;
  }

  function publish() {
    if (!ready || !map.getSource(SOURCE)) return;
    const features = cars.map(car => {
      const p = pointAt(car.route, car.distance, car.laneOffset);
      return {
        type: "Feature",
        properties: { sprite: car.sprite, bearing: p.bearing },
        geometry: { type: "Point", coordinates: p.coordinates }
      };
    });
    map.getSource(SOURCE).setData({ type: "FeatureCollection", features });
  }

  function updateCars(dt) {
    const player = getPlayerState?.() || {};
    const playerValid = Number.isFinite(player.lng) && Number.isFinite(player.lat);
    const projected = playerValid ? projectPlayer(cars[0].route, player) : null;
    const playerHeading = Number.isFinite(player.heading) ? player.heading : cars[0].route.bearing;
    const headingDiff = Math.abs(((playerHeading - cars[0].route.bearing + 540) % 360) - 180);
    const playerOnThisRoad = projected && projected.distance < 12 && headingDiff < 70;

    for (const car of cars) {
      let speed = car.speed;
      if (playerOnThisRoad) {
        const sameLane = Math.abs(projected.lateral - car.laneOffset) < 2.2;
        const gap = car.distance - projected.along;
        // Sólo frena el coche que comparte carril y está cerca del Honda.
        // No se usa distancia radial: los coches de los otros dos carriles
        // siguen circulando y nunca se quedan bloqueados en paralelo.
        if (sameLane && Math.abs(gap) < 11) speed = 0;
        else if (sameLane && gap > 0 && gap < 24 && Number.isFinite(player.speed)) {
          speed = Math.min(speed, Math.max(1.2, player.speed / 3.6 + (gap - 10) * 0.35));
        }
      }
      car.distance += speed * dt;
      if (car.distance > car.route.length - 5) {
        // Reinicio fuera del área visible, sin saltos delante del jugador.
        car.distance = 8 + Math.random() * 18;
      }
    }
  }

  map.on("idle", () => {
    if (!ready) {
      try { if (ensureLayers() && readRoutes()) publish(); }
      catch (error) { console.error("No se pudo iniciar el tráfico ambiental", error); }
    }
  });

  return {
    update(dt) {
      if (!ready) {
        retryElapsed += dt;
        if (retryElapsed >= 2.5) {
          retryElapsed = 0;
          try { if (ensureLayers() && readRoutes()) publish(); }
          catch (error) { console.error("Error al iniciar tráfico", error); }
        }
        return;
      }
      if (!enabled) return;
      updateCars(dt);
      elapsed += dt;
      if (elapsed >= 0.16) { elapsed = 0; publish(); }
    },
    setEnabled(value) {
      enabled = Boolean(value);
      if (map.getLayer(LAYER)) map.setLayoutProperty(LAYER, "visibility", enabled ? "visible" : "none");
    },
    get count() { return cars.length; },
    get ready() { return ready; }
  };
}
