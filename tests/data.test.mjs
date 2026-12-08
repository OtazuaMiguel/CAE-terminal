// Pruebas de la capa de datos con respuestas SIMULADAS (sin red), en Node 18+:
//   node tests/data.test.mjs
// Imitan el formato real de la API de klines de Binance, del chart v8 de Yahoo,
// de Twelve Data y de Stooq, y varios CSV reales (Yahoo, MetaTrader, Excel en español).
import * as D from '../js/data.js';
import { parseCSV, adaptToTimeframe, resample, decodeDemo } from '../js/candles.js';
import { DEMO_RAW } from '../js/demo-data.js';
import { ASSETS_BY_KEY, customAsset } from '../js/config.js';

let failed = 0, total = 0;
async function test(name, fn) {
  total++;
  try { await fn(); console.log(`  ✓ ${name}`); } catch (e) { failed++; console.log(`  ✗ ${name}: ${e.stack || e}`); }
}
const assert = (c, m) => { if (!c) throw new Error(m || 'falló'); };
const NOW = Date.UTC(2026, 11, 7, 15, 20);           // 2026-12-07 15:20 UTC
D.env.now = () => NOW;
D.env.sleep = async () => {};
const resp = (body, status = 200) => ({ ok: status < 400, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

function fakeBinance(failHosts = []) {
  const calls = [];
  const step = 3600_000;
  const first = Math.floor(NOW / step) * step - 9999 * step;       // la última vela (actual) está ABIERTA
  const fetch = async (url) => {
    calls.push(url);
    if (failHosts.some((h) => url.includes(h))) throw new TypeError('Failed to fetch');
    const u = new URL(url);
    const start = Math.max(+u.searchParams.get('startTime'), first);
    const limit = +u.searchParams.get('limit');
    const rows = [];
    for (let t = first + Math.ceil((start - first) / step) * step; t <= first + 9999 * step && rows.length < limit; t += step) {
      const p = 100 + (t - first) / step * 0.01;
      rows.push([t, p.toFixed(2), (p + 1).toFixed(2), (p - 1).toFixed(2), (p + 0.5).toFixed(2), '12.5', t + step - 1, '0', 1, '0', '0', '0']);
    }
    return resp(rows);
  };
  return { fetch, calls };
}

await test('Binance: paginación, host de respaldo, sin vela abierta, caché incremental', async () => {
  const fb = fakeBinance(['data-api.binance.vision']);
  D.env.fetch = fb.fetch;
  const r = await D.getOhlcv(ASSETS_BY_KEY.BTCUSDT, '1H', { years: 1 });
  assert(fb.calls.some((c) => c.includes('api.binance.com')), 'no usó el host de respaldo');
  const t = r.data.t;
  for (let i = 1; i < t.length; i++) assert(t[i] > t[i - 1], 'no ordenado o duplicado');
  assert((t[t.length - 1] + 3600) * 1000 <= NOW, 'incluyó la vela abierta');
  assert(t.length >= 365 * 24 - 30 && t.length <= 365.25 * 24 + 1, `velas: ${t.length}`);
  assert(fb.calls.length >= 9, 'no paginó');
  // Segunda llamada: caché, solo pide lo nuevo (una petición o ninguna)
  const n0 = fb.calls.length;
  const r2 = await D.getOhlcv(ASSETS_BY_KEY.BTCUSDT, '1H', { years: 1 });
  assert(fb.calls.length - n0 <= 2, `demasiadas peticiones con caché: ${fb.calls.length - n0}`);
  assert(r2.data.t.length === t.length, 'la caché cambió el número de velas');
});

await test('Binance: activo con menos historia que los años pedidos → la caché se reutiliza', async () => {
  const fb = fakeBinance();
  D.env.fetch = fb.fetch;
  const a = customAsset('binance:newusdt');
  const r1 = await D.getOhlcv(a, '1H', { years: 5 });
  const n1 = fb.calls.length;
  const r2 = await D.getOhlcv(a, '1H', { years: 5 });
  assert(fb.calls.length - n1 <= 1, `volvió a descargarlo todo: ${fb.calls.length - n1} peticiones`);
  assert(r2.data.t.length === r1.data.t.length && r1.data.t.length === 9999, `velas ${r1.data.t.length}`);
});

await test('Binance caído y sin caché → Yahoo vía proxy como respaldo', async () => {
  const calls = [];
  D.env.fetch = async (url) => {
    calls.push(url);
    if (url.includes('binance')) throw new TypeError('Failed to fetch');
    return resp(yahooChart(3600, 24 * 300, 0));
  };
  const r = await D.getOhlcv(ASSETS_BY_KEY.ETHUSDT, '4H', { years: 1 });
  assert(/Yahoo vía allorigins/.test(r.source), r.source);
  assert(r.warnings.some((w) => /Binance no respondió/.test(w)));
  assert(r.data.t.every((x) => x % 14400 === 0), 'velas de 4H no alineadas');
  assert(calls.some((u) => u.startsWith('https://api.allorigins.win/raw?url=https%3A%2F%2Fquery1.finance.yahoo.com')), 'URL de proxy mal construida');
});

await test('Sin Worker: acciones e índices desde el feed de GitHub Actions (CORS, sin proxy)', async () => {
  const calls = [];
  D.env.feedUrl = 'https://raw.githubusercontent.com/yo/CAE-terminal/data';
  D.env.fetch = async (url) => {
    calls.push(url);
    if (url.startsWith('https://raw.githubusercontent.com/yo/CAE-terminal/data/feed/1h/_5EGSPC.json')) {
      const js = yahooChart(3600, 24 * 200, 0);
      js.chart.result[0].meta.feed_t = Math.floor(NOW / 1000) - 600;
      return resp(js);
    }
    return resp('no', 404);
  };
  const r = await D.getOhlcv(ASSETS_BY_KEY.SPX, '4H', { years: 1, usePublicProxies: false });
  assert(/feed de GitHub/.test(r.source), r.source);
  assert(calls[0].endsWith('/feed/1h/_5EGSPC.json'), calls[0]);
  assert(r.data.t.every((x) => x % 14400 === 0), 'velas de 4H no alineadas');
  assert(!r.warnings.some((w) => /no se actualiza/.test(w)), 'aviso de feed parado con feed reciente');
  assert(D.feedFile('EURUSD=X', '1d') === 'feed/1d/EURUSD_3DX.json' && D.feedFile('BBVA.MC', '1h') === 'feed/1h/BBVA.MC.json', 'nombres de archivo del feed');
  let err = null;
  try { await D.getOhlcv(customAsset('ZZZZ.MC'), '1D', { years: 1, usePublicProxies: false }); } catch (e) { err = e; }
  assert(err && /no está en el feed/.test(err.message) && /Worker de Cloudflare/.test(err.message), err && err.message);
  D.env.feedUrl = null;
});

function yahooChart(interval, n, gmtoffset, withVolume = true) {
  const end = Math.floor(NOW / 1000 / 3600) * 3600;     // vela actual (abierta)
  const ts = [];
  if (interval === 3600) for (let i = n - 1; i >= 0; i--) ts.push(end - i * 3600);
  else { const day = Math.floor(NOW / 1000 / 86400) * 86400; for (let i = n - 1; i >= 0; i--) ts.push(day - i * 86400 - gmtoffset); }
  const p = ts.map((_, i) => 1.05 + i * 1e-5);
  return { chart: { result: [{ meta: { gmtoffset }, timestamp: ts, indicators: { quote: [{
    open: p, high: p.map((x) => x + 0.002), low: p.map((x) => x - 0.002), close: p.map((x, i) => (i === 5 ? null : x + 0.001)),
    volume: p.map(() => (withVolume ? 1000 : 0)) }] } }], error: null } };
}

await test('Yahoo: diario con desfase horario → medianoche UTC y sin la sesión de hoy', async () => {
  const d = D.parseYahooChart(yahooChart(86400, 400, -3600, false), 86400);   // timestamps a las 23:00 UTC del día anterior
  assert(d.t.every((x) => x % 86400 === 0), 'no alineado a medianoche');
  assert(d.t[d.t.length - 1] + 86400 <= NOW / 1000, 'incluyó la sesión de hoy');
  assert(d.t.length === 398, `velas ${d.t.length} (una nula y la de hoy fuera)`);
});

await test('Mercado tradicional: proxy personal primero; si todo falla, error claro con soluciones', async () => {
  const calls = [];
  D.env.fetch = async (url) => { calls.push(url); return resp('Too Many Requests', 429); };
  let err = null;
  try { await D.getOhlcv(ASSETS_BY_KEY.SPX, '1D', { years: 5, proxyUrl: 'https://mi-proxy.workers.dev' }); } catch (e) { err = e; }
  assert(err && /proxy personal/.test(err.message) && /Worker de Cloudflare/.test(err.message) && /CSV/.test(err.message), err && err.message);
  assert(calls[0].startsWith('https://mi-proxy.workers.dev/?url='), calls[0]);
  assert(calls.some((u) => u.includes('stooq.com')), 'no probó Stooq en diario');
});

await test('Twelve Data: paginación hacia atrás y descarte de la vela abierta', async () => {
  const calls = [];
  D.env.fetch = async (url) => {
    calls.push(url);
    if (!url.includes('twelvedata')) throw new TypeError('Failed to fetch');
    const u = new URL(url);
    const end = u.searchParams.get('end_date') ? Date.parse(u.searchParams.get('end_date').replace(' ', 'T') + 'Z') / 1000 : NOW / 1000;
    const last = Math.floor(end / 3600) * 3600;
    const values = [];
    for (let i = 4999; i >= 0; i--) {
      const t = last - i * 3600;
      if (t < NOW / 1000 - 2 * 365 * 86400) continue;
      const iso = new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ');
      values.push({ datetime: iso, open: '1.1', high: '1.2', low: '1.0', close: '1.15', volume: '0' });
    }
    return resp({ status: 'ok', values });
  };
  const r = await D.getOhlcv(ASSETS_BY_KEY.EURUSD, '1H', { years: 1.5, twelveKey: 'demo', usePublicProxies: false });
  assert(r.source === 'Twelve Data', r.source);
  assert(calls.filter((u) => u.includes('twelvedata')).length >= 3, 'no paginó');
  const t = r.data.t;
  assert((t[t.length - 1] + 3600) * 1000 <= NOW, 'incluyó la vela abierta');
  assert(t.length > 1.4 * 365 * 24, `velas ${t.length}`);
});

await test('Sin red pero con caché → usa la caché y avisa', async () => {
  D.env.fetch = async () => { throw new TypeError('Failed to fetch'); };
  D.env.now = () => NOW + 3 * 3600 * 1000;          // 3 horas después: la caché ya no está al día
  const r = await D.getOhlcv(ASSETS_BY_KEY.EURUSD, '1H', { years: 1.5, twelveKey: 'demo' });
  assert(/caché sin conexión/.test(r.source), r.source);
  assert(r.warnings.some((w) => /datos guardados/.test(w)));
  D.env.now = () => NOW;
});

await test('Stooq: CSV diario', async () => {
  const d = D.parseStooq('Date,Open,High,Low,Close,Volume\n2026-12-03,1,2,0.5,1.5,100\n2026-12-04,1.5,2,1,1.8,90\n2026-12-07,1,1,1,1,1\n');
  assert(d.t.length === 2 && d.c[1] === 1.8, 'lectura incorrecta o incluyó la sesión de hoy');
});

await test('CSV: Yahoo (coma), MetaTrader sin cabecera (tabulador), Excel en español (; y coma decimal)', async () => {
  const yahoo = 'Date,Open,High,Low,Close,Adj Close,Volume\n' + Array.from({ length: 80 }, (_, i) => `2024-01-${String(1 + (i % 28)).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}:00:00Z,1,2,0.5,1.5,1.5,100`).join('\n');
  const a = parseCSV(yahoo);
  assert(a.data.t.length === 80 && a.data.v[0] === 100);
  const mt = Array.from({ length: 120 }, (_, i) => { const d = new Date(Date.UTC(2024, 0, 1, i)); return `${d.getUTCFullYear()}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${String(d.getUTCDate()).padStart(2, '0')}\t${String(d.getUTCHours()).padStart(2, '0')}:00\t1.1\t1.2\t1.0\t1.15\t50`; }).join('\n');
  const b = parseCSV(mt);
  assert(b.data.t.length === 120 && b.step === 3600 && b.warnings.some((w) => /cabecera/.test(w)), JSON.stringify(b.warnings));
  const es = 'Fecha;Apertura;Máximo;Mínimo;Cierre;Volumen\n' + Array.from({ length: 60 }, (_, i) => `${String(13 + (i % 15)).padStart(2, '0')}/0${1 + Math.floor(i / 15)}/2024;1.234,5;1.300,0;1.200,25;1.250,75;1.000`).join('\n');
  const c = parseCSV(es);
  assert(c.data.c[0] === 1250.75 && c.data.h[0] === 1300 && c.data.v[0] === 1000, `coma decimal: ${c.data.c[0]} ${c.data.v[0]}`);
  assert(new Date(c.data.t[0] * 1000).toISOString().startsWith('2024-01-13'), 'DD/MM/AAAA mal interpretado');
});

await test('CSV 1H → 4H: agrupación UTC y descarte del último bloque incompleto', async () => {
  const rows = ['time,open,high,low,close,volume'];
  for (let i = 0; i < 4 * 100 + 2; i++) rows.push(`${1704067200 + i * 3600},${i},${i + 2},${i - 1},${i + 1},1`);
  const { data, step } = parseCSV(rows.join('\n'));
  const r = adaptToTimeframe(data, step, 14400, '4 horas');
  assert(r.data.t.length === 100, `bloques: ${r.data.t.length}`);
  assert(r.data.o[1] === 4 && r.data.c[1] === 8 && r.data.h[1] === 9 && r.data.l[1] === 3 && r.data.v[1] === 4, 'agregación OHLCV incorrecta');
  let err = null;
  try { adaptToTimeframe(r.data, 14400, 3600, '1 hora'); } catch (e) { err = e; }
  assert(err && /igual o mayor/.test(err.message), 'debía rechazar bajar de temporalidad');
});

await test('Demo embebida: 3 años de 1H, coherente y remuestreable', async () => {
  const d = decodeDemo(DEMO_RAW);
  assert(d.t.length === 26298);
  for (let i = 0; i < d.t.length; i++) assert(d.h[i] >= Math.max(d.o[i], d.c[i]) && d.l[i] <= Math.min(d.o[i], d.c[i]), `vela ${i} incoherente`);
  assert(resample(d, 86400).t.length === 1096);
});

await test('Ticker personalizado: clase de activo y símbolo de Twelve Data', async () => {
  assert(customAsset('binance:adausdt').symbol === 'ADAUSDT');
  const f = customAsset('eurgbp=x');
  assert(f.cls === 'forex' && f.twelve === 'EUR/GBP');
  assert(customAsset('^FCHI').cls === 'index' && customAsset('SI=F').cls === 'commodity' && customAsset('tsla').cls === 'stock');
});

console.log(`\n${total - failed}/${total} pruebas de datos superadas`);
process.exit(failed ? 1 : 0);
