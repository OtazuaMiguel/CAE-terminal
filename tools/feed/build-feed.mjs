// ═════════════════════════════════════════════════════════════════════════════
// Feed de datos de CAE Terminal (lo ejecuta GitHub Actions cada hora).
//
// Yahoo Finance no deja que una web le pida datos (CORS) y los proxies públicos ya no
// funcionan. Este script se ejecuta en los servidores de GitHub, descarga las velas de 1H y 1D
// de los activos del catálogo y del diccionario del buscador, y las publica en la rama `data`.
// La web las lee desde raw.githubusercontent.com, que sí permite CORS: sin Worker ni proxy.
//
// Uso: node tools/feed/build-feed.mjs <carpeta de salida>
// ═════════════════════════════════════════════════════════════════════════════
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { ASSETS, YAHOO_INTRADAY_MAX_DAYS } = await import('../../js/config.js');
const { LOCAL_SYMBOLS } = await import('../../js/symbols.js');
const { feedFile } = await import('../../js/data.js');

const OUT = process.argv[2] || 'feed-out';
const HERE = dirname(fileURLToPath(import.meta.url));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DAILY_YEARS = 20;

const extra = (await readFile(join(HERE, 'symbols.txt'), 'utf8').catch(() => ''))
  .split('\n').filter((l) => !l.trim().startsWith('#')).join(',').split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);
const catalog = ASSETS.filter((a) => a.source === 'yahoo').map((a) => a.symbol);
const symbols = [...new Set([...catalog, ...LOCAL_SYMBOLS, ...extra])];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function chart(symbol, interval, period1, period2) {
  const qs = `interval=${interval}&period1=${period1}&period2=${period2}&includePrePost=false`;
  let last = '';
  for (let k = 0; k < 4; k++) {
    const host = k % 2 ? 'query2' : 'query1';
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${qs}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
      if (r.status === 429 || r.status >= 500) { last = `HTTP ${r.status}`; await sleep(1500 * (k + 1)); continue; }
      const js = await r.json();
      const res = js && js.chart && js.chart.result && js.chart.result[0];
      if (!res || !res.timestamp) throw new Error((js.chart && js.chart.error && js.chart.error.description) || `HTTP ${r.status} sin datos`);
      const q = res.indicators.quote[0];
      // 7 cifras significativas: quita el ruido float32 de Yahoo (123.45999908 → 123.46) y reduce el tamaño
      const r6 = (a) => a.map((x) => (x == null ? null : Number(x.toPrecision(7))));
      // Mismo formato que la API (parseYahooChart lo lee igual), sin campos sobrantes
      return { chart: { result: [{ meta: { gmtoffset: res.meta.gmtoffset || 0, currency: res.meta.currency, exchangeName: res.meta.exchangeName, feed_t: Math.floor(Date.now() / 1000) },
        timestamp: res.timestamp, indicators: { quote: [{ open: r6(q.open), high: r6(q.high), low: r6(q.low), close: r6(q.close), volume: q.volume }] } }] } };
    } catch (e) { last = e.message; await sleep(800); }
  }
  throw new Error(last);
}

const now = Math.floor(Date.now() / 1000);
const index = { updated: now, symbols: {}, errors: {} };
let ok = 0;
for (const sym of symbols) {
  for (const [tf, interval, p1] of [['1h', '1h', now - YAHOO_INTRADAY_MAX_DAYS * 86400], ['1d', '1d', now - Math.floor(DAILY_YEARS * 365.25 * 86400)]]) {
    try {
      const js = await chart(sym, interval, p1, now);
      const file = join(OUT, feedFile(sym, tf));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(js));
      const ts = js.chart.result[0].timestamp;
      (index.symbols[sym] = index.symbols[sym] || {})[tf] = { bars: ts.length, last: ts[ts.length - 1] };
      ok++;
    } catch (e) {
      index.errors[`${sym} ${tf}`] = String(e.message || e).slice(0, 160);
    }
    await sleep(250);
  }
}
await mkdir(join(OUT, 'feed'), { recursive: true });
await writeFile(join(OUT, 'feed', 'index.json'), JSON.stringify(index, null, 1));
console.log(`Feed: ${ok} series de ${symbols.length * 2} · errores: ${Object.keys(index.errors).length}`);
for (const [k, v] of Object.entries(index.errors)) console.log(`  ✗ ${k}: ${v}`);
if (ok === 0) process.exit(1);
