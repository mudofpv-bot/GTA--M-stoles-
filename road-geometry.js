// GTA Móstoles: superficies viales poligonales generadas desde ejes OSM.
// Las anchuras son metros reales y dependen de la jerarquía de cada vía.
export function createRoadGeometry(map) {
  const SOURCE = "gta-road-polygons";
  const LAYERS = ["gta-sidewalk-polygons", "gta-curb-polygons", "gta-asphalt-polygons"];
  const widths = {
    motorway: 15.0, trunk: 13.5, primary: 12.5, secondary: 10.5,
    tertiary: 8.5, minor: 7.0, residential: 7.0, unclassified: 7.0,
    service: 4.8, living_street: 5.5, track: 3.8
  };
  const sidewalk = { motorway: 2.2, trunk: 2.0, primary: 2.0, secondary: 1.8,
    tertiary: 1.7, minor: 1.55, residential: 1.55, unclassified: 1.5,
    service: 1.25, living_street: 1.5, track: 0.8 };
  let refreshQueued = false;
  let lastSignature = "";
  let lastRefresh = 0;

  const metersPerDegree = lat => 111320 * Math.cos(lat * Math.PI / 180);
  function offsetLine(line, offsetMeters) {
    const left = [], right = [];
    for (let i = 0; i < line.length; i++) {
      const p = line[i], a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
      const lat = p[1], mx = metersPerDegree(lat), dx = (b[0] - a[0]) * mx, dy = (b[1] - a[1]) * 111320;
      const len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
      const ox = nx * offsetMeters / mx, oy = ny * offsetMeters / 111320;
      left.push([p[0] + ox, p[1] + oy]);
      right.push([p[0] - ox, p[1] - oy]);
    }
    return { left, right };
  }
  function stripSide(line, side, inner, outer) {
    const a = offsetLine(line, side * outer), b = offsetLine(line, side * inner);
    const outerSide = side > 0 ? a.left : a.right;
    const innerSide = side > 0 ? b.left : b.right;
    return [...outerSide, ...innerSide.slice().reverse()];
  }
  function polygon(ring, props) {
    if (ring.length < 4) return null;
    const closed = ring.concat([ring[0]]);
    return { type: "Feature", properties: props, geometry: { type: "Polygon", coordinates: [closed] } };
  }
  function refresh(force = false) {
    refreshQueued = false;
    if (!map.isStyleLoaded() || !map.getSource("openmaptiles")) return;
    const now = performance.now();
    if (!force && now - lastRefresh < 650) return;
    lastRefresh = now;
    let sourceFeatures = [];
    try { sourceFeatures = map.querySourceFeatures("openmaptiles", { sourceLayer: "transportation" }) || []; }
    catch (_) { return; }
    const seen = new Set(), features = [];
    const center = map.getCenter();
    const cos = Math.cos(center.lat * Math.PI / 180);
    const maxDistance = 1500;
    for (const feature of sourceFeatures) {
      const props = feature.properties || {};
      const cls = String(props.class || props.subclass || "").toLowerCase();
      const roadWidth = widths[cls];
      if (!roadWidth || props.brunnel === "tunnel" || props.brunnel === "bridge") continue;
      const geometries = feature.geometry?.type === "LineString" ? [feature.geometry.coordinates]
        : feature.geometry?.type === "MultiLineString" ? feature.geometry.coordinates : [];
      for (const raw of geometries) {
        const line = raw.filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
        if (line.length < 2) continue;
        const mid = line[Math.floor(line.length / 2)];
        const distance = Math.hypot((mid[0] - center.lng) * 111320 * cos, (mid[1] - center.lat) * 111320);
        if (distance > maxDistance) continue;
        const sig = cls + ":" + line.map(p => p[0].toFixed(5) + "," + p[1].toFixed(5)).join("|");
        if (seen.has(sig)) continue;
        seen.add(sig);
        const half = roadWidth / 2, sw = sidewalk[cls] || 1.5;
        const road = offsetLine(line, half);
        const asphalt = [...road.left, ...road.right.slice().reverse()];
        const curbOuter = stripSide(line, 1, half, half + 0.28);
        const curbInner = stripSide(line, -1, half, half + 0.28);
        const walkLeft = stripSide(line, 1, half + 0.28, half + 0.28 + sw);
        const walkRight = stripSide(line, -1, half + 0.28, half + 0.28 + sw);
        const idProps = { class: cls, lanes: Number(props.lanes) || 0 };
        const f0 = polygon(walkLeft, idProps), f1 = polygon(walkRight, idProps);
        const f2 = polygon(curbOuter, idProps), f2b = polygon(curbInner, idProps);
        const f4 = polygon(asphalt, idProps);
        if (f0) features.push({ ...f0, properties: { ...idProps, kind: "sidewalk" } });
        if (f1) features.push({ ...f1, properties: { ...idProps, kind: "sidewalk" } });
        if (f2) features.push({ ...f2, properties: { ...idProps, kind: "curb" } });
        if (f2b) features.push({ ...f2b, properties: { ...idProps, kind: "curb" } });
        if (f4) features.push({ ...f4, properties: { ...idProps, kind: "asphalt" } });
      }
    }
    // Firma compacta de toda la geometría: detecta cambios de teselas aunque el recuento coincida.
    let hash = 2166136261;
    for (const key of seen) {
      for (let i = 0; i < key.length; i++) {
        hash ^= key.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
    }
    const signature = features.length + ":" + (hash >>> 0);
    if (!force && signature === lastSignature) return;
    lastSignature = signature;
    const data = { type: "FeatureCollection", features };
    if (!map.getSource(SOURCE)) {
      map.addSource(SOURCE, { type: "geojson", data, tolerance: 0.5, buffer: 64 });
      const firstSymbol = (map.getStyle().layers || []).find(l => l.type === "symbol" && l.layout?.["text-field"]);
      const before = firstSymbol?.id;
      map.addLayer({ id: LAYERS[0], type: "fill", source: SOURCE, filter: ["==", ["get", "kind"], "sidewalk"],
        paint: { "fill-color": "#c8c2b7", "fill-opacity": 1, "fill-antialias": true } }, before);
      map.addLayer({ id: LAYERS[1], type: "fill", source: SOURCE, filter: ["==", ["get", "kind"], "curb"],
        paint: { "fill-color": "#9f9b94", "fill-opacity": 1 } }, before);
      map.addLayer({ id: LAYERS[2], type: "fill", source: SOURCE, filter: ["==", ["get", "kind"], "asphalt"],
        paint: { "fill-color": "#62686a", "fill-opacity": 1 } }, before);
    } else {
      map.getSource(SOURCE).setData(data);
    }
  }
  function schedule(force = false) {
    if (refreshQueued) return;
    refreshQueued = true;
    requestAnimationFrame(() => refresh(force));
  }
  map.on("idle", () => schedule(false));
  map.on("moveend", () => schedule(true));
  map.on("sourcedata", event => {
    if (event.sourceId === "openmaptiles" && event.isSourceLoaded) schedule(false);
  });
  return { refresh: () => refresh(true), destroy() {
    map.off("idle", schedule); map.off("moveend", schedule);
    for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(SOURCE)) map.removeSource(SOURCE);
  } };
}
