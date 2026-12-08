# CAE Terminal · Confluence Alpha Engine (versión web estática)

Plataforma todo-en-uno que funciona **entera en tu navegador**: **buscador universal** de activos →
datos históricos → motor CAE (6 pilares, sin repintado) + **comité de 4 estrategias** → panel
**«¿Qué hago ahora?»** con semáforo y plan de la operación → backtest con costes → validación estadística, Monte Carlo y
**Walk-Forward** → **escáner multi-activo** → **ejecución en Trading 212** (simulación local, Demo
y Real) → gráficos interactivos con TradingView Lightweight Charts™.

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

1. **Busca el activo** escribiendo su nombre o ticker (*S&P 500, IBEX, BBVA, Nvidia, Oro, EUR/USD,
   bitcoin, BME:SAN…*), elige uno de la lista con un clic (o ↑/↓ + Intro) y la **temporalidad**
   (1H · 4H · 1D). El análisis se lanza solo; también con **Ejecutar Análisis y Backtest**.
2. **Pestaña Gráfico:** a la derecha, el panel **«¿Qué hago ahora?»** (semáforo, plan con entrada,
   stop, TP1-TP3 y cantidad, votos del comité y alertas al cierre de vela). Además: velas con la KAMA coloreada y fondo por régimen, flechas de entrada con su
   puntuación, TP1/TP2 y salidas en R, líneas de stop y objetivos, sub-gráfico de la puntuación
   de confluencia y panel HUD con el estado de la última vela cerrada.
3. **Pestaña Backtest y Validación:** métricas, curva de capital frente a comprar y mantener,
   drawdown, veredicto del protocolo, Monte Carlo, in-sample/out-of-sample, desglose y lista de
   operaciones (clic en una fila → el gráfico salta a ella).
   Además: **excursión MAE/MFE**, **comparación de salidas** con las mismas señales y
   **Walk-Forward Analysis** bajo demanda (ver abajo).
4. **Pestaña Escáner:** aplica el motor a tu lista de seguimiento (1H · 4H · 1D), la ordena por
   puntuación de confluencia o por cercanía al umbral y marca qué activos acaban de dar señal o están
   «armados». Clic en una fila → su gráfico; botón «Operar» → ticket de orden.
5. **Pestaña Ejecución T212:** conexión con Trading 212, modos manual / semi-automático / piloto,
   límites de seguridad, **kill switch**, saldo, posiciones, órdenes y registro de errores.
6. **⚙ Parámetros:** dirección, setups, umbral, **modo de cuenta**, **gestión de la salida**,
   **filtros de microestructura**, **umbral adaptativo**, riesgo, costes, validación y fuentes de datos.
   Los valores por defecto son los del indicador original y dejan **desactivadas** todas las mejoras
   nuevas. Cambiarlos para mejorar el backtest es sobreajuste.
7. **📂 Subir CSV:** analiza tu propio archivo (o arrástralo a la ventana).

## Novedades de la versión 3.1: buscador universal, comité de estrategias y señales claras

### Buscador universal (como en TradingView)

El antiguo campo de «ticker personalizado» se sustituye por una caja de búsqueda con
autocompletado en tiempo real. Cada resultado muestra el **nombre**, el **mercado** (BME, NASDAQ,
NYSE, INDEX, FOREX, FUTUROS, CRYPTO…) y el **ticker exacto** (`^GSPC`, `^IBEX`, `BBVA.MC`, `NVDA`,
`GC=F`, `EURUSD=X`, `BTCUSDT`). Busca en tres sitios a la vez:

1. **Diccionario local** (instantáneo y sin red): unos 120 índices, materias primas, divisas, acciones
   españolas, de EE. UU. y europeas y criptomonedas, con nombres en español (*oro, petróleo, euro
   dólar, santander, inditex…*).
2. **Yahoo Finance Search**: cualquier acción, ETF, índice, futuro o divisa del mundo. Va por la
   nueva ruta **`/search`** de tu Worker; si tu Worker es el antiguo, usa su ruta `?url=` (también
   funciona) y, si no tienes Worker, los proxies públicos.
3. **Pares de Binance** (lista pública, guardada 24 h en tu navegador).

Acepta la notación de TradingView: `BME:BBVA`, `NASDAQ:NVDA`, `NYSE:BRK.B`, `BINANCE:BTCUSDT`,
`FX:EURUSD`, `OANDA:XAUUSD`, `XETR:SAP`… Si un mercado no tiene velas de 1H en Yahoo (fondos,
bonos, algunos mercados pequeños), la web **cambia sola a 1D** y lo explica en español.

### Comité de decisión: 4 estrategias + meta-decisor

Al cierre de cada vela confirmada votan cuatro estrategias independientes (COMPRAR / VENDER /
NEUTRAL, con confianza 0-100 %):

| Estrategia | Gatillo | Confianza | Stop |
|---|---|---|---|
| **CAE** | Señal original (6 pilares ≥ umbral) | Su puntuación | El del motor |
| **Trend** | Cierre que rompe el máximo/mínimo de las **55 velas anteriores** (Donchian) con KAMA inclinada a favor, precio al otro lado de la KAMA y ADX ≥ umbral de rango | ADX, pendiente KAMA y HTF alineada | Mínimo/máximo de 20 velas, limitado a 1-3 ATR |
| **MeanRev** | Z-score de Bollinger ≤ −2 (o ≥ +2) en las 3 últimas velas, que empieza a girar con vela a favor | Lo extremo del Z + **divergencia de momentum** (precio hace nuevo mínimo, el momentum no) | Mínimo de 5 velas + 0,25 ATR |
| **Squeeze** | Bollinger dentro de Keltner ≥ 6 velas que se libera con momentum a favor y **volumen relativo ≥ 1,2** | Volumen relativo, momentum y **barrido de liquidez** reciente | Mínimo/máximo de 10 velas |

El **meta-decisor** pondera los votos según el régimen:

| Régimen | CAE | Trend | MeanRev | Squeeze |
|---|---|---|---|---|
| TENDENCIA (alcista o bajista) | 1 | 1 | 0,25 | 0,75 |
| RANGO | 0,75 | 0,25 | 1 | 0,75 |
| TRANSICIÓN o VOLATILIDAD EXTREMA | **no se entra** | | | |

Entra solo si, en esa vela: alguna estrategia acaba de dar un gatillo **nuevo**, hay al menos
**2 estrategias a favor** (un voto vive 3 velas), la suma de sus pesos es ≥ 1,5, la confianza
ponderada es ≥ 55 %, **ninguna vota en contra con ≥ 60 %**, y se cumplen los mismos filtros que el
CAE (sesión, HTF contraria, dirección, modo Invest). Todo es configurable en **⚙ Parámetros →
Comité de decisión**, incluido volver a **Solo CAE** (el backtest original, idéntico).

El comité alimenta **exactamente el mismo simulador**: el backtest, el Walk-Forward, el escáner y el
ejecutor de Trading 212 operan sus señales. La pestaña Backtest añade la tabla **Comité vs cada
estrategia sola** (operaciones, acierto, Profit Factor, expectativa, rentabilidad, drawdown,
Sharpe) con sus curvas de capital. Es una comparación **in-sample**: confírmala en el Walk-Forward
y en varios activos (por ejemplo BTCUSDT, SPY y NVDA) antes de creerla.

### Panel «¿Qué hago ahora?»

En la pestaña Gráfico, para la **última vela cerrada**:

- **Semáforo**: 🟢 COMPRAR AHORA · 🔴 VENDER / CERRAR POSICIÓN · 🟡 EN OBSERVACIÓN / CASI LISTA
  (dice exactamente qué falta) · ⚪ ESPERAR — NO OPERAR. Si el modelo ya está dentro, 🔵 MANTENER.
- **Plan**: entrada, stop con su distancia en %, TP1/TP2/TP3 (o trailing), **cantidad en unidades y
  en dinero** calculada con tu capital y tu % de riesgo (⚙), y el botón **Ejecutar en Trading 212**,
  que abre el ticket de la pestaña Ejecución (modo Invest: solo largos, siempre con confirmación).
- **Comité**: «CAE: Compra 78% | Trend: Compra 82% | MeanRev: Neutral | Squeeze: Compra 71% →
  DECISIÓN FINAL: COMPRAR».
- **🔔 Avisarme al cierre de vela**: la web recalcula en silencio cuando cierra la vela siguiente y,
  si aparece una orden nueva, suena un aviso y llega una notificación del navegador (pide permiso
  la primera vez). Funciona mientras la pestaña esté abierta.

### ¿Tengo que actualizar mi Cloudflare Worker?

**Recomendado, pero no imprescindible.** El buscador funciona con el Worker antiguo a través de su
ruta `?url=` (Yahoo ya estaba en su lista de servidores permitidos). La versión nueva de
[`tools/cloudflare-worker.js`](tools/cloudflare-worker.js) añade la ruta **`/search`**: respuestas
más pequeñas, caché de 1 h en Cloudflare y sin depender de los proxies públicos. Para actualizarlo:
Cloudflare → tu Worker → **Edit code** → borra todo → pega el archivo nuevo → **Deploy**. Tus
variables y secretos (`ALLOWED_ORIGINS`, `ACCESS_TOKEN`, claves de Trading 212) **se conservan**.

## Novedades de la versión 3 (y cómo no engañarte con ellas)

Todas respetan la regla de **cero repintado**: se calculan solo con velas cerradas y están cubiertas
por las pruebas de paridad (Python ↔ JavaScript) y de historial truncado.

| Mejora | Qué hace | Parámetros (⚙) |
|---|---|---|
| **Modo de cuenta** | *CFD (largos y cortos)* = el comportamiento original. *Invest (solo largos)* = lo que permite Trading 212 por API: sin cortos, apalancamiento 1x, 0 % de comisión + 0,15 % de cambio de divisa. El backtest, el escáner y el ejecutor lo respetan. | Modo de cuenta |
| **Trailing ATR (Chandelier)** | A partir de +1,5R, el stop sigue al máximo desde la entrada − 3 × ATR (valores editables). Solo se mueve a favor y usa la vela anterior: sin mirar el futuro. *Híbrido* = TP1 parcial + trailing para el resto; *Trailing* = sin TP. | Gestión de la salida · activación (R) · distancia (× ATR) |
| **MAE / MFE** | Para cada operación, cuánto fue en contra y a favor antes de cerrarse (en R). Gráfico de dispersión, percentiles y notas: ¿el stop es holgado?, ¿cuántas perdedoras llegaron a +1R?, ¿el breakeven tras TP1 corta ganadoras? | — (pestaña Backtest) |
| **Comparación de salidas** | Mismas señales con 4 gestiones: clásico + BE, clásico sin BE, híbrido y trailing. Responde «¿TP1 1/3 + breakeven estrangula a las ganadoras?» con datos. **In-sample**: no elijas la mejor fila sin pasar por el Walk-Forward. | — |
| **Filtro de sesión** | Ignora las N primeras velas tras cada hueco de sesión (aperturas, lunes) y las horas UTC que indiques (horas muertas). | Saltar velas tras la apertura · Horas UTC sin operar |
| **Mecha y spread** | Si la vela de la señal tiene una mecha de rechazo en contra > X × ATR, o el **spread implícito** (estimador de Corwin-Schultz con máximos y mínimos de 2 velas, promediado) > Y × ATR, se suman puntos al umbral. El estimador está sesgado al alza por la volatilidad: orientativo 0,35 × ATR. | Mecha máx. · Spread máx. · Penalización |
| **Umbral adaptativo** | Sube el umbral cuando el ATR está en su percentil alto y lo baja/sube si la tendencia superior (HTF) acompaña o va en contra. El gráfico de puntuación dibuja el **umbral efectivo** vela a vela. | Umbral adaptativo · percentil · puntos · ajuste HTF |
| **Walk-Forward** | Ver la sección siguiente. | Pestaña Backtest |

### Walk-Forward Analysis

Divide el histórico en ventanas: en cada **entrenamiento** prueba ~30 combinaciones pequeñas
(umbral ± 5 y ± 10, las 3 salidas, umbral adaptativo sí/no), elige la de mejor **SQN** con un mínimo
de operaciones y la aplica a la ventana de **prueba** siguiente, que no ha visto. Solo cuenta lo que
pasa en las ventanas de prueba, concatenadas.

- Sin fuga: para elegir solo se usan operaciones que **entran y salen** dentro del entrenamiento
  (hay una prueba automática que altera el futuro y comprueba que la elección no cambia).
- Se compara siempre con **tus parámetros fijos** en las mismas ventanas. Si re-optimizar no mejora
  fuera de muestra, la optimización no aporta nada.
- Informe: expectativa y PF fuera de muestra, **eficiencia Walk-Forward** (R por vela OOS ÷ IS),
  % de ventanas positivas, curva OOS frente a la de los parámetros fijos y un **mapa de
  estabilidad** (meseta = robusto; pico aislado = probable ruido).
- La rejilla es deliberadamente pequeña: cuantas más combinaciones, más fácil es elegir ruido.

## Trading 212: ejecución desde CAE

### Qué permite (y qué no) la API de Trading 212

- Solo cuentas **Invest** y **Stocks ISA**: acciones y ETF, **solo largos, sin apalancamiento**.
  Los **CFD no se pueden operar por API**. Por eso el ejecutor fuerza el modo de cuenta *Invest*.
- **Demo** (`https://demo.trading212.com/api/v0`) acepta órdenes a mercado, límite y **stop**.
  **Real** (`https://live.trading212.com/api/v0`) **solo acepta órdenes a mercado**. En Real, CAE
  vigila el stop él mismo (**stop virtual**): consulta el precio cada ~30 s y vende a mercado si se
  cruza. Solo funciona **con la pestaña abierta y el ordenador encendido**. Pon además un stop manual
  en la app de Trading 212.
- La API **no es idempotente**: repetir una petición puede duplicar la orden. CAE nunca reintenta
  una orden, registra cada señal enviada y consume el ticket antes de enviarlo.
- Límites de peticiones por endpoint (por ejemplo, órdenes pendientes 1 cada 5 s). CAE los respeta.
- La API **no admite llamadas desde una web** (CORS). Por eso todo pasa por tu Cloudflare Worker.

### Cómo trabaja el ejecutor («espejo del modelo»)

En cada vela cerrada vuelve a ejecutar **el mismo motor y la misma simulación que el backtest**
para cada posición abierta por CAE, con los parámetros con los que se abrió. Si el modelo dice que
TP1 o TP2 se han cobrado, vende la parte correspondiente; si el stop ha subido (breakeven o
trailing), mueve el stop; si el modelo cerró la operación (TP3, trailing, invalidación, stop
temporal), cierra. Diferencia honesta con el backtest: lo que el backtest llena **dentro** de la
vela al precio exacto, aquí se ejecuta a mercado **al cierre**, con deslizamiento.

- **Manual:** solo el ticket de orden (desde el escáner o el gráfico). Si no hay señal del modelo
  en la última vela, la entrada es *manual*: CAE coloca el stop pero no la gestiona como el backtest.
- **Semi-automático:** CAE vigila la lista y te pide **confirmar cada señal con un clic**
  (caduca a las 2 velas). Notificación del navegador si la permites.
- **Piloto automático:** envía las señales solo. En Real exige además **«Armar LIVE»** escribiendo
  `OPERAR EN REAL` (se desarma al recargar la página).
- **Límites:** riesgo por operación, tamaño máximo por posición, entradas por día, posiciones
  abiertas y tipo de cambio manual. El tamaño se calcula con el riesgo, el tope de tamaño, el
  efectivo libre (98 %) y la cantidad mínima del instrumento.
- **Kill switch:** detiene al instante toda ejecución automática, descarta señales pendientes y
  **cancela todas las órdenes pendientes** de la cuenta. La variante con cierre además vende a
  mercado las posiciones abiertas por CAE. «Reanudar» vuelve a modo manual.
- **Mapeo de tickers automático:** `AAPL` → `AAPL_US_EQ` con la lista de instrumentos de
  `/equity/metadata/instruments` (caché de 24 h). Sufijos de Yahoo como `SAN.MC` o `VOD.L` se
  buscan por nombre corto y divisa. Siempre puedes escribir el ticker exacto en el ticket y CAE lo
  recuerda.

### Seguridad de tus claves

Tus claves de Trading 212 **nunca** están en el código ni en el repositorio (que es público). Hay dos
formas de dárselas a CAE:

1. **Recomendada: como secretos del Worker.** Las claves viven cifradas en Cloudflare y jamás
   llegan al navegador. El Worker exige además tu `ACCESS_TOKEN` (una contraseña que inventas) en
   cada petición y solo acepta tu web como origen.
2. **Cifradas en este navegador.** Se cifran con AES-GCM de 256 bits y una clave derivada de tu
   frase de paso (PBKDF2-SHA-256, 600 000 iteraciones). En `localStorage` solo queda el texto
   cifrado; descifradas viven solo en memoria y al recargar hay que desbloquear. Límite honesto:
   mientras están desbloqueadas, cualquier código que corra en la página (una extensión maliciosa,
   por ejemplo) podría leerlas. Por eso la opción 1 es mejor.

Además el Worker solo reenvía una **lista cerrada** de rutas (cuenta, cartera, órdenes, instrumentos,
historial), valida los campos de cada orden y **bloquea la cuenta Real** salvo que añadas
`ALLOW_LIVE = true`.

### Guía paso a paso (primera orden sin arriesgar dinero)

**Paso 0 · Simulación local (sin claves, 1 minuto).**
Pestaña *Ejecución T212* → **Simulación local** → **Conectar**. Ve al *Escáner*, añade `DEMO` a la
lista, escanea y pulsa **Operar**. En el ticket: **Calcular tamaño** → **Enviar COMPRA**. Verás la
posición, su orden stop, el registro, y podrás probar el **kill switch**. Todo ocurre en tu
navegador. (Si el tamaño sale 0, el riesgo es demasiado bajo para la distancia del stop: el ticket
lo explica.)

**Paso 1 · Generar la API key de la cuenta Demo.**
1. Entra en Trading 212 (web o app) y cambia a la cuenta **Práctica / Demo** (selector de cuenta).
2. **Ajustes → API (Beta) → Generar clave API** (el nombre exacto del menú puede variar entre
   versiones de la app).
3. Ponle un nombre (p. ej. `CAE`) y marca los permisos que usa CAE: `account`, `portfolio`,
   `orders:read`, `orders:execute`, `metadata` y `history:orders`. No hacen falta los de *pies*,
   dividendos ni transacciones. Sin `orders:execute` puedes conectar y ver la cuenta, pero no operar.
4. **No actives la restricción por IP** si vas a usar el Worker: las peticiones salen de IPs de
   Cloudflare que cambian y la clave dejaría de funcionar.
5. Copia la **API key** y el **API secret**. El secreto **solo se muestra una vez**: guárdalo en tu
   gestor de contraseñas. Las claves de Demo no sirven para la cuenta Real ni al revés.

**Paso 2 · Configurar el Cloudflare Worker** (el mismo que el proxy de datos).
1. https://dash.cloudflare.com → **Workers & Pages → Create → Worker** → nombre `cae-proxy` →
   **Deploy** → **Edit code** → borra todo, pega [`tools/cloudflare-worker.js`](tools/cloudflare-worker.js)
   → **Deploy**. (Si ya tenías el proxy de la versión 2, sustituye su código por este.)
2. En el Worker: **Settings → Variables and Secrets → Add**:

   | Nombre | Tipo | Valor |
   |---|---|---|
   | `ALLOWED_ORIGINS` | Text | `https://TU-USUARIO.github.io` (sin barra ni `/CAE-terminal`) |
   | `ACCESS_TOKEN` | **Secret** | una contraseña larga inventada por ti |
   | `T212_DEMO_KEY` | **Secret** | tu API key de Demo |
   | `T212_DEMO_SECRET` | **Secret** | tu API secret de Demo |
   | `ALLOW_LIVE` | Text | **no la crees todavía** (solo `true` cuando quieras operar en Real) |
   | `T212_LIVE_KEY` / `T212_LIVE_SECRET` | Secret | más adelante, las de la cuenta Real |

   Sin `ALLOWED_ORIGINS` el Worker se niega a hablar con Trading 212. Si guardas claves en el
   Worker y no defines `ACCESS_TOKEN`, también se niega.
3. Copia la URL del Worker (`https://cae-proxy.TU-USUARIO.workers.dev`).

**Paso 3 · Conectar CAE con la Demo.**
1. Pestaña *Ejecución T212* → **Demo T212**.
2. Pega la URL del Worker. En «Dónde están las claves» deja **Secretos del Worker**.
3. Escribe el **token de acceso** (`ACCESS_TOKEN`). Opcional: escribe una **frase de paso** de 10+
   caracteres y pulsa **🔒 Guardar cifrado** para no tener que escribir el token cada vez (luego
   bastará **🔓 Desbloquear**).
4. **Conectar.** Deben aparecer el valor de la cuenta, el efectivo y las posiciones de la Demo.
   Si falla, el error exacto aparece arriba y en el **Registro** (401 = clave o secreto incorrectos
   o de otro entorno; 403 = permisos de la clave, origen o token del Worker).

**Paso 4 · Primera orden simulada en la Demo.**
1. Escáner → elige una acción (p. ej. `AAPL`) → **Operar** (o «Usar el activo del gráfico»).
2. Comprueba el instrumento propuesto (`AAPL_US_EQ`), pulsa **Calcular tamaño**, revisa cantidad,
   valor y riesgo, y **Enviar COMPRA a mercado**. Con el mercado cerrado la orden queda pendiente
   hasta la apertura; CAE coloca el stop cuando se ejecuta.
3. Comprueba en la app de Trading 212 (cuenta Práctica) la posición y la orden stop.
4. Prueba el **kill switch**: la orden stop debe desaparecer de *Órdenes pendientes*.
5. Deja varias semanas el modo **semi-automático** en Demo y compara lo ejecutado con el backtest
   antes de pensar en la cuenta Real.

**Paso 5 · (Solo cuando estés listo) Cuenta Real.** Genera la clave en la cuenta Real, guárdala como
`T212_LIVE_KEY`/`T212_LIVE_SECRET`, añade `ALLOW_LIVE = true` y elige **REAL** en CAE. Recuerda:
solo órdenes a mercado, stops virtuales con la pestaña abierta y stop manual en la app.

## Fuentes de datos

| Activos | Fuente | ¿Funciona sin configurar nada? |
|---|---|---|
| BTC, ETH, SOL, BNB, XRP y `binance:PAR` | **API pública de Binance** (`data-api.binance.vision` → `api.binance.com` → `api1.binance.com`) | **Sí.** Binance permite peticiones desde webs (CORS). Todo el histórico. |
| Unos 100 índices, acciones (EE. UU., IBEX, Europa), ETF, divisas y materias primas: los del catálogo, los del buscador y los de [`tools/feed/symbols.txt`](tools/feed/symbols.txt) | **Feed de GitHub Actions**: tu propio repositorio descarga Yahoo cada hora y lo publica en la rama `data` | **Sí, sin configurar nada.** La web lo lee de `raw.githubusercontent.com`, que permite CORS. Retraso de hasta ~1 h; Yahoo da unos 2 años de 1H y 20 años de 1D. |
| Forex, oro, petróleo, índices, acciones y cualquier ticker de Yahoo | **Yahoo Finance** (API chart v8) a través de un proxy CORS | **A veces.** Yahoo no admite peticiones desde webs, así que hace falta un proxy. Los públicos gratuitos (allorigins, codetabs) fallan casi siempre; corsproxy.io ya exige clave de pago. **Usa tu Worker.** |
| Lo mismo, de forma fiable | **Tu proxy personal** en Cloudflare (gratis, 5 minutos) | Sí, una vez creado. **Es la opción recomendada.** |
| Forex, cripto y acciones de EE. UU. | **Twelve Data** con clave gratuita (800 peticiones/día) | Sí, con clave. Los índices requieren plan de pago. |
| Índices, forex y acciones en **diario** | **Stooq** (CSV) a través de proxy | Último respaldo, solo 1D. |
| Cualquiera | **Tu CSV** | Siempre. |
| Demo | Datos simulados embebidos | Siempre, sin Internet. |

**Orden de intento** en mercados tradicionales: proxy personal → feed de GitHub → Twelve Data (si hay clave) →
proxies públicos → Stooq (solo 1D) → caché guardada. En cripto: Binance → Yahoo como respaldo.
Si todo falla pero el activo ya se descargó antes, se usan las velas guardadas y se avisa.

### Feed de datos de GitHub Actions (funciona solo)

El flujo [`.github/workflows/data-feed.yml`](.github/workflows/data-feed.yml) se ejecuta cada hora en
los servidores de GitHub (gratis en repositorios públicos), descarga de Yahoo las velas de 1H y 1D
de cada símbolo y las publica en la rama **`data`** (un solo commit que se reemplaza: el repositorio
no crece). Para añadir activos, escribe sus tickers de Yahoo en
[`tools/feed/symbols.txt`](tools/feed/symbols.txt) y haz commit: el flujo se relanza solo. Para
lanzarlo a mano: pestaña **Actions → Feed de datos → Run workflow**. GitHub pausa los flujos
programados tras 60 días sin actividad en el repositorio: si la web avisa de que el feed no se
actualiza, entra en Actions y pulsa **Enable workflow**.

Lo que el feed **no** cubre (y para lo que sigue haciendo falta el Worker): tickers que no estén en
la lista, la búsqueda en Yahoo de activos fuera del diccionario y el puente con Trading 212.

### Proxy personal gratuito (recomendado)

1. Crea una cuenta gratuita en https://dash.cloudflare.com → **Workers & Pages → Create → Worker**.
2. Ponle un nombre (por ejemplo `cae-proxy`) → **Deploy** → **Edit code** → borra el contenido,
   pega el archivo [`tools/cloudflare-worker.js`](tools/cloudflare-worker.js) → **Deploy**.
3. Copia la dirección (`https://cae-proxy.TU-USUARIO.workers.dev`) en
   **⚙ Parámetros → Fuentes de datos → Proxy CORS personal**.
4. Recomendado: en el Worker, **Settings → Variables and Secrets**, crea `ALLOWED_ORIGINS` con tu
   dirección (`https://TU-USUARIO.github.io`). Así solo tu web puede usarlo. Para datos, el Worker
   solo reenvía a Yahoo, Stooq, Twelve Data y Binance. El mismo Worker hace de puente con
   Trading 212 (sección anterior).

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
- `tests/fixtures/parity.json` contiene 9 casos calculados con Python (demo 1H, 4H y 1D; HTF
  obligatoria y desactivada; sin volumen; parámetros alterados; solo cortos con precios ~1.0;
  precios redondeados para forzar empates; mercado con horario + Invest + salida híbrida + filtros
  de sesión/mecha + umbral adaptativo; trailing ATR + spread; híbrido sin breakeven). Las pruebas
  recalculan todo en JavaScript y exigen:
  - **87 series por caso**: 86 **idénticas bit a bit** (régimen, ADX, KAMA, HTF, pivotes, BOS,
    barridos, FVG, momentum, squeeze, volumen relativo, los 6 pilares, puntuaciones, filtros de
    sesión, mecha y spread, umbral efectivo, señales, distancia del stop, niveles, capital y
    drawdown), comparadas por SHA-256 de sus valores float64; el spread implícito (usa `log`/`exp`)
    con diferencia relativa ≤ 1e-12;
  - **operaciones, eventos y métricas idénticos campo a campo**, incluido el Monte Carlo con los
    mismos índices de remuestreo. Solo el CAGR, el Calmar y el p-valor (que usan `pow`/`exp` de la
    librería matemática) admiten una diferencia relativa ≤ 1e-12.
- **No repintado:** se recalcula con el historial truncado en 9 puntos (incluidos cortes a mitad de
  una vela de 4H), con 3 configuraciones (por defecto; todas las mejoras activadas; Invest +
  trailing), y todo lo anterior al corte tiene que ser idéntico.
- **No repintado del comité:** en los mismos 9 cortes y con 2 configuraciones (por defecto; consenso
  laxo + Invest + sesiones), las 28 series del comité (gatillos, votos, confianzas y stops de las 4
  estrategias, decisión final) y **todas las operaciones cerradas** del comité y de cada estrategia
  aislada tienen que ser idénticas. El comité es solo JavaScript (no tiene referencia Python).
- **Ejecución y validación** (`tests/exec.test.mjs`, 62 pruebas): Worker (orígenes, rutas, cuenta
  real bloqueada, token), caja fuerte cifrada, cliente de Trading 212 (autenticación, límites,
  sin reintentos de órdenes), mapeo de tickers, tamaño de órdenes, ejecutor completo contra el
  bróker simulado (semi, piloto, duplicados, límites, espejo del modelo, kill switch, stop virtual
  en Real), Walk-Forward sin fuga, invariantes MAE/MFE y modo Invest.
- **Buscador, Worker `/search` y comité** (`tests/v3.test.mjs`, 73 pruebas): notación de TradingView,
  los ejemplos (S&P 500, IBEX, BBVA, Nvidia, Oro, EUR/USD…), mercados de Yahoo, temporalidades por
  tipo, respaldo con un Worker antiguo, la ruta `/search` (orígenes, límites, respuesta reducida) e
  invariantes del comité (nunca entra en transición ni volatilidad extrema, ≥ 2 votos, veto,
  gatillo nuevo, Invest sin cortos, «Solo CAE» = backtest original).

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
- **Trailing ATR** (salidas Híbrido y Trailing): se activa cuando el precio ha ido +N R a favor;
  stop = extremo desde la entrada hasta la vela anterior − K × ATR de la vela anterior; solo sube.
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
- **El escáner usa una historia más corta** para ir rápido: los indicadores de la última vela
  pueden diferir mínimamente del análisis completo por el arranque de las medias recursivas, y la
  posición «en curso» del modelo depende de dónde empieza la historia.
- **Trading 212:** solo acciones y ETF en Invest/ISA, solo largos; en Real solo órdenes a mercado
  (stops virtuales que dependen de que la pestaña esté abierta). El ejecutor ejecuta a mercado al
  cierre de vela lo que el backtest llena dentro de la vela: habrá diferencias de precio. La
  automatización se detiene si cierras la pestaña o el ordenador entra en reposo (los navegadores
  además ralentizan los temporizadores de las pestañas en segundo plano a ~1 por minuto).
- **La API de Trading 212 está en beta** y cambia: CAE admite las dos variantes de respuesta
  conocidas (`/equity/portfolio` y `/equity/positions`, `/equity/account/cash` y `/summary`), pero
  una versión nueva podría romper algo. El registro muestra el error exacto.
- **La simulación local no convierte divisas** y llena al último cierre conocido: sirve para probar
  el flujo, no para medir resultados.
- **Este código envía órdenes reales si tú lo configuras para ello.** Revísalo antes de usarlo con
  dinero real. Empieza siempre por Simulación local y Demo.
- **El comité no está validado en datos reales desde este repositorio.** Sus pesos y umbrales son
  valores razonables por defecto, no optimizados. En la demo simulada el comité sale mejor que cada
  estrategia sola, pero eso no dice nada de un mercado real: compruébalo con tus activos en el
  Walk-Forward. Más estrategias = más grados de libertad = más riesgo de sobreajuste.
- **Las alertas al cierre de vela** solo funcionan con la pestaña abierta (el navegador ralentiza
  los temporizadores en segundo plano). Las velas de Yahoo pueden llegar unos minutos tarde.
- **El buscador depende de Yahoo y Binance** para lo que no está en el diccionario local; sin red
  o sin proxy solo verás los resultados locales.
- **Un buen backtest no garantiza resultados futuros.** El siguiente paso es un forward test en demo.

## Estructura

```
CAE-terminal/
├── index.html               la aplicación (rutas relativas: funciona en /CAE-terminal/)
├── .nojekyll                GitHub Pages sirve los archivos tal cual
├── css/style.css
├── js/
│   ├── app.js               interfaz, gráficos, CSV, ajustes
│   ├── strategies.js        comité: Trend, MeanRev, Squeeze, votos y meta-decisor por régimen
│   ├── symbols.js           buscador universal: diccionario, TradingView, Yahoo Search, Binance
│   ├── ui-search.js         caja de búsqueda con autocompletado
│   ├── ui-decision.js       panel «¿Qué hago ahora?», plan, alertas al cierre de vela
│   ├── ui-committee.js      tabla y curvas Comité vs estrategias (pestaña Backtest)
│   ├── ui-validation.js     paneles MAE/MFE, comparación de salidas y Walk-Forward
│   ├── ui-scanner.js        pestaña Escáner
│   ├── ui-exec.js           pestaña Ejecución T212 (conexión, ticket, kill switch, registro)
│   ├── validation.js        Walk-Forward, excursión MAE/MFE, comparación de salidas
│   ├── scanner.js           escáner multi-activo (mismo motor, última vela cerrada)
│   ├── t212.js              cliente de la API de Trading 212, bróker simulado, mapeo y tamaño
│   ├── executor.js          ejecutor «espejo del modelo», límites y kill switch
│   ├── vault.js             caja fuerte AES-GCM para las claves (opcional)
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
│   ├── parity-lib.mjs · parity.test.mjs · data.test.mjs · exec.test.mjs · v3.test.mjs   (Node: npm test)
│   └── fixtures/parity.json resultados de referencia generados con Python
├── tools/cloudflare-worker.js   proxy de datos + buscador /search + puente seguro a Trading 212
└── dev/                     solo desarrollo: referencia Python y generadores (la web no los usa)
```

Gráficos: TradingView Lightweight Charts™ · Copyright (c) TradingView, Inc. · Licencia Apache 2.0
(ver `js/vendor/LIGHTWEIGHT-CHARTS-LICENSE.txt`). Uso personal. No es asesoramiento financiero.
