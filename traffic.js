// Tráfico ambiental de GTA Móstoles: rutas completas por los accesos y la glorieta.
// La geometría se construye en metros sobre la misma glorieta y los mismos cuatro
// brazos que app.js. No se utilizan los ejes transportation del mapa base.
export function createTrafficSystem(map, getPlayerState = () => null) {
  const SOURCE = "gta-ambient-traffic-source";
  const LAYER = "gta-ambient-traffic";
  const CENTER = [-3.85372, 40.31807];
  const START = [-3.85372, 40.31807];
  const M = 111320;
  const LAT = CENTER[1] * Math.PI / 180;
  const COS = Math.cos(LAT);
  const toLL = (e, n) => [CENTER[0] + e / (M * COS), CENTER[1] + n / M];
  const toEN = ([lng, lat]) => [(lng - CENTER[0]) * M * COS, (lat - CENTER[1]) * M];
  const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
  const startEN = toEN(START);
  const laneOffsets = [-1.7, 1.7];
  const spriteNames = ["gta-traffic-white","gta-traffic-blue","gta-traffic-red","gta-traffic-dark"];
  const pedestrianSpriteNames = ["gta-pedestrian-0","gta-pedestrian-1","gta-pedestrian-2","gta-pedestrian-3","gta-pedestrian-elder-0","gta-pedestrian-elder-1","gta-pedestrian-elder-2","gta-pedestrian-elder-3"];
  const pedestrianSource = "gta-ambient-pedestrians-source";
  const pedestrianLayer = "gta-ambient-pedestrians";
  let pedestrians = [];
  let pedestrianElapsed = 0;
  let cars = [];
  let ready = false;
  let enabled = true;
  let elapsed = 0;
  let simulationElapsed = 0;
  let retryElapsed = 0;
  let spawnIndex = 0;

  function makeCarSprite(bodyColor, glassColor = "#b9d8e8") {
    const canvas = document.createElement("canvas");
    canvas.width = 64; canvas.height = 112;
    const ctx = canvas.getContext("2d"); ctx.scale(2,2);
    // Silueta de berlina vista desde arriba: capó, habitáculo y maletero separados.
    ctx.fillStyle = "rgba(0,0,0,.34)";
    ctx.beginPath(); ctx.ellipse(16,56,13,27,0,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = "#11171c";
    for (const x of [2.8,25.2]) {
      ctx.beginPath(); ctx.roundRect(x,15,4,14,1.5); ctx.fill();
      ctx.beginPath(); ctx.roundRect(x,43,4,14,1.5); ctx.fill();
    }
    ctx.fillStyle = "#202a31";
    ctx.beginPath();
    ctx.moveTo(8,3); ctx.quadraticCurveTo(16,1,24,3);
    ctx.lineTo(27,11); ctx.lineTo(28,48); ctx.quadraticCurveTo(27,56,22,58);
    ctx.lineTo(10,58); ctx.quadraticCurveTo(5,56,4,48);
    ctx.lineTo(5,11); ctx.closePath(); ctx.fill();
    ctx.fillStyle = bodyColor;
    ctx.beginPath();
    ctx.moveTo(9,4); ctx.quadraticCurveTo(16,2,23,4);
    ctx.lineTo(26,12); ctx.lineTo(27,47); ctx.quadraticCurveTo(26,55,21,56);
    ctx.lineTo(11,56); ctx.quadraticCurveTo(6,55,5,47);
    ctx.lineTo(6,12); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.58)"; ctx.lineWidth = .8; ctx.stroke();
    // Parabrisas y luneta en tonos distintos, con pilares visibles.
    ctx.fillStyle = glassColor;
    ctx.beginPath(); ctx.moveTo(8,12); ctx.quadraticCurveTo(16,9,24,12);
    ctx.lineTo(24,22); ctx.quadraticCurveTo(16,25,8,22); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#182b38";
    ctx.beginPath(); ctx.moveTo(8,39); ctx.quadraticCurveTo(16,36,24,39);
    ctx.lineTo(23,48); ctx.quadraticCurveTo(16,51,9,48); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.28)";
    ctx.fillRect(7,27,18,1.2);
    ctx.fillStyle = "#f6f0d7"; ctx.fillRect(6,5,5,2); ctx.fillRect(21,5,5,2);
    ctx.fillStyle = "#f0444a"; ctx.fillRect(6,53,5,2); ctx.fillRect(21,53,5,2);
    ctx.fillStyle = "#aeb7bd"; ctx.fillRect(11,3,10,1);
    return {width:64,height:112,data:ctx.getImageData(0,0,64,112).data};
  }

  function makePedestrianSprite(frame = 0) {
    // Cuatro poses alternas para un ciclo de caminata visible desde la cámara.
    const canvas = document.createElement("canvas");
    canvas.width = 64; canvas.height = 96;
    const ctx = canvas.getContext("2d");
    ctx.scale(2,2);
    const swing = [0, 1, 0, -1][frame % 4];

    ctx.fillStyle = "rgba(0,0,0,.24)";
    ctx.beginPath(); ctx.ellipse(16,44,9,3,0,0,Math.PI*2); ctx.fill();

    // Piernas articuladas: se alterna el avance de cada pie.
    ctx.strokeStyle = "#263342"; ctx.lineWidth = 5; ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(14,27); ctx.lineTo(14 - swing*3,37); ctx.lineTo(11 - swing*5,41);
    ctx.moveTo(18,27); ctx.lineTo(18 + swing*3,37); ctx.lineTo(21 + swing*5,41);
    ctx.stroke();
    ctx.fillStyle = "#18212a";
    ctx.beginPath(); ctx.roundRect(7 - swing*5,39,8,4,2); ctx.fill();
    ctx.beginPath(); ctx.roundRect(17 + swing*5,39,8,4,2); ctx.fill();

    // Brazos oscilan en sentido contrario a las piernas.
    ctx.strokeStyle = "#d9aa87"; ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(10,17); ctx.lineTo(6 + swing*2,25 - swing*1.5);
    ctx.moveTo(22,17); ctx.lineTo(26 - swing*2,25 + swing*1.5);
    ctx.stroke();

    ctx.fillStyle = "#263f55";
    ctx.beginPath(); ctx.roundRect(9,14,14,16,4); ctx.fill();
    ctx.fillStyle = "#e5e9e9"; ctx.fillRect(14,14,4,3);
    ctx.fillStyle = "#d9aa87";
    ctx.beginPath(); ctx.roundRect(14,11,4,5,1.5); ctx.fill();

    ctx.fillStyle = "#26303a";
    ctx.beginPath(); ctx.arc(16,7.5,6,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = "#e8bd98";
    ctx.beginPath(); ctx.arc(16,8.5,4.6,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = "#26303a";
    ctx.beginPath(); ctx.arc(16,5.2,4.8,Math.PI,Math.PI*2); ctx.fill();
    ctx.fillRect(11.4,5,2,4);

    return {width:64,height:96,data:ctx.getImageData(0,0,64,96).data};
  }

  function makeElderlyLadySprite(frame = 0) {
    // NPC mayor con silueta más legible: pelo plateado, gafas, abrigo,
    // bufanda, bolso y pasos alternos de amplitud moderada.
    const canvas=document.createElement("canvas");
    canvas.width=64;canvas.height=96;
    const ctx=canvas.getContext("2d");ctx.scale(2,2);
    const swing=[-1,1,1,-1][frame%4];
    ctx.fillStyle="rgba(0,0,0,.24)";
    ctx.beginPath();ctx.ellipse(16,44,10,3,0,0,Math.PI*2);ctx.fill();

    // Piernas y zapatos.
    ctx.strokeStyle="#4a4148";ctx.lineWidth=4.2;ctx.lineCap="round";
    ctx.beginPath();
    ctx.moveTo(13,29);ctx.lineTo(12-swing*2.2,38);
    ctx.moveTo(19,29);ctx.lineTo(20+swing*2.2,38);ctx.stroke();
    ctx.fillStyle="#302e35";
    ctx.beginPath();ctx.roundRect(6-swing*2,37,9,4,2);ctx.fill();
    ctx.beginPath();ctx.roundRect(17+swing*2,37,9,4,2);ctx.fill();

    // Abrigo largo con cuello, solapas y botones.
    ctx.fillStyle="#4e526d";
    ctx.beginPath();ctx.moveTo(10,22);ctx.lineTo(22,22);ctx.lineTo(25,39);ctx.lineTo(7,39);ctx.closePath();ctx.fill();
    ctx.fillStyle="#786078";ctx.beginPath();ctx.roundRect(9,14,14,16,4);ctx.fill();
    ctx.fillStyle="#d6c6b8";ctx.beginPath();ctx.moveTo(12,14);ctx.lineTo(16,18);ctx.lineTo(14,22);ctx.closePath();ctx.fill();
    ctx.beginPath();ctx.moveTo(20,14);ctx.lineTo(16,18);ctx.lineTo(18,22);ctx.closePath();ctx.fill();
    ctx.fillStyle="#d9b98f";ctx.fillRect(15.5,22,1.2,1.2);ctx.fillRect(15.5,26,1.2,1.2);ctx.fillRect(15.5,30,1.2,1.2);
    ctx.fillStyle="#a58a72";ctx.fillRect(11,34,3,2);

    // Brazos con leve balanceo y bolso cruzado.
    ctx.strokeStyle="#d6aa8d";ctx.lineWidth=3.1;ctx.lineCap="round";
    ctx.beginPath();ctx.moveTo(10,18);ctx.lineTo(7+swing,27);ctx.moveTo(22,18);ctx.lineTo(25-swing,27);ctx.stroke();
    ctx.strokeStyle="#59483f";ctx.lineWidth=1.2;ctx.beginPath();ctx.moveTo(22,18);ctx.lineTo(26,34);ctx.stroke();
    ctx.fillStyle="#855e4b";ctx.beginPath();ctx.roundRect(23,32,7,7,2);ctx.fill();
    ctx.fillStyle="#b98f6c";ctx.fillRect(24,33,5,1);

    // Cuello, cara, gafas y cabello plateado recogido.
    ctx.fillStyle="#d7ad91";ctx.fillRect(14,11,4,5);
    ctx.fillStyle="#d5d4d0";ctx.beginPath();ctx.arc(16,7.5,7,0,Math.PI*2);ctx.fill();
    ctx.beginPath();ctx.arc(22,5,3.2,0,Math.PI*2);ctx.fill();
    ctx.fillStyle="#e9c09f";ctx.beginPath();ctx.arc(16,8.5,4.7,0,Math.PI*2);ctx.fill();
    ctx.fillStyle="#c8c8c5";ctx.beginPath();ctx.arc(16,5.1,5,Math.PI,Math.PI*2);ctx.fill();
    ctx.fillRect(11.2,5,2,4);
    ctx.strokeStyle="#665c5b";ctx.lineWidth=.65;
    ctx.strokeRect(12,7.5,3.2,2);ctx.strokeRect(16.8,7.5,3.2,2);
    ctx.beginPath();ctx.moveTo(15.2,8.4);ctx.lineTo(16.8,8.4);ctx.stroke();
    ctx.fillStyle="#6d615e";ctx.fillRect(13,8,1,1);ctx.fillRect(18,8,1,1);
    ctx.fillStyle="#b77e73";ctx.fillRect(15,11,2,0.8);
    return {width:64,height:96,data:ctx.getImageData(0,0,64,96).data};
  }

  function makeElderlyLyingSprite() {
    // Vista cenital simplificada de la señora tendida, con brazos y piernas
    // separados para que la pose se lea claramente a escala de juego.
    const canvas=document.createElement("canvas");
    canvas.width=128;canvas.height=80;
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="rgba(0,0,0,.25)";
    ctx.beginPath();ctx.ellipse(64,41,43,17,0,0,Math.PI*2);ctx.fill();

    // Brazos extendidos.
    ctx.strokeStyle="#d8ae91";ctx.lineWidth=7;ctx.lineCap="round";
    ctx.beginPath();ctx.moveTo(51,34);ctx.lineTo(30,18);ctx.moveTo(51,44);ctx.lineTo(30,59);ctx.stroke();
    ctx.fillStyle="#e8bd9d";
    ctx.beginPath();ctx.arc(28,17,5,0,Math.PI*2);ctx.arc(28,60,5,0,Math.PI*2);ctx.fill();

    // Abrigo y falda.
    ctx.fillStyle="#765d79";ctx.beginPath();ctx.roundRect(43,26,39,27,11);ctx.fill();
    ctx.fillStyle="#4e526d";ctx.beginPath();ctx.moveTo(76,27);ctx.lineTo(103,21);ctx.lineTo(111,58);ctx.lineTo(78,54);ctx.closePath();ctx.fill();
    ctx.fillStyle="#d7c8b7";ctx.fillRect(54,29,4,20);
    ctx.fillStyle="#d9b98f";ctx.fillRect(63,34,3,3);ctx.fillRect(63,43,3,3);

    // Piernas separadas y zapatos.
    ctx.strokeStyle="#4a4148";ctx.lineWidth=8;ctx.lineCap="round";
    ctx.beginPath();ctx.moveTo(101,31);ctx.lineTo(119,17);ctx.moveTo(101,49);ctx.lineTo(119,64);ctx.stroke();
    ctx.fillStyle="#302e35";
    ctx.beginPath();ctx.ellipse(120,16,7,4,-.45,0,Math.PI*2);ctx.ellipse(120,65,7,4,.45,0,Math.PI*2);ctx.fill();

    // Cabeza y moño plateado.
    ctx.fillStyle="#e9c09f";ctx.beginPath();ctx.arc(43,40,11,0,Math.PI*2);ctx.fill();
    ctx.fillStyle="#d1d0cc";ctx.beginPath();ctx.arc(40,37,12,Math.PI,Math.PI*2);ctx.fill();
    ctx.beginPath();ctx.arc(32,32,5,0,Math.PI*2);ctx.fill();
    ctx.strokeStyle="#665c5b";ctx.lineWidth=1.2;ctx.strokeRect(35,38,7,4);ctx.strokeRect(45,38,7,4);
    ctx.beginPath();ctx.moveTo(42,40);ctx.lineTo(45,40);ctx.stroke();
    return {width:128,height:80,data:ctx.getImageData(0,0,128,80).data};
  }

  function ensureLayers() {
    if (!map.isStyleLoaded()) return false;
    if (!map.getSource(SOURCE)) map.addSource(SOURCE,{type:"geojson",data:{type:"FeatureCollection",features:[]}});
    if (!map.hasImage(spriteNames[0])) map.addImage(spriteNames[0],makeCarSprite("#d8dadd","#7893a2"),{pixelRatio:2});
    if (!map.hasImage(spriteNames[1])) map.addImage(spriteNames[1],makeCarSprite("#1766a5"),{pixelRatio:2});
    if (!map.hasImage(spriteNames[2])) map.addImage(spriteNames[2],makeCarSprite("#bd3038"),{pixelRatio:2});
    if (!map.hasImage(spriteNames[3])) map.addImage(spriteNames[3],makeCarSprite("#4a535b","#9eb6c4"),{pixelRatio:2});
    if (!map.getLayer(LAYER)) map.addLayer({
      id:LAYER,type:"symbol",source:SOURCE,minzoom:14.5,
      layout:{
        "icon-image":["get","sprite"],
        "icon-size":["interpolate",["linear"],["zoom"],14.5,1.18,17,1.68,20,2.20,21,2.34],
        "icon-rotate":["get","bearing"],
        "icon-rotation-alignment":"map","icon-pitch-alignment":"map",
        "icon-allow-overlap":true,"icon-ignore-placement":true
      },
      paint:{"icon-opacity":0.97}
    });
    if (!map.getSource(pedestrianSource)) map.addSource(pedestrianSource,{type:"geojson",data:{type:"FeatureCollection",features:[]}});
    for(let frame=0;frame<4;frame++) {
      if(!map.hasImage(pedestrianSpriteNames[frame])) map.addImage(pedestrianSpriteNames[frame],makePedestrianSprite(frame),{pixelRatio:2});
      if(!map.hasImage(pedestrianSpriteNames[frame+4])) map.addImage(pedestrianSpriteNames[frame+4],makeElderlyLadySprite(frame),{pixelRatio:2});
    }
    if(!map.hasImage("gta-pedestrian-elder-lying")) map.addImage("gta-pedestrian-elder-lying",makeElderlyLyingSprite(),{pixelRatio:2});
    if (!map.getLayer(pedestrianLayer)) map.addLayer({
      id:pedestrianLayer,type:"symbol",source:pedestrianSource,minzoom:16,
      layout:{
        "icon-image":["get","sprite"],
        "icon-size":["interpolate",["linear"],["zoom"],16,0.88,18,1.14,20,1.42,21,1.54],
        "icon-rotate":0,
        "icon-rotation-alignment":"viewport","icon-pitch-alignment":"viewport",
        "icon-allow-overlap":true,"icon-ignore-placement":true
      },
      paint:{"icon-opacity":["get","opacity"]}
    });
    map.setLayoutProperty(LAYER,"visibility",enabled?"visible":"none");
    map.setLayoutProperty(pedestrianLayer,"visibility",enabled?"visible":"none");
    // Asegurar que coches y peatones queden por encima de las capas del mapa.
    if(map.getLayer(LAYER)) map.moveLayer(LAYER);
    if(map.getLayer(pedestrianLayer)) map.moveLayer(pedestrianLayer);
    return true;
  }

  const add = (arr,p) => arr.push(p);
  function cubic(p0,p1,p2,p3,steps=18) {
    const out=[];
    for(let i=1;i<=steps;i++){
      const t=i/steps, q=1-t;
      out.push([
        q*q*q*p0[0]+3*q*q*t*p1[0]+3*q*t*t*p2[0]+t*t*t*p3[0],
        q*q*q*p0[1]+3*q*q*t*p1[1]+3*q*t*t*p2[1]+t*t*t*p3[1]
      ]);
    }
    return out;
  }
  function buildRoute(entryAngle,laneIndex,exitSteps) {
    const u=[Math.cos(entryAngle),Math.sin(entryAngle)];
    const perp=[-u[1],u[0]];
    const off=laneOffsets[laneIndex], radius=laneRadii[laneIndex];
    const p0=[u[0]*160+perp[0]*off,u[1]*160+perp[1]*off];
    const p1=[u[0]*76+perp[0]*off,u[1]*76+perp[1]*off];
    const points=[p0,p1];
    // Entrada curvada desde el brazo radial al carril circular.
    const tangent=[-Math.sin(entryAngle),Math.cos(entryAngle)];
    const ringStart=[u[0]*radius,u[1]*radius];
    const enter=cubic(p1,[p1[0]-u[0]*12,p1[1]-u[1]*12],
      [ringStart[0]-tangent[0]*12,ringStart[1]-tangent[1]*12],ringStart);
    points.push(...enter);

    // La circulación española es antihoraria vista desde arriba.
    const exitAngle=entryAngle+exitSteps*Math.PI/2;
    const arcSteps=Math.max(24,Math.round(exitSteps*32));
    for(let i=1;i<=arcSteps;i++){
      const angle=entryAngle+(exitAngle-entryAngle)*i/arcSteps;
      add(points,[Math.cos(angle)*radius,Math.sin(angle)*radius]);
    }
    const exitU=[Math.cos(exitAngle),Math.sin(exitAngle)];
    const exitT=[-Math.sin(exitAngle),Math.cos(exitAngle)];
    const ringEnd=points[points.length-1];
    const out=[exitU[0]*76+(-exitU[1])*off,exitU[1]*76+exitU[0]*off];
    const leave=cubic(ringEnd,
      [ringEnd[0]+exitT[0]*12,ringEnd[1]+exitT[1]*12],
      [out[0]-exitU[0]*12,out[1]-exitU[1]*12],out);
    points.push(...leave);
    points.push([exitU[0]*160+(-exitU[1])*off,exitU[1]*160+exitU[0]*off]);

    let cumulative=[0];
    for(let i=1;i<points.length;i++) cumulative.push(cumulative[i-1]+distance(points[i-1],points[i]));
    return {points,cumulative,length:cumulative[cumulative.length-1],laneIndex};
  }

  function pointAt(route,progress) {
    const d=Math.max(0,Math.min(route.length,progress));
    const sample=distance=>{
      let lo=0,hi=route.cumulative.length-1;
      while(lo<hi){const mid=(lo+hi)>>1;if(route.cumulative[mid]<distance)lo=mid+1;else hi=mid;}
      const i=Math.max(1,lo),a=route.points[i-1],b=route.points[i];
      const seg=route.cumulative[i]-route.cumulative[i-1]||1;
      const f=(distance-route.cumulative[i-1])/seg;
      return [a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f];
    };
    const [east,north]=sample(d);
    const before=sample(Math.max(0,d-2.2));
    const after=sample(Math.min(route.length,d+2.2));
    const bearing=(Math.atan2(after[0]-before[0],after[1]-before[1])*180/Math.PI+360)%360;
    return {coordinates:toLL(east,north),east,north,bearing};
  }

  function buildRoadRoutes() {
    const features=map.querySourceFeatures("openmaptiles",{sourceLayer:"transportation"})||[];
    const player=getPlayerState?.()||{};
    const routeCenter=Number.isFinite(player.lng)&&Number.isFinite(player.lat)
      ? toEN([player.lng,player.lat]) : startEN;
    const routes=[],seen=new Set();
    const excluded=new Set(["rail","railway","transit","platform","footway","path","pedestrian","steps","cycleway","bridleway"]);
    function offset(line,meters) {
      const out=[];
      for(let i=0;i<line.length;i++){
        const p=line[i],a=line[Math.max(0,i-1)],b=line[Math.min(line.length-1,i+1)];
        const lat=p[1]*Math.PI/180,cos=Math.cos(lat);
        const dx=(b[0]-a[0])*M*cos,dy=(b[1]-a[1])*M,len=Math.hypot(dx,dy)||1;
        out.push([p[0]-(dy/len)*meters/(M*cos),p[1]+(dx/len)*meters/M]);
      }
      return out;
    }
    for(const f of features){
      const props=f.properties||{},cls=String(props.class||props.subclass||"").toLowerCase();
      if(!cls||excluded.has(cls)||props.brunnel==="tunnel"||props.brunnel==="bridge")continue;
      const lines=f.geometry?.type==="LineString"?[f.geometry.coordinates]:f.geometry?.type==="MultiLineString"?f.geometry.coordinates:[];
      for(const raw of lines){
        const clean=raw.filter(p=>Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1]));
        if(clean.length<2)continue;
        const pts=clean.map(toEN),mid=pts[Math.floor(pts.length/2)];
        if(Math.hypot(mid[0]-routeCenter[0],mid[1]-routeCenter[1])>900)continue;
        const sig=cls+":"+clean.map(p=>p[0].toFixed(5)+","+p[1].toFixed(5)).join("|");
        if(seen.has(sig))continue;seen.add(sig);
        const reverseOnly=props.oneway===-1||props.oneway==="-1"||props.oneway==="reverse";
        const oneWay=reverseOnly||props.oneway===true||props.oneway===1||props.oneway==="yes"||props.oneway==="1";
        const laneCount=Math.max(1,Math.min(6,Number(props.lanes)||2));
        const lanesPerDirection=oneWay?laneCount:Math.ceil(laneCount/2);
        const laneOffset=Math.max(1.55,Math.min(5.2,lanesPerDirection*3.1/2));
        // Circulación por la derecha: cada vehículo se coloca a la derecha
        // del sentido de su ruta, no a la izquierda del eje OSM.
        const sequences=reverseOnly
          ? [offset(clean,laneOffset).map(toEN).reverse()]
          : oneWay
            ? [offset(clean,-laneOffset).map(toEN)]
            : [offset(clean,-laneOffset).map(toEN),offset(clean,laneOffset).map(toEN).reverse()];
        for(const sequence of sequences){
          let cumulative=[0];
          for(let i=1;i<sequence.length;i++)cumulative.push(cumulative[i-1]+distance(sequence[i-1],sequence[i]));
          const length=cumulative[cumulative.length-1];
          if(length<10)continue;
          routes.push({points:sequence,cumulative,length,laneIndex:routes.length%2});
        }
      }
    }
    return routes;
  }
  let allRoutes=[];

  function nearestRouteProgress(route,target) {
    let bestDistance=Infinity,bestProgress=0;
    for(let i=0;i<route.points.length;i++) {
      const p=route.points[i],d=distance(p,target);
      if(d<bestDistance){bestDistance=d;bestProgress=route.cumulative[i];}
    }
    return {distance:bestDistance,progress:bestProgress};
  }
  function makeCar(route,progress,sprite,speed) {
    return {route,progress,sprite,speed,wait:0};
  }
  function chooseRoute() {
    const route=allRoutes[Math.floor(Math.random()*allRoutes.length)];
    return route;
  }
  function initialiseTraffic() {
    cars=[];
    allRoutes=buildRoadRoutes();
    if(!allRoutes.length){ready=false;return;}
    // Colocar el tráfico alrededor del punto de partida, no disperso por
    // todo el radio de 260 m. Así se ve desde el primer momento al conducir.
    const player=getPlayerState?.()||{};
    const playerPoint=Number.isFinite(player.lng)&&Number.isFinite(player.lat)
      ? toEN([player.lng,player.lat]) : startEN;
    const nearby=allRoutes.map(route=>({route,near:nearestRouteProgress(route,playerPoint)}))
      .filter(x=>x.near.distance<260 && x.route.length>20);
    const pool=nearby.length?nearby:allRoutes.map(route=>({route,near:nearestRouteProgress(route,playerPoint)}))
      .filter(x=>x.near.distance<520 && x.route.length>20);
    const desired=Math.min(34,Math.max(22,pool.length?Math.min(34,pool.length*3):0));
    for(let i=0;i<desired && pool.length;i++) {
      let placed=false;
      for(let attempt=0;attempt<90 && !placed;attempt++) {
        const candidate=pool[(i*3+attempt)%pool.length];
        const route=candidate.route,near=candidate.near;
        const direction=route.length-near.progress>near.progress?1:-1;
        const reach=Math.min(95,route.length*.32);
        const offset=18+Math.random()*reach;
        let progress=near.progress+direction*offset;
        progress=Math.max(3,Math.min(route.length-3,progress));
        const point=pointAt(route,progress);
        const close=cars.some(other=>{
          const q=pointAt(other.route,other.progress);
          return distance([point.east,point.north],[q.east,q.north])<17;
        });
        if(!close) {
          cars.push(makeCar(route,progress,spriteNames[(i+attempt)%spriteNames.length],7.2+Math.random()*3.5));
          placed=true;
        }
      }
    }
    console.info("Tráfico GTA: rutas",allRoutes.length,"cercanas",pool.length,"coches",cars.length);
    initialisePedestrians();
    ready=cars.length>0;
    if(!ready) console.warn("Tráfico GTA: esperando teselas de carretera válidas");
  }

  // Los peatones se desplazan por los itinerarios peatonales reales:
  // aceras paralelas a los ejes OSM y pasos peatonales etiquetados.
  let pedestrianRoutes = [];
  function buildPedestrianRoutes() {
    const features = map.querySourceFeatures("openmaptiles", {sourceLayer:"transportation"}) || [];
    const routes = [];
    const seen = new Set();
    // Anchuras alineadas con road-geometry.js: el peatón camina en el
    // centro de la acera, nunca sobre el borde del asfalto.
    const roadWidths = {
      motorway:15.5, trunk:13.5, primary:12.5, secondary:10.5,
      tertiary:8.5, minor:7.0, street:7.0, residential:7.0,
      unclassified:6.8, living_street:5.5, service:4.8
    };
    function offsetPath(line, offset) {
      const left=[], right=[];
      for(let i=0;i<line.length;i++) {
        const p=line[i], prev=line[Math.max(0,i-1)], next=line[Math.min(line.length-1,i+1)];
        const lat=p[1]*Math.PI/180, cos=Math.max(.1,Math.cos(lat));
        const dx=(next[0]-prev[0])*M*cos, dy=(next[1]-prev[1])*M;
        const len=Math.hypot(dx,dy)||1, ox=-(dy/len)*offset, oy=(dx/len)*offset;
        left.push([p[0]+ox/(M*cos),p[1]+oy/M]);
        right.push([p[0]-ox/(M*cos),p[1]-oy/M]);
      }
      return [left,right];
    }
    function addRoute(line,key) {
      if(!Array.isArray(line)||line.length<2) return;
      const clean=line.filter(p=>Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1]));
      if(clean.length<2) return;
      const signature=key+":"+clean.map(p=>p[0].toFixed(6)+","+p[1].toFixed(6)).join("|");
      if(seen.has(signature)) return;
      seen.add(signature);
      const points=clean.map(toEN);
      let cumulative=[0];
      for(let i=1;i<points.length;i++) cumulative.push(cumulative[i-1]+distance(points[i-1],points[i]));
      const length=cumulative[cumulative.length-1];
      if(length<9) return;
      const midpoint=points[Math.floor(points.length/2)];
      if(Math.hypot(midpoint[0]-startEN[0],midpoint[1]-startEN[1])>260) return;
      routes.push({points,cumulative,length});
    }
    for(const feature of features) {
      const props=feature.properties||{};
      const cls=String(props.class||props.subclass||"").toLowerCase();
      const lines=feature.geometry?.type==="LineString"?[feature.geometry.coordinates]:
        feature.geometry?.type==="MultiLineString"?feature.geometry.coordinates:[];
      if(!lines.length) continue;
      // Footways/crossings are already pedestrian geometry in OSM.
      if(cls==="footway"||cls==="path"||cls==="pedestrian"||String(props.subclass||"").includes("crossing")) {
        for(const line of lines) addRoute(line,"foot:"+cls+":"+String(props.subclass||""));
        continue;
      }
      const width=roadWidths[cls];
      if(!width) continue;
      const sidewalkWidth=["motorway","trunk","primary","secondary"].includes(cls)?2.0:
        ["tertiary","minor","street","residential","unclassified"].includes(cls)?1.55:1.25;
      if(["motorway","trunk"].includes(cls)) continue;
      for(const line of lines) {
        if(!Array.isArray(line)||line.length<2) continue;
        const [left,right]=offsetPath(line,width/2+0.22+sidewalkWidth/2);
        addRoute(left,"sidewalk:L:"+cls);
        addRoute(right,"sidewalk:R:"+cls);
      }
    }
    pedestrianRoutes=routes;
    return routes.length;
  }

  function initialisePedestrians() {
    pedestrians=[];
    const routeCount=buildPedestrianRoutes();
    if(!routeCount) {
      console.warn("No se han encontrado itinerarios peatonales OSM en las teselas cargadas.");
      return;
    }
    // Más vida en las aceras y presencia garantizada de varias personas mayores.
    const targetCount=Math.min(24,Math.max(14,routeCount));
    const elderlySlots=new Set([2,6,10,14,18,22]);
    for(let i=0;i<targetCount;i++) {
      const route=pedestrianRoutes[(i*7)%pedestrianRoutes.length];
      const margin=Math.min(4,route.length*.12);
      const progress=margin+Math.random()*Math.max(1,route.length-margin*2);
      pedestrians.push({
        route,progress,direction:Math.random()<.5?1:-1,
        speed:.65+Math.random()*.5,
        walkFrame:Math.floor(Math.random()*4),walkElapsed:Math.random()*.12,
        kind:elderlySlots.has(i)?"elderly":"adult",
        hitTimer:0, hit:false
      });
    }
  }

  function pedestrianPoint(person) {
    const route=person.route, d=Math.max(0,Math.min(route.length,person.progress));
    let lo=0,hi=route.cumulative.length-1;
    while(lo<hi){const mid=(lo+hi)>>1;if(route.cumulative[mid]<d)lo=mid+1;else hi=mid;}
    const i=Math.max(1,lo), a=route.points[i-1], b=route.points[i];
    const seg=route.cumulative[i]-route.cumulative[i-1]||1;
    const f=(d-route.cumulative[i-1])/seg;
    const east=a[0]+(b[0]-a[0])*f, north=a[1]+(b[1]-a[1])*f;
    const bearing=(Math.atan2((b[0]-a[0])*person.direction,(b[1]-a[1])*person.direction)*180/Math.PI+360)%360;
    return {coordinates:toLL(east,north),bearing};
  }
  function publishPedestrians() {
    if(!ready||!map.getSource(pedestrianSource)) return;
    const features=pedestrians.filter(person=>!person.hit||person.hitTimer<7).map(person=>{
      let p=pedestrianPoint(person);
      const opacity=person.hit?Math.max(0.82,1-person.hitTimer/8):0.95;
      const sprite=person.hit?"gta-pedestrian-elder-lying":pedestrianSpriteNames[person.walkFrame+(person.kind==="elderly"?4:0)];
      if(person.hit&&person.hitOriginEN&&person.hitVector) {
        const u=Math.max(0,Math.min(1,person.hitTimer/0.68));
        const eased=1-Math.pow(1-u,3);
        const east=person.hitOriginEN[0]+person.hitVector[0]*eased;
        const north=person.hitOriginEN[1]+person.hitVector[1]*eased;
        p={coordinates:toLL(east,north),bearing:person.hitBearing};
      }
      return {type:"Feature",properties:{bearing:p.bearing,opacity,sprite},geometry:{type:"Point",coordinates:p.coordinates}};
    });
    map.getSource(pedestrianSource).setData({type:"FeatureCollection",features});
  }

  function updatePedestrians(dt) {
    const player=getPlayerState?.()||{};
    const playerValid=Number.isFinite(player.lng)&&Number.isFinite(player.lat)&&Number.isFinite(player.heading);
    const playerEN=playerValid?toEN([player.lng,player.lat]):null;
    const playerSpeed=Math.abs(Number(player.speed)||0);
    for(const person of pedestrians) {
      if(person.hit) {
        person.hitTimer+=dt;
        if(person.hitTimer>=8.0) {
          person.hit=false;person.hitTimer=0;
          const route=pedestrianRoutes[Math.floor(Math.random()*pedestrianRoutes.length)];
          if(route){person.route=route;person.progress=3+Math.random()*Math.max(1,route.length-6);}
        }
        continue;
      }
      person.progress+=person.speed*dt*person.direction;
      person.walkElapsed+=dt;
      if(person.walkElapsed>=0.14){person.walkElapsed-=0.14;person.walkFrame=(person.walkFrame+1)%4;}
      const end=person.route.length-2.5;
      if(person.progress>end){person.progress=end;person.direction=-1;}
      if(person.progress<2.5){person.progress=2.5;person.direction=1;}
      if(person.kind==="elderly"&&playerEN&&playerSpeed>3.0) {
        const p=pedestrianPoint(person), pe=toEN(p.coordinates);
        const dx=pe[0]-playerEN[0],dy=pe[1]-playerEN[1];
        const separation=Math.hypot(dx,dy);
        const rad=player.heading*Math.PI/180;
        const forward=dx*Math.sin(rad)+dy*Math.cos(rad);
        const lateral=dx*Math.cos(rad)-dy*Math.sin(rad);
        if(separation<3.0&&forward>-2.4&&forward<3.6&&Math.abs(lateral)<1.65) {
          person.hit=true;person.hitTimer=0;
          const impactEN=toEN(p.coordinates);
          const impactRad=rad;
          const launchDistance=7.2;
          person.hitOriginEN=impactEN;
          person.hitVector=[Math.sin(impactRad)*launchDistance,Math.cos(impactRad)*launchDistance];
          person.hitBearing=player.heading;
          player.onPedestrianHit?.();
        }
      }
    }
    pedestrianElapsed+=dt;
    if(pedestrianElapsed>=0.08){pedestrianElapsed=0;publishPedestrians();}
  }

  function publish() {
    if(!ready||!map.getSource(SOURCE)) return;
    const features=cars.map(car=>{
      const p=pointAt(car.route,car.progress);
      const bearing=car.reverse?(p.bearing+180)%360:p.bearing;
      return {type:"Feature",properties:{sprite:car.sprite,bearing},
        geometry:{type:"Point",coordinates:p.coordinates}};
    });
    map.getSource(SOURCE).setData({type:"FeatureCollection",features});
  }

  function playerConflict(car,carPoint) {
    const player=getPlayerState?.()||{};
    if(!Number.isFinite(player.lng)||!Number.isFinite(player.lat)||!Number.isFinite(player.heading)) return false;
    const pe=toEN([player.lng,player.lat]);
    const dx=carPoint.east-pe[0],dy=carPoint.north-pe[1];
    const rad=player.heading*Math.PI/180;
    const forward=dx*Math.sin(rad)+dy*Math.cos(rad);
    const lateral=dx*Math.cos(rad)-dy*Math.sin(rad);
    const headingDiff=Math.abs(((carPoint.bearing-player.heading+540)%360)-180);
    const separation=Math.hypot(dx,dy);
    // Zona de seguridad alrededor del Honda: evitar que el tráfico
    // aparezca encima o atraviese al jugador al aproximarse desde cualquier lado.
    if(separation<8.5) return true;
    return forward>-10 && forward<27 && Math.abs(lateral)<4.4 && headingDiff<82;
  }

  function resetCar(car) {
    // Elegir continuidad por cualquiera de los dos extremos del siguiente
    // tramo. Los tiles OSM fragmentan las calles y el sentido de sus líneas
    // no siempre coincide con el sentido de circulación.
    const current=car.route;
    const end=car.reverse?current.points[0]:current.points[current.points.length-1];
    const previous=car.reverse?current.points[Math.min(1,current.points.length-1)]:current.points[Math.max(0,current.points.length-2)];
    const heading=Math.atan2(end[0]-previous[0],end[1]-previous[1]);
    let best=null,bestScore=Infinity;
    for(const route of allRoutes) {
      if(route===current||route.length<22)continue;
      const last=route.points.length-1;
      for(const reverse of [false,true]) {
        const start=reverse?route.points[last]:route.points[0];
        const nextPoint=reverse?route.points[Math.max(0,last-1)]:route.points[Math.min(1,last)];
        const gap=distance(end,start);
        if(gap>11)continue;
        const nextHeading=Math.atan2(nextPoint[0]-start[0],nextPoint[1]-start[1]);
        const turn=Math.abs(((nextHeading-heading+Math.PI*3)%(Math.PI*2))-Math.PI);
        if(turn>1.25)continue;
        const score=gap+turn*7+(reverse?0.12:0)+Math.random()*0.08;
        if(score<bestScore){bestScore=score;best={route,reverse};}
      }
    }
    if(best) {
      car.route=best.route;
      car.reverse=best.reverse;
      car.progress=best.reverse?Math.max(1.5,best.route.length-1.5):1.5;
    } else {
      // Invertir en el mismo extremo alcanzado, sin saltar al otro extremo.
      if(car.reverse) {
        car.progress=1.5;
        car.reverse=false;
      } else {
        car.progress=Math.max(1.5,current.length-1.5);
        car.reverse=true;
      }
    }
    car.speed=7.0+Math.random()*2.8;
    car.wait=0;
  }
  function updateCars(dt) {
    const positions=cars.map(car=>{const p=pointAt(car.route,car.progress);return car.reverse?{...p,bearing:(p.bearing+180)%360}:p;});
    for(let i=0;i<cars.length;i++) {
      const car=cars[i], p=positions[i];
      let blocked=playerConflict(car,p);
      if(!blocked) {
        for(let j=0;j<cars.length;j++) {
          if(i===j) continue;
          const q=positions[j];
          const dx=q.east-p.east,dy=q.north-p.north;
          const separation=Math.hypot(dx,dy);
          if(separation<7.2){blocked=true;break;}
          if(cars[j].route.laneIndex!==car.route.laneIndex) continue;
          const rad=p.bearing*Math.PI/180;
          const forward=dx*Math.sin(rad)+dy*Math.cos(rad);
          const lateral=dx*Math.cos(rad)-dy*Math.sin(rad);
          if(forward>0 && forward<11 && Math.abs(lateral)<3.1 && separation<12) {
            blocked=true; break;
          }
        }
      }
      const direction=car.reverse?-1:1;
      car.progress+=(blocked?0:car.speed*direction)*dt;
      if((!car.reverse && car.progress>=car.route.length-1) || (car.reverse && car.progress<=1.5)) resetCar(car);
    }
  }

  map.on("idle",()=>{
    if(!ready) {
      try { if(ensureLayers()){initialiseTraffic();publish();} }
      catch(error){console.error("No se pudo iniciar el tráfico ambiental",error);}
    }
  });

  return {
    update(dt) {
      if(!ready) {
        retryElapsed+=dt;
        if(retryElapsed>=2.5) {
          retryElapsed=0;
          try { if(ensureLayers()){initialiseTraffic();publish();} }
          catch(error){console.error("Error al iniciar tráfico",error);}
        }
        return;
      }
      if(!enabled)return;
      // Simulación a 60 Hz y publicación GeoJSON a 30 Hz para reducir
      // los saltos visibles sin publicar datos en cada fotograma.
      simulationElapsed+=Math.min(dt,0.1);
      const simulationStep=1/60;
      let simulationSteps=0;
      // No descartar tiempo acumulado cuando Android baja de 30 FPS.
      while(simulationElapsed>=simulationStep && simulationSteps<6) {
        updateCars(simulationStep);
        updatePedestrians(simulationStep);
        simulationElapsed-=simulationStep;
        simulationSteps++;
      }
      elapsed+=Math.min(dt,0.1);
      if(elapsed>=1/40){elapsed%=1/40;publish();}
    },
    setEnabled(value) {
      enabled=Boolean(value);
      if(map.getLayer(LAYER))map.setLayoutProperty(LAYER,"visibility",enabled?"visible":"none");
      if(map.getLayer(pedestrianLayer))map.setLayoutProperty(pedestrianLayer,"visibility",enabled?"visible":"none");
    },
    get count(){return cars.length;},
    get pedestrianCount(){return pedestrians.length;},
    get ready(){return ready;}
  };
}
