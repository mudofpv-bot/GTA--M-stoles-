# GTA Móstoles 1.1 — migración a Worldhood

## Objetivo
Crear una nueva generación de GTA Móstoles a partir del motor abierto Worldhood, conservando el proyecto anterior como respaldo. No se modifica la rama `main`.

## Motor de referencia
- Proyecto: https://github.com/worldhood/worldhood
- Rama de referencia: `main`
- Commit de referencia revisado: `04d55256545ed3498ad893a203df2cdb1a0dac78`
- Licencia del código: MIT (mantener avisos de copyright y licencia).
- Motor: Three.js + Vite; ejecución de juego estática en navegador.
- Datos de ciudad: OpenStreetMap (ODbL), con atribución y cumplimiento de sus condiciones.
- Node.js requerido por el upstream: 22 o superior.

## Decisión de arquitectura
Worldhood será la base de juego, no una capa añadida al GTA antiguo. No se mezclarán dos bucles de render ni dos sistemas de cámara/física. Los cambios propios se mantendrán en módulos compartidos cuando sean genéricos y en `cities/mostoles/` cuando sean específicos de Móstoles.

## Zona inicial
Radio inicial: 1.500 m alrededor del punto aproximado de Avenida de Carlos V / Calle Versalles.
Calles prioritarias:
- Avenida de Carlos V.
- Calle Versalles.
- Calle Simón Hernández.
- Calle Veracruz.
- Conexiones y glorietas próximas.

El centro y el punto de inicio son aproximados y deben validarse contra OSM antes de publicar datos generados.

## Requisitos de calidad no negociables
1. Proporciones métricas: avenidas claramente más anchas que calles residenciales; calles más anchas que accesos y servicios.
2. Geometría real de calzadas, aceras, bordillos, medianas, cruces y glorietas; no reconstruir carreteras con líneas decorativas.
3. Vehículos a escala realista respecto a carriles y aceras.
4. Honda Prelude de autoescuela: carrocería limpia, espejos normales, sin alerones, aletas ni faldones junto a las ruedas.
5. Cámara trasera fluida, controles táctiles Android y rendimiento estable.
6. Edificios y mobiliario contrastados con fuentes abiertas y referencias con licencia compatible.
7. No dar por buena una compilación: probar arranque, conducción, giros, colisiones, streaming y móvil.

## Plan de migración
1. Importar/forkear Worldhood en un repositorio propio independiente, conservando MIT y avisos.
2. Ejecutar `npm ci`, `npm test` y `npm run build` sin modificaciones.
3. Crear la ciudad con `npm run city:new -- mostoles "Móstoles, Madrid, España" 1500` y `npm run city:build -- mostoles`; revisar el centro antes de aceptar el resultado.
4. Validar primero la geometría y la conducción en la zona piloto.
5. Ajustar fachadas, árboles, señalización, mobiliario y transporte con datos abiertos y referencias permitidas.
6. Adaptar el Honda y la cámara; después tráfico, peatones y misiones.
7. Desplegar una versión de pruebas Android. Mantener el GTA anterior accesible hasta superar las pruebas.

## Estado
Esta rama es el espacio de preparación y no reemplaza todavía el motor antiguo. El repositorio upstream es de terceros y la conexión actual solo tiene permiso de lectura sobre él; para trabajar directamente sobre el código completo se necesita crear un fork propio de Worldhood. No se copiará una selección incompleta de archivos fingiendo que es una migración terminada.
