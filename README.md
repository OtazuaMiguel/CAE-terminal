# CAE Terminal · Confluence Alpha Engine (versión web estática)

Plataforma todo-en-uno que funciona **entera en tu navegador**: datos históricos → motor CAE
(6 pilares, sin repintado) → backtest con costes → validación estadística y Monte Carlo →
gráficos interactivos con TradingView Lightweight Charts™.

Sin Python, sin servidores y sin instalar nada. Se aloja gratis en GitHub Pages.

## Activarlo en GitHub Pages (3 pasos)

1. **Sube el contenido de esta carpeta a la raíz** de tu repositorio `CAE-terminal`, rama `main`
   (`index.html` tiene que quedar en la raíz, junto a `css/`, `js/` y `.nojekyll`).
   En la web de GitHub: *Add file → Upload files* → arrastra todo → *Commit changes*.
2. En el repositorio: **Settings → Pages → Build and deployment → Source: «Deploy from a branch»**,
   elige **Branch: `main`** y carpeta **`/ (root)`** → **Save**.
3. Espera 1-2 minutos y abre **`https://TU-USUARIO.github.io/CAE-terminal/`**
   (la dirección exacta aparece arriba en Settings → Pages).

> GitHub Pages es gratis en repositorios **públicos**. En uno privado necesitas un plan de pago.
> El código es público, pero **tus claves, ajustes, CSV y caché se guardan solo en tu navegador**,
> nunca en el repositorio.

Al abrirla por primera vez carga el **activo Demo** (datos simulados embebidos), así que funciona
al instante incluso sin Internet.

## Cómo se usa

1. Elige **activo** y **temporalidad** (1H · 4H · 1D) y pulsa **Ejecutar Análisis y Backtest**.
2. **Pestaña Gráfico:** velas con la KAMA coloreada y fondo por régimen, flechas de entrada con su
   puntuación, TP1/TP2 y salidas en R, líneas de stop y objetivos, sub-gráfico de la puntuación
   de confluencia y panel HUD con el estado de la última vela cerrada.
3. **Pestaña Backtest y Validación:** métricas, curva de capital frente a comprar y mantener,
   drawdown, veredicto del protocolo, Monte Carlo, in-sample/out-of-sample, desglose y lista de
   operaciones (clic en una fila → el gráfico salta a ella).
4. **⚙ Parámetros:** dirección, setups, umbral, gestión de riesgo, costes, validación y **fuentes de datos**.
   Los valores por defecto son los del indicador original. Cambiarlos para mejorar el backtest es sobreajuste.
5. **📂 Subir CSV:** analiza tu propio archivo (o arrástralo a la ventana).

## Fuentes de datos

| Activos | Fuente | ¿Funciona sin configurar nada? |
|---|---|---|
| BTC, ETH, SOL, BNB, XRP y `binance:PAR` | **API pública de Binance** (`data-api.binance.vision` → `api.binance.com` → `api1.binance.com`) | **Sí.** Binance permite peticiones desde webs (CORS). Todo el histórico. |
| Forex, oro, petróleo, índices, acciones y cualquier ticker de Yahoo | **Yahoo Finance** (API chart v8) a través de un proxy CORS | **A veces.** Yahoo no admite peticiones desde webs, así que hace falta un proxy. Los públicos gratuitos (corsproxy.io, allorigins, codetabs) fallan a menudo o limitan. |
| Lo mismo, de forma fiable | **Tu proxy personal** en Cloudflare (gratis, 5 minutos) | Sí, una vez creado. **Es la opción recomendada.** |
| Forex, cripto y acciones de EE. UU. | **Twelve Data** con clave gratuita (800 peticiones/día) | Sí, con clave. Los índices requieren plan de pago. |
| Índices, forex y acciones en **diario** | **Stooq** (CSV) a través de proxy | Último respaldo, solo 1D. |
| Cualquiera | **Tu CSV** | Siempre. |
| Demo | Datos simulados embebidos | Siempre, sin Internet. |

**Orden de intento** en mercados tradicionales: proxy personal → Twelve Data (si hay clave) →
proxies públicos → Stooq (solo 1D) → caché guardada. En cripto: Binance → Yahoo como respaldo.
Si todo falla pero el activo ya se descargó antes, se usan las velas guardadas y se avisa.

### Proxy personal gratuito (recomendado)

1. Crea una cuenta gratuita en https://dash.cloudflare.com → **Workers & Pages → Create → Worker**.
2. Ponle un nombre (por ejemplo `cae-proxy`) → **Deploy** → **Edit code** → borra el contenido,
   pega el archivo [`tools/cloudflare-worker.js`](tools/cloudflare-worker.js) → **Deploy**.
3. Copia la dirección (`https://cae-proxy.TU-USUARIO.workers.dev`) en
   **⚙ Parámetros → Fuentes de datos → Proxy CORS personal**.
4. Recomendado: en el Worker, cambia `https://TU-USUARIO.github.io` por tu dirección real.
   Así solo tu web puede usarlo. El Worker solo reenvía a Yahoo, Stooq, Twelve Data y Binance.

### Caché

Las velas se guardan en **IndexedDB** del navegador. Binance se actualiza de forma incremental
(solo lo nuevo). En Yahoo, la caché **acumula** historia: aunque Yahoo solo sirva unos 2 años de
velas horarias, si vuelves cada pocas semanas el histórico guardado crece. Se borra en
⚙ Parámetros → Borrar caché.

### Formato CSV

Se reconoce la cabecera en inglés o español (`Date/Fecha`, `Open/Apertura`, `High/Máximo`,
`Low/Mínimo`, `Close/Cierre`, `Volume/Volumen`), con separador `,` `;` o tabulador, coma decimal,
fechas ISO, `DD/MM/AAAA`, `AAAA.MM.DD` de MetaTrader (también sin cabecera, con fecha y hora en
columnas separadas) y tiempos Unix en segundos o milisegundos.

- Las horas se interpretan en **UTC** salvo que el archivo indique zona (`Z`, `+02:00`).
- Si las velas son más pequeñas que la temporalidad elegida, se agrupan (por ejemplo 1H → 4H) y
  se descarta el último bloque si está incompleto. No se puede bajar de temporalidad.
- Sin volumen, el pilar de Volumen se excluye y la puntuación se renormaliza (como en el indicador).
- El archivo **no sale de tu ordenador**.

## Verificación de paridad con la versión Python

El motor JavaScript (`js/indicators.js`, `js/engine.js`, `js/metrics.js`) es un port línea a línea
de la referencia Python (`dev/referencia-python/`). Para garantizar los **mismos resultados**:

- Las sumas móviles (SMA, desviación típica, Efficiency Ratio, medias de métricas) usan una
  **suma exactamente redondeada** (algoritmo de Shewchuk, el mismo `math.fsum` de Python), y la
  semilla de `ta.rma`/`ta.ema` usa la **suma por parejas de numpy**. Así el resultado no depende
  del orden de las operaciones y coincide bit a bit.
- `tests/fixtures/parity.json` contiene 6 casos calculados con Python (demo 1H, 4H y 1D; HTF
  obligatoria y desactivada; sin volumen; parámetros alterados; solo cortos con precios ~1.0;
  precios redondeados para forzar empates). Las pruebas recalculan todo en JavaScript y exigen:
  - **80 series por caso idénticas bit a bit** (régimen, ADX, KAMA, HTF, pivotes, BOS, barridos,
    FVG, momentum, squeeze, volumen relativo, los 6 pilares, puntuaciones, señales, distancia del
    stop, niveles, capital y drawdown), comparadas por SHA-256 de sus valores float64;
  - **operaciones, eventos y métricas idénticos campo a campo**, incluido el Monte Carlo con los
    mismos índices de remuestreo. Solo el CAGR, el Calmar y el p-valor (que usan `pow`/`exp` de la
    librería matemática) admiten una diferencia relativa ≤ 1e-12.
- **No repintado:** se recalcula con el historial truncado en 9 puntos (incluidos cortes a mitad de
  una vela de 4H) y todo lo anterior al corte tiene que ser idéntico.

**Para comprobarlo tú mismo** abre `https://TU-USUARIO.github.io/CAE-terminal/tests/`: se ejecuta
todo en tu navegador y termina con «✓ Todo idéntico». Con Node 18+: `npm test`.

El Monte Carlo de la aplicación usa su propio generador aleatorio con semilla (xoshiro128**):
es estadísticamente equivalente al de numpy, pero no produce las mismas simulaciones. Las
fórmulas sí son idénticas (lo prueban los índices inyectados).

## Modelo de ejecución (idéntico a la versión Pine de backtest)

- Entrada al **cierre de la vela de señal** + deslizamiento. Solo se usan velas cerradas.
- **Stop:** al nivel, o a la apertura si hay hueco en contra, + deslizamiento. Si en la misma vela
  se tocan stop y objetivo, **salta primero el stop**.
- **TP1/TP2/TP3:** límite al nivel exacto. 33 % en cada uno, stop a breakeven tras TP1 y a TP1 tras TP2.
- **Stop temporal** (34 velas sin TP1) e **invalidación:** al cierre.
- **Comisión** porcentual en cada ejecución, con perfiles por tipo de activo (editables).
- **Tamaño:** capital × riesgo % / distancia del stop, con tope de apalancamiento (3x por defecto).

## Limitaciones honestas

- **Los proxies CORS públicos no son fiables.** Pueden caerse, limitar o exigir pago. Para forex,
  índices y acciones usa tu proxy de Cloudflare, Twelve Data o un CSV.
- **Yahoo solo da unos 2 años de velas horarias.** En 1H y 4H fuera de cripto la muestra es corta;
  para validar en serio usa 1D, cripto o un CSV largo.
- **Futuros continuos** (oro, petróleo): saltos en los cambios de contrato. Las velas de 4H de
  mercados con horario se construyen agrupando 1H en bloques UTC y pueden ser incompletas.
- **Twelve Data**: en el plan gratuito los índices requieren plan de pago y hay un límite de
  8 peticiones por minuto (la app espera entre páginas).
- **El p-valor usa la aproximación normal del estadístico t** (razonable con 30+ operaciones).
- **El Monte Carlo baraja operaciones independientes.** No captura regímenes persistentes.
- **Un buen backtest no garantiza resultados futuros.** El siguiente paso es un forward test en demo.

## Estructura

```
CAE-terminal/
├── index.html               la aplicación (rutas relativas: funciona en /CAE-terminal/)
├── .nojekyll                GitHub Pages sirve los archivos tal cual
├── css/style.css
├── js/
│   ├── app.js               interfaz, gráficos, CSV, ajustes
│   ├── config.js            activos, temporalidades, costes, proxies
│   ├── data.js              Binance · Yahoo vía proxy · Twelve Data · Stooq · caché IndexedDB
│   ├── candles.js           velas: demo, remuestreo, lectura de CSV
│   ├── indicators.js        primitivas con semántica Pine y aritmética idéntica a Python
│   ├── engine.js            motor CAE: régimen, HTF, 6 pilares, señales, simulación, HUD
│   ├── metrics.js           métricas, p-valor, in/out-of-sample, Monte Carlo, veredicto
│   ├── analysis.js          orquestación (equivale al antiguo service.py)
│   ├── demo-data.js         3 años de velas 1H simuladas, comprimidas (≈560 KB, se cargan solo si eliges Demo)
│   └── vendor/              copia local de Lightweight Charts v4.2.3 (respaldo del CDN) + licencia
├── tests/
│   ├── index.html           pruebas de paridad y no repintado EN EL NAVEGADOR
│   ├── parity-lib.mjs · parity.test.mjs · data.test.mjs   (Node: npm test)
│   └── fixtures/parity.json resultados de referencia generados con Python
├── tools/cloudflare-worker.js   proxy CORS personal gratuito
└── dev/                     solo desarrollo: referencia Python y generadores (la web no los usa)
```

Gráficos: TradingView Lightweight Charts™ · Copyright (c) TradingView, Inc. · Licencia Apache 2.0
(ver `js/vendor/LIGHTWEIGHT-CHARTS-LICENSE.txt`). Uso personal. No es asesoramiento financiero.
