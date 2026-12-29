// Tráfico ambiental de GTA Móstoles: rutas completas por los accesos y la glorieta.
// La geometría se construye en metros sobre la misma glorieta y los mismos cuatro
// brazos que app.js. No se utilizan los ejes transportation del mapa base.
export function createTrafficSystem(map, getPlayerState = () => null) {
  const SOURCE = "gta-ambient-traffic-source";
  const LAYER = "gta-ambient-traffic";
  const CENTER = [-3.850021, 40.316936];
  const M = 111320;
  const LAT = CENTER[1] * Math.PI / 180;
  const COS = Math.cos(LAT);
  const toLL = (e, n) => [CENTER[0] + e / (M * COS), CENTER[1] + n / M];
  const toEN = ([lng, lat]) => [(lng - CENTER[0]) * M * COS, (lat - CENTER[1]) * M];
  const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
  const laneWidth = 1.65;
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
    ctx.fillStyle = "rgba(0,0,0,.32)";
    ctx.beginPath(); ctx.ellipse(16,55,11,25,0,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = "#15191d";
    for (const x of [4,25]) {
      ctx.beginPath(); ctx.roundRect(x,17,4,13,2); ctx.fill();
      ctx.beginPath(); ctx.roundRect(x,43,4,13,2); ctx.fill();
    }
    ctx.fillStyle = bodyColor; ctx.strokeStyle = "rgba(255,255,255,.55)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(5,5,22,52,7); ctx.fill(); ctx.stroke();
    ctx.fillStyle = glassColor;
    ctx.beginPath(); ctx.roundRect(8,13,16,14,4); ctx.fill();
    ctx.fillStyle = "#182b38";
    ctx.beginPath(); ctx.roundRect(8,31,16,13,3); ctx.fill();
    ctx.fillStyle = "#f4f1d8"; ctx.fillRect(7,7,5,2); ctx.fillRect(20,7,5,2);
    ctx.fillStyle = "#ed3942"; ctx.fillRect(7,53,5,2); ctx.fillRect(20,53,5,2);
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
    // Señora mayor: pelo blanco recogido, abrigo malva, falda y bolso.
    const canvas = document.createElement("canvas");
    canvas.width = 64; canvas.height = 96;
    const ctx = canvas.getContext("2d");
    ctx.scale(2,2);
    const swing = [0,1,0,-1][frame % 4];

    ctx.fillStyle = "rgba(0,0,0,.24)";
    ctx.beginPath(); ctx.ellipse(16,44,10,3,0,0,Math.PI*2); ctx.fill();

    // Zapatos y piernas, con pasos cortos y prudentes.
    ctx.fillStyle = "#34313a";
    ctx.beginPath(); ctx.roundRect(8-swing*2,39,8,4,2); ctx.fill();
    ctx.beginPath(); ctx.roundRect(17+swing*2,39,8,4,2); ctx.fill();
    ctx.strokeStyle = "#56505b"; ctx.lineWidth = 4.5; ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(14,28); ctx.lineTo(14-swing*1.7,37);
    ctx.moveTo(18,28); ctx.lineTo(18+swing*1.7,37);
    ctx.stroke();

    // Falda larga azul violeta y abrigo.
    ctx.fillStyle = "#555078";
    ctx.beginPath(); ctx.moveTo(11,25); ctx.lineTo(21,25); ctx.lineTo(25,39); ctx.lineTo(7,39); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#76536f";
    ctx.beginPath(); ctx.roundRect(9,14,14,15,4); ctx.fill();
    ctx.fillStyle = "#e7d8c8"; ctx.fillRect(14,14,4,3);
    ctx.fillStyle = "#d9aa87";
    ctx.beginPath(); ctx.roundRect(14,11,4,5,1.5); ctx.fill();

    // Brazos y bolso pequeño de mano.
    ctx.strokeStyle = "#d5a987"; ctx.lineWidth = 3; ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(10,18); ctx.lineTo(7+swing,27);
    ctx.moveTo(22,18); ctx.lineTo(25-swing,27);
    ctx.stroke();
    ctx.strokeStyle = "#704c3e"; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(25-swing,25); ctx.lineTo(27-swing,34); ctx.stroke();
    ctx.fillStyle = "#8b604b";
    ctx.beginPath(); ctx.roundRect(24-swing,32,6,7,2); ctx.fill();

    // Rostro con cabello plateado recogido en un moño.
    ctx.fillStyle = "#d2d0cb";
    ctx.beginPath(); ctx.arc(16,7.5,6.8,0,Math.PI*2); ctx.fill();
    ctx.beginPath(); ctx.arc(22,5,3.2,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = "#e8bd98";
    ctx.beginPath(); ctx.arc(16,8.5,4.6,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = "#d2d0cb";
    ctx.beginPath(); ctx.arc(16,5.2,4.8,Math.PI,Math.PI*2); ctx.fill();
    ctx.fillRect(11.4,5,2,4);
    ctx.fillStyle = "#8b7770";
    ctx.fillRect(12,9,1,1); ctx.fillRect(19,9,1,1);

    return {width:64,height:96,data:ctx.getImageData(0,0,64,96).data};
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
        "icon-size":["interpolate",["linear"],["zoom"],14.5,0.42,17,0.58,20,0.72,21,0.78],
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
    if (!map.getLayer(pedestrianLayer)) map.addLayer({
      id:pedestrianLayer,type:"symbol",source:pedestrianSource,minzoom:16,
      layout:{
        "icon-image":["get","sprite"],
        "icon-size":["interpolate",["linear"],["zoom"],16,0.42,18,0.55,20,0.68,21,0.72],
        "icon-rotate":0,
        "icon-rotation-alignment":"viewport","icon-pitch-alignment":"viewport",
        "icon-allow-overlap":true,"icon-ignore-placement":true
      },
      paint:{"icon-opacity":0.95}
    });
    map.setLayoutProperty(LAYER,"visibility",enabled?"visible":"none");
    map.setLayoutProperty(pedestrianLayer,"visibility",enabled?"visible":"none");
    return true;
  }

  // El tráfico usa exclusivamente las líneas reales del layer transportation
  // de OpenFreeMap/OpenMapTiles. Cada coche se coloca dentro de su carril,
  // desplazado desde el eje OSM hacia la derecha según su sentido de marcha.
  let allRoutes = [];

  function buildRoadRoutes() {
    const features = map.querySourceFeatures("openmaptiles", {sourceLayer:"transportation"}) || [];
    const routes = [];
    const seen = new Set();
    const allowed = new Set(["motorway","trunk","primary","secondary","tertiary","minor","street","residential","unclassified","living_street","service"]);
    for (const feature of features) {
      const props = feature.properties || {};
      const cls = String(props.class || props.subclass || "").toLowerCase();
      if (!allowed.has(cls) || !feature.geometry) continue;
      if (props.brunnel === "bridge" || props.brunnel === "tunnel") continue;
      const lines = feature.geometry.type === "LineString" ? [feature.geometry.coordinates] :
        feature.geometry.type === "MultiLineString" ? feature.geometry.coordinates : [];
      const onewayValue = String(props.oneway ?? props.one_way ?? "").toLowerCase();
      const oneWay = ["yes","true","1","-1"].includes(onewayValue);
      const reverseOnly = onewayValue === "-1";
      for (const raw of lines) {
        if (!Array.isArray(raw) || raw.length < 2) continue;
        let coords = raw.filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
        if (coords.length < 2) continue;
        let points = coords.map(toEN);
        const length = points.slice(1).reduce((sum,p,i)=>sum+distance(points[i],p),0);
        if (length < 38) continue;
        const mid = points[Math.floor(points.length/2)];
        if (Math.hypot(mid[0],mid[1]) > 650) continue;

        // OSM tiles can repeat the same segment at tile boundaries.
        const key = cls + ":" + points.map(p=>p[0].toFixed(1)+","+p[1].toFixed(1)).join("|");
        if (seen.has(key)) continue;
        seen.add(key);

        const makeLane = (sourcePoints, side, laneIndex) => {
          const lane = sourcePoints.map((p,i) => {
            const prev = sourcePoints[Math.max(0,i-1)];
            const next = sourcePoints[Math.min(sourcePoints.length-1,i+1)];
            const dx=next[0]-prev[0], dy=next[1]-prev[1], len=Math.hypot(dx,dy)||1;
            // Right-hand traffic: right normal of the direction of travel.
            return [p[0]+(dy/len)*laneWidth*side,p[1]-(dx/len)*laneWidth*side];
          });
          let cumulative=[0];
          for(let i=1;i<lane.length;i++) cumulative.push(cumulative[i-1]+distance(lane[i-1],lane[i]));
          const laneLength=cumulative[cumulative.length-1];
          if(laneLength>=34) routes.push({points:lane,cumulative,length:laneLength,laneIndex,roadClass:cls});
        };

        if (reverseOnly) makeLane(points.slice().reverse(),1,1);
        else {
          makeLane(points,1,1);
          if (!oneWay) makeLane(points.slice().reverse(),1,-1);
        }
      }
    }
    return routes;
  }

  function pointAt(route,progress) {
    const d=Math.max(0,Math.min(route.length,progress));
    let lo=0,hi=route.cumulative.length-1;
    while(lo<hi){const mid=(lo+hi)>>1;if(route.cumulative[mid]<d)lo=mid+1;else hi=mid;}
    const i=Math.max(1,lo), a=route.points[i-1], b=route.points[i];
    const seg=route.cumulative[i]-route.cumulative[i-1]||1;
    const t=(d-route.cumulative[i-1])/seg;
    const east=a[0]+(b[0]-a[0])*t, north=a[1]+(b[1]-a[1])*t;
    const bearing=(Math.atan2(b[0]-a[0],b[1]-a[1])*180/Math.PI+360)%360;
    return {coordinates:toLL(east,north),east,north,bearing};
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
    if(!allRoutes.length) {
      console.warn("Tráfico: aún no hay ejes viales OSM cargados.");
      ready=false;
      return;
    }
    // Densidad distribuida por calles reales, evitando acumulaciones.
    const target=Math.min(28,Math.max(12,Math.round(allRoutes.length*0.16)));
    for(let i=0;i<target;i++) {
      let placed=false;
      for(let attempt=0;attempt<60&&!placed;attempt++) {
        const route=allRoutes[(i*7+attempt*13)%allRoutes.length];
        if(route.length<28) continue;
        const progress=8+Math.random()*Math.max(1,route.length-16);
        const point=pointAt(route,progress);
        const close=cars.some(other=>{
          const q=pointAt(other.route,other.progress);
          return distance([point.east,point.north],[q.east,q.north])<19;
        });
        if(!close) {
          cars.push(makeCar(route,progress,spriteNames[(i+attempt)%4],6.5+(i%7)*0.55));
          placed=true;
        }
      }
    }
    initialisePedestrians();
    ready=cars.length>0;
    console.info("Tráfico OSM iniciado:",cars.length,"vehículos en",allRoutes.length,"rutas de carril reales.");
  }

  // Los peatones se desplazan por los itinerarios peatonales reales:
  // aceras paralelas a los ejes OSM y pasos peatonales etiquetados.
  let pedestrianRoutes = [];
  function buildPedestrianRoutes() {
    const features = map.querySourceFeatures("openmaptiles", {sourceLayer:"transportation"}) || [];
    const routes = [];
    const seen = new Set();
    const roadWidths = {
      primary:9.5, secondary:8.5, tertiary:7.5, minor:6.5,
      street:6.5, residential:6.2, unclassified:6, living_street:5.2, service:4.2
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
      if(Math.hypot(midpoint[0],midpoint[1])>330) return;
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
      const sidewalkWidth=["primary","secondary"].includes(cls)?2.2:
        ["tertiary","minor","street","residential","unclassified"].includes(cls)?1.8:1.4;
      for(const line of lines) {
        if(!Array.isArray(line)||line.length<2) continue;
        const [left,right]=offsetPath(line,width/2+sidewalkWidth/2);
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
    const targetCount=Math.min(30,Math.max(24,routeCount*2));
    const elderlySlots=new Set([2,8,14,20,26]);
    for(let i=0;i<targetCount;i++) {
      const route=pedestrianRoutes[(i*7)%pedestrianRoutes.length];
      const margin=Math.min(4,route.length*.12);
      const progress=margin+Math.random()*Math.max(1,route.length-margin*2);
      pedestrians.push({
        route,progress,direction:Math.random()<.5?1:-1,
        speed:.65+Math.random()*.5,
        walkFrame:Math.floor(Math.random()*4),walkElapsed:Math.random()*.12,
        kind:elderlySlots.has(i)?"elderly":"adult"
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
    const features=pedestrians.map(person=>{
      const p=pedestrianPoint(person);
      return {type:"Feature",properties:{bearing:p.bearing,sprite:pedestrianSpriteNames[person.walkFrame+(person.kind==="elderly"?4:0)]},geometry:{type:"Point",coordinates:p.coordinates}};
    });
    map.getSource(pedestrianSource).setData({type:"FeatureCollection",features});
  }

  function updatePedestrians(dt) {
    for(const person of pedestrians) {
      person.progress+=person.speed*dt*person.direction;
      person.walkElapsed+=dt;
      if(person.walkElapsed>=0.14){person.walkElapsed-=0.14;person.walkFrame=(person.walkFrame+1)%4;}
      const end=person.route.length-2.5;
      if(person.progress>end){person.progress=end;person.direction=-1;}
      if(person.progress<2.5){person.progress=2.5;person.direction=1;}
    }
    pedestrianElapsed+=dt;
    if(pedestrianElapsed>=0.08){pedestrianElapsed=0;publishPedestrians();}
  }

  function publish() {
    if(!ready||!map.getSource(SOURCE)) return;
    const features=cars.map(car=>{
      const p=pointAt(car.route,car.progress);
      return {type:"Feature",properties:{sprite:car.sprite,bearing:p.bearing},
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
    if(separation<5.2) return true;
    return forward>0 && forward<16 && Math.abs(lateral)<3.35 && headingDiff<58;
  }

  function resetCar(car) {
    const route=allRoutes[Math.floor(Math.random()*allRoutes.length)];
    car.route=route;
    car.progress=2+Math.random()*Math.max(1,Math.min(18,route.length-3));
    car.speed=6.8+Math.random()*2.8;
    car.wait=0;
  }

  function updateCars(dt) {
    const positions=cars.map(car=>pointAt(car.route,car.progress));
    for(let i=0;i<cars.length;i++) {
      const car=cars[i], p=positions[i];
      let blocked=playerConflict(car,p);
      if(!blocked) {
        for(let j=0;j<cars.length;j++) {
          if(i===j) continue;
          const q=positions[j];
          const dx=q.east-p.east,dy=q.north-p.north;
          const separation=Math.hypot(dx,dy);
          const rad=p.bearing*Math.PI/180;
          const forward=dx*Math.sin(rad)+dy*Math.cos(rad);
          const lateral=dx*Math.cos(rad)-dy*Math.sin(rad);
          if(forward>0 && forward<11 && Math.abs(lateral)<3.1 && separation<12) {
            blocked=true; break;
          }
        }
      }
      car.progress+=(blocked?0:car.speed)*dt;
      if(car.progress>=car.route.length-1) resetCar(car);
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
      simulationElapsed+=Math.min(dt,0.05);
      const simulationStep=1/60;
      let simulationSteps=0;
      while(simulationElapsed>=simulationStep && simulationSteps<2) {
        updateCars(simulationStep);
        updatePedestrians(simulationStep);
        simulationElapsed-=simulationStep;
        simulationSteps++;
      }
      if(simulationSteps===2 && simulationElapsed>=simulationStep) simulationElapsed=0;
      elapsed+=Math.min(dt,0.05);
      if(elapsed>=1/30){elapsed=0;publish();}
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
