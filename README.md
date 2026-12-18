# Mi Joule

App propia para controlar el Joule original (ChefSteps, 2016) por Bluetooth, sin cuenta, sin nube y sin la app de Breville/Sage.

## Usarla en el iPhone

1. Instalar **Bluefy** (gratis) desde la App Store. Safari no permite Bluetooth en páginas web.
2. Abrir la dirección de la app en Bluefy y guardarla en favoritos.
3. Enchufar el Joule, tocar **Conectar** y elegirlo de la lista.
4. Solo la primera vez: apretar el botón de arriba del Joule cuando la app lo pida.

## Cosas que conviene saber

- El Joule sigue calentando solo aunque se cierre la app o se aleje el celular.
- El tiempo es una alarma de la app: **no apaga el Joule**, y solo suena con la app abierta.
- El botón de arriba del Joule siempre lo apaga.
- Acepta una sola conexión Bluetooth a la vez.

## Probar en la compu

```
npm start      # http://localhost:8765  (?demo usa un Joule simulado)
npm test
```

En Chrome o Edge con Bluetooth también controla el Joule real.

## Archivos

- `js/protocolo.js`: mensajes del Joule
- `js/joule.js`: conexión Bluetooth y órdenes
- `js/reloj.js`: tiempo de cocción
- `js/app.js`, `index.html`, `app.css`: pantalla
- `js/simulador.js`: Joule de mentira para pruebas
- `sw.js`: permite abrir la app sin internet

## Créditos

Protocolo documentado por [joule-ble](https://github.com/arcsur/joule-ble) (Apache 2.0) y [OpenSousVide](https://github.com/dbrant/opensousvide) (MIT). También se consultaron [joule-remote](https://github.com/jedwood/joule-remote) y [jouletamer](https://github.com/rennat/jouletamer). Proyecto personal, sin relación con ChefSteps ni Breville.
