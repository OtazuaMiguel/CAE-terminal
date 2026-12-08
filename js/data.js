// ═════════════════════════════════════════════════════════════════════════════
// Capa de datos 100 % navegador: Binance (CORS nativo) · Yahoo Finance vía proxy CORS ·
// Twelve Data (clave gratuita opcional) · Stooq (diario, vía proxy) · CSV · demo embebida.
// Caché en IndexedDB (con respaldo en memoria) y actualización incremental.
// Regla de oro: SOLO velas cerradas. La vela en curso se descarta siempre.
// ═════════════════════════════════════════════════════════════════════════════
import { BINANCE_HOSTS, DATA_FEED_URL, PUBLIC_PROXIES, TIMEFRAMES, YAHOO_INTRADAY_MAX_DAYS } from './config.js';
import { decodeDemo, emptyCandles, fromRows, mergeCandles, resample, sliceCandles, toRows } from './candles.js';

export class DataError extends Error {}

// Inyectables para las pruebas (tests/data.test.mjs)
export const env = {
  fetch: (...a) => globalThis.fetch(...a),
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  timeoutMs: 20000,
  feedUrl: null,          // null = deducir del dominio de GitHub Pages; '' = desactivado
};

// ── Feed de GitHub Actions (rama `data`, servida con CORS por raw.githubusercontent.com) ──
/** Ruta del archivo de un símbolo en el feed: feed/1h/_5EGSPC.json (^ = _5E, = = _3D…). */
export function feedFile(symbol, tf) {
  const safe = String(symbol).toUpperCase().replace(/[^A-Z0-9.\-]/g, (ch) => '_' + ch.charCodeAt(0).toString(16).toUpperCase());
  return `feed/${tf}/${safe}.json`;
}
export function feedBase() {
  if (env.feedUrl !== null) return env.feedUrl;
  try {
    const loc = globalThis.location;
    if (loc && /\.github\.io$/i.test(loc.hostname)) {
      const owner = loc.hostname.split('.')[0];
      const repo = loc.pathname.split('/').filter(Boolean)[0] || `${owner}.github.io`;
      return `https://raw.githubusercontent.com/${owner}/${repo}/data`;
    }
  } catch { /* sin location */ }
  return DATA_FEED_URL;
}
async function fetchFeed(symbol, tf) {
  const base = feedBase();
  if (!base) throw new DataError('feed desactivado');
  const T = TIMEFRAMES[tf];
  const intraday = T.seconds < 86400;
  const res = await fetchWithTimeout(`${base}/${feedFile(symbol, intraday ? '1h' : '1d')}`);
  if (res.status === 404) throw new DataError(`${symbol} no está en el feed (añádelo a tools/feed/symbols.txt)`);
  if (!res.ok) throw new DataError(`HTTP ${res.status}`);
  let js;
  try { js = JSON.parse(await res.text()); } catch { throw new DataError('feed: respuesta que no es JSON'); }
  let d = parseYahooChart(js, intraday ? 3600 : 86400);
  if (tf === '4H') d = resample(d, 14400, { srcStep: 3600, dropPartialLast: true });
  const warnings = [];
  const feedT = js.chart && js.chart.result && js.chart.result[0] && js.chart.result[0].meta && js.chart.result[0].meta.feed_t;
  const ageH = feedT ? (env.now() / 1000 - feedT) / 3600 : 0;
  if (ageH > 3) warnings.push(`El feed de GitHub no se actualiza desde hace ${Math.round(ageH)} h (debería hacerlo cada hora). Revisa en tu repositorio la pestaña Actions → «Feed de datos».`);
  return { data: d, warnings };
}

// ── Caché (IndexedDB → memoria) ─────────────────────────────────────────────
const DB_NAME = 'cae-terminal';
const STORE = 'candles';
const memCache = new Map();
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (!globalThis.indexedDB) return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return dbPromise;
}

export async function cacheGet(key) {
  const db = await openDb();
  if (!db) return memCache.get(key) || null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readonly');
      const rq = tx.objectStore(STORE).get(key);
      rq.onsuccess = () => {
        const v = rq.result;
        if (!v) return resolve(null);
        const d = {};
        for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) d[k] = new Float64Array(v[k]);
        resolve({ data: d, updated: v.updated, source: v.source, meta: v.meta || {} });
      };
      rq.onerror = () => resolve(null);
    } catch { resolve(memCache.get(key) || null); }
  });
}

export async function cachePut(key, data, source, meta = {}) {
  const rec = { updated: env.now(), source, meta };
  for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) rec[k] = data[k].buffer.slice(0);
  memCache.set(key, { data, updated: rec.updated, source, meta });
  const db = await openDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(rec, key);
      tx.oncomplete = resolve; tx.onerror = resolve; tx.onabort = resolve;
    } catch { resolve(); }
  });
}

export async function cacheClear() {
  memCache.clear();
  const db = await openDb();
  if (!db) return;
  await new Promise((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    tx.oncomplete = resolve; tx.onerror = resolve;
  });
}

export async function cacheInfo() {
  const db = await openDb();
  if (!db) return { entries: memCache.size, backend: 'memoria (IndexedDB no disponible)' };
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, 'readonly');
    const rq = tx.objectStore(STORE).count();
    rq.onsuccess = () => resolve({ entries: rq.result, backend: 'IndexedDB' });
    rq.onerror = () => resolve({ entries: 0, backend: 'IndexedDB' });
  });
}

// ── Utilidades de red ───────────────────────────────────────────────────────
async function fetchWithTimeout(url, opts = {}) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), env.timeoutMs) : null;
  try {
    const res = await env.fetch(url, { ...opts, signal: ctrl ? ctrl.signal : undefined });
    return res;
  } catch (e) {
    throw new DataError(e && e.name === 'AbortError' ? 'tiempo de espera agotado' : `sin conexión o bloqueado por CORS (${(e && e.message) || e})`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function getJson(url) {
  const res = await fetchWithTimeout(url);
  if (!res.ok) {
    let body = '';
    try { body = (await res.text()).slice(0, 200); } catch { /* nada */ }
    throw new DataError(`HTTP ${res.status}${body ? ` · ${body}` : ''}`);
  }
  const txt = await res.text();
  try { return JSON.parse(txt); } catch { throw new DataError('respuesta que no es JSON (¿proxy caído o página de error?)'); }
}

async function getText(url) {
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new DataError(`HTTP ${res.status}`);
  return res.text();
}

/** Lista de proxies a probar: el personal del usuario primero. */
export function proxyList(settings) {
  const list = [];
  const own = (settings && settings.proxyUrl || '').trim();
  if (own) {
    const tpl = own.includes('{url}') ? own : own.replace(/\/?$/, '/') + '?url={url}';
    list.push({ name: 'proxy personal', tpl, own: true });
  }
  if (!settings || settings.usePublicProxies !== false) list.push(...PUBLIC_PROXIES);
  return list;
}

const viaProxy = (tpl, url) => tpl.replace('{url}', encodeURIComponent(url));

// ── Binance ─────────────────────────────────────────────────────────────────
/** Descarga paginada (1000 velas por petición) desde `startMs`. Devuelve filas cerradas. */
async function binanceRange(host, symbol, interval, stepMs, startMs, onProgress) {
  const rows = [];
  const nowMs = env.now();
  let start = startMs;
  const total = Math.max(1, Math.ceil((nowMs - startMs) / stepMs));
  for (let guard = 0; guard < 400; guard++) {
    const url = `${host}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&startTime=${start}&limit=1000`;
    const k = await getJson(url);
    if (!Array.isArray(k)) throw new DataError(k && k.msg ? `Binance: ${k.msg}` : 'Binance: respuesta inesperada');
    for (const r of k) {
      const closeTime = Number(r[6]);
      if (closeTime >= nowMs) continue;                     // vela abierta → fuera
      rows.push([Math.floor(Number(r[0]) / 1000), +r[1], +r[2], +r[3], +r[4], +r[5]]);
    }
    if (onProgress) onProgress(Math.min(0.99, rows.length / total));
    if (k.length < 1000) break;
    const lastOpen = Number(k[k.length - 1][0]);
    if (lastOpen + stepMs >= nowMs) break;
    start = lastOpen + stepMs;
  }
  return rows;
}

export async function fetchBinance(symbol, tf, years, { onProgress, cacheKey } = {}) {
  const T = TIMEFRAMES[tf];
  const stepMs = T.seconds * 1000;
  const key = cacheKey || `binance:${symbol}:${tf}`;
  const cached = await cacheGet(key);
  const wantFrom = env.now() - years * 365.25 * 86400 * 1000;
  let data = cached && cached.data.t.length ? cached.data : null;
  // Desde dónde se pidió la historia guardada: si el activo es más joven que los años
  // pedidos, la primera vela guardada ya es la primera que existe y no hay que repetir.
  const coveredFrom = data ? Math.min(data.t[0] * 1000, (cached.meta && cached.meta.reqFrom) || Infinity) : Infinity;
  const errors = [];
  for (const host of BINANCE_HOSTS) {
    try {
      let rows = [];
      let reqFrom = coveredFrom;
      if (data && coveredFrom <= wantFrom + stepMs * 2) {
        // Incremental: solo lo nuevo
        const lastMs = data.t[data.t.length - 1] * 1000;
        if (lastMs + 2 * stepMs <= env.now()) rows = await binanceRange(host, symbol, T.binance, stepMs, lastMs + stepMs, onProgress);
      } else {
        reqFrom = Math.floor(wantFrom / stepMs) * stepMs;
        rows = await binanceRange(host, symbol, T.binance, stepMs, reqFrom, onProgress);
        data = null;
      }
      const merged = data ? mergeCandles(data, fromRows(rows)) : fromRows(rows);
      if (!merged.t.length) throw new DataError(`Binance no devolvió velas para ${symbol} (¿par inexistente?)`);
      await cachePut(key, merged, 'Binance', { reqFrom });
      return { data: trimYears(merged, years), source: `Binance (${host.replace('https://', '')})`, warnings: [] };
    } catch (e) {
      errors.push(`${host.replace('https://', '')}: ${e.message}`);
      if (/Invalid symbol/i.test(e.message)) break;
    }
  }
  throw new DataError(`Binance no responde · ${errors.join(' · ')}`);
}

function trimYears(d, years) {
  const from = env.now() / 1000 - years * 365.25 * 86400;
  let i = 0;
  while (i < d.t.length && d.t[i] < from) i++;
  return i > 0 ? sliceCandles(d, i) : d;
}

// ── Yahoo Finance (API v8 chart, sin CORS → necesita proxy) ─────────────────
export function parseYahooChart(json, intervalSec) {
  const res = json && json.chart && json.chart.result && json.chart.result[0];
  if (!res) {
    const err = json && json.chart && json.chart.error;
    throw new DataError(err ? `Yahoo: ${err.description || err.code}` : 'Yahoo: respuesta vacía');
  }
  const ts = res.timestamp || [];
  const q = (res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
  const gmt = (res.meta && res.meta.gmtoffset) || 0;
  const nowS = env.now() / 1000;
  const rows = [];
  for (let i = 0; i < ts.length; i++) {
    const c = q.close && q.close[i];
    if (c === null || c === undefined || !(c > 0)) continue;
    let t = ts[i];
    const o = q.open[i] ?? c, h = q.high[i] ?? Math.max(o, c), l = q.low[i] ?? Math.min(o, c);
    const v = (q.volume && q.volume[i]) || 0;
    if (intervalSec >= 86400) {
      const day = Math.floor((t + gmt) / 86400) * 86400;   // fecha local de la bolsa → medianoche UTC
      if (day + 86400 > nowS) continue;                    // la sesión de hoy aún no ha cerrado
      t = day;
    } else {
      if (t + intervalSec > nowS) continue;                       // vela abierta o punto en tiempo real
    }
    rows.push([t, o, Math.max(h, o, c), Math.min(l, o, c), c, v]);
  }
  return fromRows(rows);
}

async function fetchYahooVia(proxy, symbol, tf, years) {
  const T = TIMEFRAMES[tf];
  const nowS = Math.floor(env.now() / 1000);
  const warnings = [];
  let url;
  if (T.seconds < 86400) {
    url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1h&period1=${nowS - YAHOO_INTRADAY_MAX_DAYS * 86400}&period2=${nowS}&includePrePost=false`;
    if (years * 365.25 > YAHOO_INTRADAY_MAX_DAYS) warnings.push(`Yahoo solo sirve unos ${YAHOO_INTRADAY_MAX_DAYS} días de velas horarias: la muestra es más corta de lo pedido (la caché la irá ampliando con el tiempo).`);
  } else {
    url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&period1=${Math.floor(nowS - years * 365.25 * 86400)}&period2=${nowS}`;
  }
  const json = await getJson(viaProxy(proxy.tpl, url));
  let d = parseYahooChart(json, T.seconds < 86400 ? 3600 : 86400);
  if (tf === '4H') d = resample(d, 14400, { srcStep: 3600, dropPartialLast: true });
  return { data: d, warnings };
}

// ── Twelve Data (CORS, clave gratuita) ──────────────────────────────────────
export function parseTwelve(json, intervalSec) {
  if (!json || json.status === 'error') throw new DataError(`Twelve Data: ${(json && json.message) || 'error'}`);
  const nowS = env.now() / 1000;
  const rows = [];
  for (const r of json.values || []) {
    const s = String(r.datetime);
    const t = Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10), +(s.slice(11, 13) || 0), +(s.slice(14, 16) || 0)) / 1000;
    if (t + intervalSec > nowS) continue;
    const o = +r.open, h = +r.high, l = +r.low, c = +r.close;
    if (!(c > 0)) continue;
    rows.push([t, o, Math.max(h, o, c), Math.min(l, o, c), c, +(r.volume || 0)]);
  }
  return fromRows(rows);
}

async function fetchTwelve(symbol, tf, years, apiKey, onProgress) {
  const T = TIMEFRAMES[tf];
  const from = env.now() / 1000 - years * 365.25 * 86400;
  let all = emptyCandles(0);
  let endDate = null;
  for (let page = 0; page < 12; page++) {
    let url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}&interval=${T.twelve}&outputsize=5000&timezone=UTC&order=ASC&apikey=${encodeURIComponent(apiKey)}`;
    if (endDate) url += `&end_date=${encodeURIComponent(endDate)}`;
    const json = await getJson(url);
    if (json && json.code === 429) { await env.sleep(61000); page--; continue; }  // límite por minuto del plan gratuito
    const d = parseTwelve(json, T.seconds);
    if (!d.t.length) break;
    const before = all.t.length;
    all = mergeCandles(d, all);
    if (onProgress) onProgress(Math.min(0.99, page / 6));
    if (all.t.length === before || d.t[0] <= from || (json.values || []).length < 5000) break;
    endDate = new Date((d.t[0] - 1) * 1000).toISOString().slice(0, 19).replace('T', ' ');
    await env.sleep(8000);                                                   // 8 peticiones/minuto
  }
  if (!all.t.length) throw new DataError('Twelve Data no devolvió velas');
  return trimYears(all, years);
}

// ── Stooq (CSV diario, vía proxy) ───────────────────────────────────────────
export function parseStooq(text) {
  const lines = text.trim().split(/\r?\n/);
  if (!/^date/i.test(lines[0] || '')) throw new DataError(`Stooq: ${lines[0] ? lines[0].slice(0, 80) : 'vacío'}`);
  const nowS = env.now() / 1000;
  const rows = [];
  for (const line of lines.slice(1)) {
    const [d, o, h, l, c, v] = line.split(',');
    const t = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 1000;
    if (!(+c > 0) || t + 86400 > nowS) continue;
    rows.push([t, +o, Math.max(+h, +o, +c), Math.min(+l, +o, +c), +c, +(v || 0)]);
  }
  return fromRows(rows);
}

// ── Punto de entrada ────────────────────────────────────────────────────────
export async function loadDemo(tf) {
  const { DEMO_RAW } = await import('./demo-data.js');
  let d = decodeDemo(DEMO_RAW);
  if (tf !== '1H') d = resample(d, TIMEFRAMES[tf].seconds);
  return d;
}

/**
 * Devuelve { data, source, warnings } para un activo del catálogo.
 * settings = { years, proxyUrl, usePublicProxies, twelveKey }
 * onStatus(texto) informa del progreso; nunca lanza si hay caché utilizable.
 */
export async function getOhlcv(asset, tf, settings = {}, onStatus = () => {}) {
  const T = TIMEFRAMES[tf];
  if (!T) throw new DataError(`Temporalidad no soportada: ${tf}`);
  const years = Number(settings.years) || ({ '1H': 3, '4H': 8, '1D': 15 })[tf];
  const warnings = [];

  if (asset.source === 'demo') {
    onStatus('Cargando datos de demostración…');
    const d = await loadDemo(tf);
    return { data: d, source: 'Demo embebida (simulada)', warnings: ['DATOS SIMULADOS: no representan ningún mercado real. Solo sirven para probar la plataforma.'] };
  }
  if (asset.source === 'csv') throw new DataError('Para un CSV usa el botón «Subir CSV».');

  const errors = [];
  if (asset.source === 'binance') {
    try {
      onStatus(`Descargando ${asset.symbol} de Binance…`);
      return await fetchBinance(asset.symbol, tf, years, { onProgress: (f) => onStatus(`Descargando ${asset.symbol} de Binance… ${Math.round(f * 100)} %`) });
    } catch (e) {
      errors.push(e.message);
      if (!asset.yahoo && !asset.twelve) return fallbackToCache(`binance:${asset.symbol}:${tf}`, errors, years);
      warnings.push('Binance no respondió: se usa una fuente alternativa.');
    }
  }

  // Mercados tradicionales (o respaldo de cripto): cadena de fuentes con caché acumulativa
  const ySym = asset.source === 'binance' ? asset.yahoo : asset.symbol;
  const key = `market:${asset.key === 'CUSTOM' ? asset.symbol : asset.key}:${tf}`;
  const cached = await cacheGet(key);
  const fresh = cached && cached.data.t.length && (env.now() / 1000 - cached.data.t[cached.data.t.length - 1]) < 2 * T.seconds + (tf === '1D' ? 3 * 86400 : 0) && (env.now() - cached.updated) < 3600 * 1000;
  if (fresh) return { data: trimYears(cached.data, years), source: `${cached.source} (caché)`, warnings };

  const proxies = proxyList(settings);
  const attempts = [];
  const own = proxies.find((p) => p.own);
  if (own && ySym) attempts.push({ label: `Yahoo vía ${own.name}`, run: () => fetchYahooVia(own, ySym, tf, years) });
  if (ySym && asset.source !== 'binance') attempts.push({ label: 'Yahoo · feed de GitHub (cada hora)', run: () => fetchFeed(ySym, tf) });
  if (settings.twelveKey && asset.twelve) attempts.push({ label: 'Twelve Data', run: async () => ({ data: await fetchTwelve(asset.twelve, tf, years, settings.twelveKey, (f) => onStatus(`Descargando de Twelve Data… ${Math.round(f * 100)} %`)), warnings: [] }) });
  for (const p of proxies.filter((x) => !x.own)) if (ySym) attempts.push({ label: `Yahoo vía ${p.name}`, run: () => fetchYahooVia(p, ySym, tf, years) });
  if (tf === '1D' && asset.stooq) {
    for (const p of proxies) attempts.push({ label: `Stooq vía ${p.name}`, run: async () => ({ data: trimYears(parseStooq(await getText(viaProxy(p.tpl, `https://stooq.com/q/d/l/?s=${encodeURIComponent(asset.stooq)}&i=d`))), years), warnings: [] }) });
  }
  if (!attempts.length) errors.push('No hay ninguna fuente configurada para este activo.');

  for (const a of attempts) {
    try {
      onStatus(`Descargando ${asset.name} · ${a.label}…`);
      const r = await a.run();
      if (r.data.t.length < 50) throw new DataError(`solo ${r.data.t.length} velas`);
      const merged = cached && cached.data.t.length ? mergeCandles(cached.data, r.data) : r.data;
      await cachePut(key, merged, a.label);
      return { data: trimYears(merged, years), source: a.label, warnings: [...warnings, ...r.warnings] };
    } catch (e) {
      errors.push(`${a.label}: ${e.message}`);
    }
  }
  return fallbackToCache(key, errors, years, warnings);
}

async function fallbackToCache(key, errors, years, warnings = []) {
  const cached = await cacheGet(key);
  if (cached && cached.data.t.length) {
    const last = new Date(cached.data.t[cached.data.t.length - 1] * 1000).toISOString().slice(0, 16).replace('T', ' ');
    return {
      data: trimYears(cached.data, years),
      source: `${cached.source} (caché sin conexión)`,
      warnings: [...warnings, `No se pudo actualizar (${errors.join(' · ')}). Se usan los datos guardados hasta ${last} UTC.`],
    };
  }
  throw new DataError(
    'No se pudieron descargar datos de ninguna fuente.\n· ' + errors.join('\n· ') +
    (errors.some((e) => /proxy personal|Worker/.test(e)) ? '' :
      '\n\nYahoo Finance (acciones, índices, divisas, materias primas) no deja que una web le pida datos ' +
      'directamente, y los proxies públicos gratuitos ya casi nunca funcionan. Las criptomonedas de Binance sí funcionan sin nada.') +
    '\n\nSoluciones: 1) pon la URL de tu Worker de Cloudflare en ⚙ Parámetros → Fuentes de datos → «Proxy CORS personal» ' +
    '(gratis, 3 minutos: README → «Proxy personal gratuito»), 2) añade una clave gratuita de Twelve Data, o 3) sube un CSV.',
  );
}

export { toRows };
