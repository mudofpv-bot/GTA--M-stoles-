# GTA Móstoles — Prototipo V0.1

Prototipo web 3D de conducción libre ambientado en Móstoles.

## Incluye
- Mapa vectorial basado en OpenFreeMap / OpenStreetMap.
- Edificios 3D extruidos cuando están disponibles en los datos cartográficos.
- Vehículo de prueba con movimiento mediante WASD y flechas.
- Controles táctiles para Android.
- Tráfico ambiental animado sobre tramos reales de la red vial, activable desde el botón de coche.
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
Esta es una primera prueba técnica, no una recreación completa de GTA Alcorcón. La geometría depende de la cobertura de OpenStreetMap y del proveedor de teselas. El vehículo es un marcador de prueba, no un modelo 3D animado. No incluye peatones, misiones ni interiores todavía. El tráfico ambiental es una simulación visual ligera y no representa circulación real en tiempo real.

Los datos de OpenStreetMap están sujetos a ODbL y requieren atribución. El mapa muestra atribución del proveedor en pantalla.

## Próximas fases
1. Sustituir el marcador por un vehículo 3D.
2. Mejorar física, colisiones y cámara.
3. Añadir tráfico y peatones simulados.
4. Modelar puntos emblemáticos de Móstoles.
5. Optimizar carga por zonas y rendimiento móvil.
