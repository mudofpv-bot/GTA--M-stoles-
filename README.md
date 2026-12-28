# GTA Móstoles — Prototipo V0.1

Prototipo web 3D de conducción libre ambientado en Móstoles.

## Incluye
- Mapa vectorial basado en OpenFreeMap / OpenStreetMap.
- Edificios 3D extruidos cuando están disponibles en los datos cartográficos.
- Honda Prelude 3D de autoescuela, con conducción mediante WASD, flechas y controles táctiles.
- Controles táctiles para Android.
- Tráfico ambiental animado con rutas de tres carriles por accesos y glorieta, separación y frenado para evitar al jugador.
- Peatones animados sobre las aceras de los accesos.
- Marcas continuas de borde y líneas discontinuas de carril en las calles.
- Exclusión ampliada de edificios y colisiones en el entorno de la glorieta.
- Cámara en primera y tercera persona.
- Límite aproximado de movimiento alrededor del municipio.

## Ejecutar
La forma más sencilla es servir la carpeta con un servidor HTTP local:

```bash
python -m http.server 8000
```

Abrir `http://localhost:8000` en el navegador.

También puede publicarse como sitio estático en GitHub Pages, Netlify o Cloudflare Pages.

## Requisitos
Conexión a Internet para cargar MapLibre GL JS y los mapas vectoriales de OpenFreeMap. No se necesita API key para el estilo público usado en este prototipo.

## Estado y limitaciones
Esta es una primera prueba técnica, no una recreación completa de GTA Alcorcón. La geometría depende de la cobertura de OpenStreetMap y del proveedor de teselas. El tráfico ambiental es una simulación visual ligera sobre tramos cartográficos y no representa circulación real en tiempo real. No incluye peatones, misiones ni interiores todavía.

Los datos de OpenStreetMap están sujetos a ODbL y requieren atribución. El mapa muestra atribución del proveedor en pantalla.

## Versión 0.93 — lote de mejoras
- Tráfico más visible y distribuido por carriles y salidas.
- Seguimiento y frenado para evitar solapamientos entre vehículos y con el Honda.
- Peatones ambientales en las aceras.
- Líneas de borde y marcas viales reforzadas.
- Zona de despeje ampliada alrededor de la glorieta para evitar edificios y colisiones fantasma.

## Próximas fases
1. Mejorar la física, colisiones y límites de calzada.
2. Incorporar peatones, semáforos y señales.
3. Ampliar el tráfico con rutas conectadas y comportamiento en cruces.
4. Modelar más puntos emblemáticos y barrios de Móstoles.
5. Optimizar carga por zonas y rendimiento móvil.
