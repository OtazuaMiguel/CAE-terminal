// Pruebas de la Fase Avanzada (Node 18+: node tests/exec.test.mjs)
//   · Worker de Cloudflare (orígenes, rutas, token, cuenta real bloqueada, credenciales)
//   · Caja fuerte cifrada · cliente de Trading 212 (autenticación, límites, alternativas)
//   · Mapeo de tickers y tamaño de orden
//   · Ejecutor completo contra el bróker simulado: semi-auto, piloto automático, espejo del
//     modelo (TP1 parcial, stop a BE, salida), stop de protección, duplicados, límites, LIVE y kill switch
//   · Walk-Forward sin fuga de información e invariantes de MAE/MFE
class MemStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}
globalThis.localStorage = new MemStorage();

const { default: worker } = await import('../tools/cloudflare-worker.js');
const { vaultSave, vaultOpen, vaultExists } = await import('../js/vault.js');
const T = await import('../js/t212.js');
const { Executor } = await import('../js/executor.js');
const { walkForward, excursionStats } = await import('../js/validation.js');
const { computeSignals, simulate, makeParams } = await import('../js/engine.js');
const { demoBase } = await import('./parity-lib.mjs');
const { resample, sliceCandles } = await import('../js/candles.js');

let fails = 0, n = 0;
function ok(cond, msg) { n++; if (!cond) { fails++; console.log('✗ ' + msg); } else console.log('✓ ' + msg); }
async function throws(fn, re, msg) {
  try { await fn(); ok(false, msg + ' (no lanzó error)'); } catch (e) { ok(re.test(e.message), `${msg} → «${e.message.slice(0, 90)}»`); }
}

// ══════════════════ 1 · Worker ══════════════════
{
  const calls = [];
  globalThis.fetch = async (url, init = {}) => { calls.push({ url: String(url), init }); return new Response('{"ok":1}', { status: 200, headers: { 'x-ratelimit-reset': '123' } }); };
  globalThis.caches = { default: { match: async () => null, put: async () => {} } };
  const ORIGIN = 'https://yo.github.io';
  const req = (path, { method = 'GET', origin = ORIGIN, headers = {}, body } = {}) => new Request('https://w.example' + path, { method, headers: { Origin: origin, ...headers }, body });
  const base = { ALLOWED_ORIGINS: ORIGIN };
  let r = await worker.fetch(req('/t212/demo/equity/account/cash', { headers: { Authorization: 'Basic abc' } }), {});
  ok(r.status === 403, 'Worker: Trading 212 exige configurar ALLOWED_ORIGINS (marcador TU-USUARIO → 403)');
  r = await worker.fetch(req('/t212/demo/equity/account/cash', { origin: 'https://otro.io', headers: { Authorization: 'Basic abc' } }), base);
  ok(r.status === 403, 'Worker: rechaza otros orígenes');
  r = await worker.fetch(req('/t212/demo/equity/account/cash', { headers: { Authorization: 'Basic abc' } }), base);
  ok(r.status === 200 && calls.at(-1).url === 'https://demo.trading212.com/api/v0/equity/account/cash' && calls.at(-1).init.headers.Authorization === 'Basic abc', 'Worker: reenvía a demo.trading212.com con la cabecera del navegador');
  ok(r.headers.get('Access-Control-Allow-Origin') === ORIGIN && r.headers.get('x-ratelimit-reset') === '123', 'Worker: CORS de tu origen y cabeceras de límite expuestas');
  r = await worker.fetch(req('/t212/live/equity/account/cash', { headers: { Authorization: 'Basic abc' } }), base);
  ok(r.status === 403 && /ALLOW_LIVE/.test(await r.text()), 'Worker: cuenta REAL bloqueada sin ALLOW_LIVE=true');
  r = await worker.fetch(req('/t212/live/equity/account/cash', { headers: { Authorization: 'Basic abc' } }), { ...base, ALLOW_LIVE: 'true' });
  ok(r.status === 200 && calls.at(-1).url.startsWith('https://live.trading212.com/'), 'Worker: cuenta REAL permitida solo con ALLOW_LIVE=true');
  r = await worker.fetch(req('/t212/demo/equity/pies', { headers: { Authorization: 'Basic abc' } }), base);
  ok(r.status === 403, 'Worker: rutas fuera de la lista cerrada (p. ej. pies) → 403');
  r = await worker.fetch(req('/t212/demo/equity/orders/market', { method: 'DELETE', headers: { Authorization: 'x' } }), base);
  ok(r.status === 403, 'Worker: método no permitido para la ruta → 403');
  r = await worker.fetch(req('/t212/demo/equity/orders/market', { method: 'POST', headers: { Authorization: 'x', 'Content-Type': 'application/json' }, body: JSON.stringify({ ticker: 'AAPL_US_EQ', quantity: 1, hack: 1 }) }), base);
  ok(r.status === 400, 'Worker: rechaza campos de orden no permitidos');
  r = await worker.fetch(req('/t212/demo/equity/account/cash'), { ...base, T212_DEMO_KEY: 'K', T212_DEMO_SECRET: 'S' });
  ok(r.status === 500, 'Worker: claves guardadas en el Worker sin ACCESS_TOKEN → error (nadie podría usarlas sin token)');
  const env2 = { ...base, T212_DEMO_KEY: 'K', T212_DEMO_SECRET: 'S', ACCESS_TOKEN: 'token-largo-123' };
  r = await worker.fetch(req('/t212/demo/equity/account/cash', { headers: { 'X-CAE-Token': 'malo' } }), env2);
  ok(r.status === 401, 'Worker: token incorrecto → 401');
  r = await worker.fetch(req('/t212/demo/equity/account/cash', { headers: { 'X-CAE-Token': 'token-largo-123', Authorization: 'Basic intruso' } }), env2);
  ok(r.status === 200 && calls.at(-1).init.headers.Authorization === 'Basic ' + btoa('K:S'), 'Worker: con token correcto usa SUS claves (ignora la cabecera del navegador)');
  r = await worker.fetch(req('/?url=' + encodeURIComponent('https://evil.com/x')), base);
  ok(r.status === 403, 'Worker: el proxy de datos solo admite servidores de datos conocidos');
  r = await worker.fetch(req('/?url=' + encodeURIComponent('https://query1.finance.yahoo.com/v8/finance/chart/AAPL')), base);
  ok(r.status === 200, 'Worker: proxy de datos de Yahoo operativo');
}

// ══════════════════ 2 · Caja fuerte ══════════════════
{
  await throws(() => vaultSave({ key: 'k' }, 'corta'), /10 caracteres/, 'Vault: exige frase de paso larga');
  await vaultSave({ key: 'MI-API-KEY', secret: 'MI-SECRETO' }, 'frase de paso larga 123');
  const raw = localStorage.getItem('cae-t212-vault-v1');
  ok(vaultExists() && !raw.includes('MI-API-KEY') && !raw.includes('MI-SECRETO'), 'Vault: en localStorage solo hay texto cifrado');
  const v = await vaultOpen('frase de paso larga 123');
  ok(v.key === 'MI-API-KEY' && v.secret === 'MI-SECRETO', 'Vault: descifra con la frase correcta');
  await throws(() => vaultOpen('otra frase de paso 999'), /incorrecta/, 'Vault: frase incorrecta');
}

// ══════════════════ 3 · Cliente ══════════════════
{
  const log = [];
  let mode = 'ok';
  const fake = async (url, init) => {
    log.push({ url, init });
    if (mode === '429' && log.length === 1) return new Response('{}', { status: 429, headers: { 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 1) } });
    if (url.endsWith('equity/account/cash') && mode === '404') return new Response('', { status: 404 });
    if (url.endsWith('equity/account/summary')) return new Response(JSON.stringify({ cash: { availableToTrade: 500 }, totalValue: 900, investments: { currentValue: 400 } }), { status: 200 });
    if (url.endsWith('orders/market')) return new Response(JSON.stringify({ code: 'InsufficientFreeForStocksBuy' }), { status: mode === 'post429' ? 429 : 400 });
    return new Response(JSON.stringify({ free: 1, total: 2 }), { status: 200 });
  };
  await throws(() => new T.T212Client({ workerUrl: '', env: 'demo' }), /Worker/, 'Cliente: exige la URL del Worker');
  const c = new T.T212Client({ workerUrl: 'https://w.example/', env: 'demo', auth: { key: 'K', secret: 'S' }, token: 'tok', fetchImpl: fake });
  await c.cash();
  ok(log[0].url === 'https://w.example/t212/demo/equity/account/cash' && log[0].init.headers.Authorization === 'Basic ' + btoa('K:S') && log[0].init.headers['X-CAE-Token'] === 'tok', 'Cliente: URL del Worker, Basic base64(key:secret) y token');
  log.length = 0; mode = '404';
  const cash = await new T.T212Client({ workerUrl: 'https://w.example', env: 'demo', auth: { key: 'K' }, fetchImpl: fake }).cash();
  ok(cash.free === 500 && cash.total === 900 && log[0].init.headers.Authorization === 'K', 'Cliente: clave antigua sin secreto + alternativa al endpoint nuevo account/summary');
  log.length = 0; mode = '429';
  const t0 = Date.now();
  await new T.T212Client({ workerUrl: 'https://w.example', env: 'demo', fetchImpl: fake }).cash();
  ok(log.length === 2 && Date.now() - t0 >= 900, 'Cliente: ante 429 en GET espera al reset y reintenta');
  log.length = 0; mode = 'post429';
  await throws(() => new T.T212Client({ workerUrl: 'https://w.example', env: 'demo', fetchImpl: fake }).marketOrder('AAPL_US_EQ', 1), /429/, 'Cliente: una ORDEN nunca se reintenta (la API no es idempotente)');
  ok(log.length === 1, 'Cliente: … una sola petición enviada');
  await throws(() => new T.T212Client({ workerUrl: 'https://w.example', env: 'live', fetchImpl: fake }).stopOrder('AAPL_US_EQ', -1, 100), /solo acepta órdenes a mercado/, 'Cliente: en LIVE no se envían stops (la API real solo admite mercado)');
}

// ══════════════════ 4 · Mapeo y tamaño ══════════════════
{
  const ins = [
    { ticker: 'AAPL_US_EQ', shortName: 'AAPL', currencyCode: 'USD', type: 'STOCK', minTradeQuantity: 0.01 },
    { ticker: 'APCd_EQ', shortName: 'AAPL', currencyCode: 'EUR', type: 'STOCK', minTradeQuantity: 0.01 },
    { ticker: 'SANe_EQ', shortName: 'SAN', currencyCode: 'EUR', type: 'STOCK', minTradeQuantity: 1 },
    { ticker: 'SAN_US_EQ', shortName: 'SAN', currencyCode: 'USD', type: 'STOCK', minTradeQuantity: 0.1 },
  ];
  ok(T.suggestTickers({ cls: 'stock', symbol: 'AAPL', key: 'AAPL' }, ins)[0].ticker === 'AAPL_US_EQ', 'Mapeo: AAPL → AAPL_US_EQ');
  ok(T.suggestTickers({ cls: 'stock', symbol: 'SAN.MC', key: 'SAN.MC' }, ins)[0].ticker === 'SANe_EQ', 'Mapeo: SAN.MC → la línea en EUR (SANe_EQ)');
  ok(T.suggestTickers({ cls: 'forex', symbol: 'EURUSD=X', key: 'EURUSD' }, ins).length === 0, 'Mapeo: forex no se puede operar en Invest');
  ok(T.qtyDecimals(0.01) === 2 && T.qtyDecimals(1) === 0 && T.qtyDecimals(0.1) === 1, 'Decimales de cantidad desde el mínimo del instrumento');
  ok(T.roundStop(123.456, 1) === 123.45 && T.roundStop(0.123456, 1) === 0.1234, 'Stop redondeado al tick, hacia el lado conservador');
  const s = T.sizeOrder({ entry: 200, stop: 190, fx: 0.9, instrCcy: 'USD', equity: 10000, free: 10000, riskPct: 0.5, maxPosPct: 20, minQty: 0.01, decimals: 2 });
  ok(Math.abs(s.qty - 5.55) < 1e-9 && s.limit === 'riesgo' && s.riskAcc <= 50 + 1e-9, `Tamaño: 0,5 % de 10 000 € con stop de 10 $ (fx 0,9) → ${s.qty} acciones, riesgo ${s.riskAcc.toFixed(2)} €`);
  const s2 = T.sizeOrder({ entry: 200, stop: 199.9, fx: 1, instrCcy: 'USD', equity: 10000, free: 10000, riskPct: 1, maxPosPct: 20, minQty: 0.01, decimals: 2 });
  ok(s2.qty === 10 && s2.limit === 'tamaño máximo por posición', 'Tamaño: el tope por posición (20 %) limita stops muy cortos');
  const s3 = T.sizeOrder({ entry: 200, stop: 210, fx: 1, instrCcy: 'USD', equity: 1e4, free: 1e4, riskPct: 1, maxPosPct: 20, minQty: 0.01, decimals: 2 });
  ok(s3.qty === 0, 'Tamaño: stop por encima de la entrada → 0 (solo largos)');
}

// ══════════════════ 5 · Ejecutor + bróker simulado ══════════════════
{
  const store = new MemStorage();
  let clock = Date.UTC(2026, 11, 7, 15, 0, 0);
  const T0 = Date.UTC(2026, 11, 7, 13, 0, 0) / 1000;           // vela 1H 13:00 (cerrada a las 14:00)
  let scen = 'signal';
  const asset = { key: 'AAPL', name: 'Apple', symbol: 'AAPL', cls: 'stock', source: 'yahoo' };
  const P = makeParams({ account_mode: 'Invest (solo largos, sin apalancamiento)' });
  const trade = { entry_time: T0, units: 10, units_open: 10, current_sl: 190, dir: 1, sl: 190 };
  const fakeScan = async (a, tf) => {
    const res = { p: P, row: { key: a.key, time: T0, close: 200, signal: null }, sim: { open_trade: null, trades: [] } };
    if (scen === 'signal') { res.row.signal = { dir: 1, price: 200, sl: 190, tp1: 220, tp2: 230, tp3: 250, score: 78, setup: 'Tendencia' }; res.sim.open_trade = { ...trade }; }
    if (scen === 'tp1') { res.row.time = T0 + 7200; res.row.close = 221; res.sim.open_trade = { ...trade, units_open: 6.7, current_sl: 200 }; }
    if (scen === 'exit') { res.row.time = T0 + 14400; res.row.close = 205; res.sim.trades = [{ ...trade, reason: 'Invalidación' }]; }
    if (scen === 'short') { res.row.signal = { dir: -1, price: 200, sl: 210 }; }
    return res;
  };
  const notes = [];
  const ex = new Executor({ storage: store, now: () => clock, scan: fakeScan, fx: async () => 0.9, notify: (t) => notes.push(t) });
  const broker = new T.PaperBroker({ storage: store, startCash: 10000 });
  ex.setClient(broker);
  ex.s.watch = 'AAPL'; ex.s.tf = '1H';
  ex.setMode('semi');
  await ex.cycle({ params: {} });
  ok(ex.s.pending.length === 1 && notes.length === 1, 'Semi-auto: la señal queda pendiente de confirmación y se notifica');
  const plan = ex.s.pending[0];
  ok(plan.ticker === 'AAPL_US_EQ' && plan.qty === 5.55, `Plan: AAPL → AAPL_US_EQ × ${plan.qty} (0,5 % de riesgo, cambio 0,9)`);
  await ex.cycle({ params: {}, force: true });
  ok(ex.s.pending.length === 1, 'Semi-auto: la misma señal no se duplica en pendientes');
  const m = await ex.confirmPending(plan.id);
  let pos = await broker.positions();
  let orders = await broker.orders();
  ok(pos.length === 1 && pos[0].quantity === 5.55 && m.status === 'abierta', 'Confirmar: compra a mercado ejecutada (5,55 AAPL)');
  ok(orders.length === 1 && orders[0].type === 'STOP' && orders[0].quantity === -5.55 && orders[0].stopPrice === 190, 'Stop de protección real colocado en Demo/simulación (190)');
  await throws(() => ex.execute(plan), /ya se envió/, 'Duplicados: la misma señal no se puede enviar dos veces');

  // Vela siguiente: el modelo cobra TP1 (33 %) y sube el stop a breakeven → el ejecutor hace lo mismo
  scen = 'tp1'; clock += 2 * 3600e3;
  await ex.cycle({ params: {} });
  pos = await broker.positions(); orders = await broker.orders();
  ok(Math.abs(pos[0].quantity - 3.71) < 1e-9, `Espejo del modelo: venta parcial TP1 → quedan ${pos[0].quantity} (67 % de 5,55)`);
  ok(orders.length === 1 && orders[0].stopPrice === 200 && Math.abs(orders[0].quantity + 3.71) < 1e-9, 'Espejo del modelo: stop movido a breakeven (200) por la cantidad viva');

  // El modelo sale por invalidación → venta total y cancelación del stop
  scen = 'exit'; clock += 2 * 3600e3;
  await ex.cycle({ params: {} });
  pos = await broker.positions(); orders = await broker.orders();
  ok(pos.length === 0 && orders.length === 0 && ex.s.managed[0].status === 'cerrada' && /Invalidación/.test(ex.s.managed[0].closedReason), 'Espejo del modelo: salida por invalidación → posición cerrada y stop cancelado');

  // Piloto automático + stop de protección que salta en el bróker
  scen = 'signal'; clock = Date.UTC(2026, 11, 8, 15, 0, 0);
  const T1 = Date.UTC(2026, 11, 8, 13, 0, 0) / 1000;
  ex.s.lastBar = {};
  const scan2 = async (a) => { const r = await fakeScan(a); r.row.time = T1; r.sim.open_trade = { ...trade, entry_time: T1 }; return r; };
  ex.scan = scan2;
  ex.setMode('auto');
  await ex.cycle({ params: {} });
  const m2 = ex.s.managed.find((x) => x.signalTime === T1);
  ok(m2 && m2.status === 'abierta', 'Piloto automático: entrada enviada sin confirmación');
  broker.hintPrice('AAPL_US_EQ', 185);                       // el precio cae por debajo del stop
  clock += 60e3;
  await ex.cycle({ params: {} });
  ok(m2.status === 'cerrada' && /bróker/.test(m2.closedReason), 'Stop ejecutado en el bróker → CAE detecta el cierre');

  // Límite diario
  ex.s.guards.maxOrdersDay = 1;
  const T2 = T1 + 3 * 3600;
  ex.scan = async (a) => { const r = await fakeScan(a); r.row.time = T2; return r; };
  ex.s.lastBar = {}; clock = (T2 + 3600) * 1000 + 5 * 60e3;
  await ex.cycle({ params: {} });
  ok(ex.logs.some((l) => /límite de 1 entradas por día/.test(l.msg)), 'Límite de entradas por día respetado');

  // Cortos ignorados en Invest
  ex.s.guards.maxOrdersDay = 9;
  scen = 'short'; ex.scan = fakeScan; ex.s.lastBar = {}; ex.lastScanAt = {}; clock += 3600e3;
  await ex.cycle({ params: {} });
  ok(ex.logs.some((l) => /VENTA ignorada/.test(l.msg)), 'Señales de venta en corto ignoradas (Invest = solo largos)');

  // Kill switch
  scen = 'signal';
  broker.hintPrice('AAPL_US_EQ', 200);
  const T3 = T2 + 7200;
  ex.scan = async (a) => { const r = await fakeScan(a); r.row.time = T3; r.sim.open_trade = { ...trade, entry_time: T3 }; return r; };
  ex.s.lastBar = {}; clock = (T3 + 3600) * 1000 + 60e3;
  await ex.cycle({ params: {} });
  ok((await broker.orders()).length === 1, 'Antes del kill switch: hay un stop pendiente');
  const k = await ex.killSwitch({ closePositions: true });
  ok(k.cancelled === 1 && k.closed === 1 && (await broker.orders()).length === 0 && (await broker.positions()).length === 0, 'KILL SWITCH: cancela órdenes pendientes y cierra posiciones CAE');
  ok(ex.s.halted && ex.s.mode === 'manual', 'KILL SWITCH: ejecución detenida');
  await throws(async () => ex.setMode('auto'), /kill switch/, 'Tras el kill switch no se puede reactivar sin «Reanudar»');

  // LIVE: sin armar no se envía nada; armado → stop virtual
  ex.resume();
  const liveClient = Object.assign(new T.PaperBroker({ storage: new MemStorage() }), { env: 'live', kind: 'real' });
  liveClient.stopOrder = async () => { throw new Error('no'); };
  ex.setClient(liveClient);
  await throws(async () => ex.setMode('auto'), /Armar LIVE/, 'LIVE: el piloto automático exige armar la cuenta real');
  await throws(async () => ex.execute({ id: 'x', env: 'live', name: 'X', ticker: 'AAPL_US_EQ', qty: 1, expiresAt: Infinity, sizing: {} }), /no armada/, 'LIVE: sin armar ni confirmar la orden concreta, el ejecutor no envía nada');
  await throws(async () => ex.armLive('si'), /OPERAR EN REAL/, 'LIVE: hay que escribir la frase exacta');
  ex.armLive('OPERAR EN REAL');
  const T4 = T3 + 3 * 86400;
  ex.scan = async (a) => { const r = await fakeScan(a); r.row.time = T4; r.sim.open_trade = { ...trade, entry_time: T4 }; return r; };
  ex.s.lastBar = {}; clock = (T4 + 3600) * 1000 + 60e3;
  ex.setMode('auto');
  await ex.cycle({ params: {} });
  const m4 = ex.s.managed.find((x) => x.signalTime === T4);
  ok(m4 && m4.virtualStop && !m4.stopOrderId, 'LIVE: sin órdenes stop por API → stop VIRTUAL');
  liveClient.hintPrice('AAPL_US_EQ', 189);
  clock += 60e3;
  await ex.cycle({ params: {} });
  ok(m4.status === 'cerrada' && /stop virtual/.test(m4.closedReason), 'LIVE: el stop virtual vende a mercado al cruzar el nivel');
}

// ══════════════════ 6 · Walk-Forward sin fuga y MAE/MFE ══════════════════
{
  const full = resample(demoBase(), 14400);
  const opts = { folds: 4, trainMult: 3, comm: 0.05, slip: 0.02 };
  const a = await walkForward(full, {}, '1D', opts);
  ok(a.rows.length === 4 && a.oos.n > 0, `Walk-Forward: 4 ventanas · ${a.candidates} candidatos · ${a.oos.n} operaciones fuera de muestra`);
  // Fuga: alterar TODO lo posterior al fin del entrenamiento de la ventana 1 no puede cambiar su elección
  const n = full.c.length;
  const L = a.bars_per_test;
  const trainEnd = 300 + 3 * L;
  const g = { ...full };
  for (const k of ['o', 'h', 'l', 'c']) { g[k] = Float64Array.from(full[k]); for (let i = trainEnd; i < n; i++) g[k][i] = full[k][i] * (1 + 0.3 * Math.sin(i)); }
  for (let i = trainEnd; i < n; i++) { g.h[i] = Math.max(g.o[i], g.h[i], g.l[i], g.c[i]); g.l[i] = Math.min(g.o[i], g.h[i], g.l[i], g.c[i]); }
  const b = await walkForward(g, {}, '1D', opts);
  ok(b.rows[0].chosen === a.rows[0].chosen && JSON.stringify(b.rows[0].is) === JSON.stringify(a.rows[0].is), 'Walk-Forward: la elección de la ventana 1 no depende de datos futuros (sin fuga)');
  // MAE/MFE: −MAE ≤ R bruto ≤ MFE en todas las salidas
  let viol = 0, cnt = 0;
  for (const exit_mode of ['Clásico (TP parciales)', 'Híbrido (TP1 + trailing ATR)', 'Trailing ATR (sin TP)']) {
    const p = makeParams({ exit_mode });
    const d = demoBase();
    const sim = simulate(d, computeSignals(d, p, '4H'), p, 0.05, 0.02);
    for (const t of sim.trades) { cnt++; if (t.r_gross > t.mfe_r + 1e-9 || t.r_gross < -t.mae_r - 1e-9) viol++; }
    const ex = excursionStats(sim.trades, p);
    ok(ex && ex.e_ratio > 0, `MAE/MFE (${exit_mode}): ratio de excursión ${ex.e_ratio.toFixed(2)} · ${ex.notes.length} diagnósticos`);
  }
  ok(viol === 0, `MAE/MFE: −MAE ≤ R ≤ MFE en las ${cnt} operaciones de las 3 salidas`);
  // Invest: nunca cortos y nunca más que el efectivo
  const pI = makeParams({ account_mode: 'Invest (solo largos, sin apalancamiento)', max_lev: 3 });
  const d = demoBase();
  const simI = simulate(d, computeSignals(d, pI, '4H'), pI, 0.15, 0.02);
  ok(simI.trades.every((t) => t.dir === 1 && t.notional * 1.0015 <= t.equity_before + 1e-6), `Invest: ${simI.trades.length} operaciones, todas en largo y sin superar el efectivo`);
}

console.log(`\n${fails ? '✗' : '✓'} ${n - fails}/${n} pruebas de ejecución y validación superadas`);
process.exit(fails ? 1 : 0);
