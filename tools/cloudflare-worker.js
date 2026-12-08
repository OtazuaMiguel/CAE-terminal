// ═════════════════════════════════════════════════════════════════════════════
// Worker PERSONAL de CAE Terminal · Cloudflare Workers (plan gratuito: 100 000 peticiones/día)
//
// Hace tres cosas:
//   1) PROXY DE DATOS (GET /?url=...): Yahoo Finance, Stooq, Twelve Data y Binance, que no permiten
//      que tu web en GitHub Pages les pida datos directamente (CORS).
//   1b) BUSCADOR UNIVERSAL (GET /search?q=...): consulta Yahoo Finance Search y devuelve una lista
//      reducida (símbolo, nombre, mercado, tipo) para el autocompletado de la web. Novedad v3.1.
//   2) PUENTE SEGURO A TRADING 212 (/t212/demo/... y /t212/live/...): la API de Trading 212 tampoco
//      admite llamadas desde una web. El Worker solo reenvía una LISTA CERRADA de rutas (cuenta,
//      cartera, órdenes, instrumentos), solo desde tus orígenes, y bloquea la cuenta REAL salvo
//      que la actives tú de forma explícita.
//
// Instalación (pasos detallados en el README):
//   1. https://dash.cloudflare.com → Workers & Pages → Create → Worker → Deploy → Edit code →
//      borra todo, pega ESTE archivo → Deploy.
//   2. Settings → Variables and Secrets (todas opcionales salvo ALLOWED_ORIGINS para Trading 212):
//        ALLOWED_ORIGINS   (Text)   https://TU-USUARIO.github.io       ← tu web, sin barra final
//        ACCESS_TOKEN      (Secret) una contraseña larga inventada por ti (recomendado SIEMPRE)
//        T212_DEMO_KEY     (Secret) } Opción MÁS SEGURA: las claves de Trading 212 viven aquí y
//        T212_DEMO_SECRET  (Secret) } nunca en el navegador. Entonces ACCESS_TOKEN es obligatorio.
//        ALLOW_LIVE        (Text)   true  ← solo cuando quieras operar con DINERO REAL
//        T212_LIVE_KEY / T212_LIVE_SECRET (Secret) si guardas aquí también las claves reales.
//   3. Copia la URL (https://cae-proxy.TU-USUARIO.workers.dev) en CAE Terminal.
// ═════════════════════════════════════════════════════════════════════════════

// Orígenes por defecto si no defines la variable ALLOWED_ORIGINS (separados por comas).
const DEFAULT_ORIGINS = ['https://TU-USUARIO.github.io', 'http://localhost:8000', 'http://127.0.0.1:8000'];

// Proxy de datos: solo estos servidores (nunca cualquier web)
const DATA_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com', 'stooq.com', 'api.twelvedata.com', 'data-api.binance.vision', 'api.binance.com'];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const T212_HOSTS = { demo: 'https://demo.trading212.com/api/v0/', live: 'https://live.trading212.com/api/v0/' };
// Rutas permitidas de Trading 212: [método, expresión]
const T212_ROUTES = [
  ['GET', /^equity\/account\/(cash|info|summary)$/],
  ['GET', /^equity\/(portfolio|positions)$/],
  ['GET', /^equity\/portfolio\/[A-Za-z0-9_.-]{1,40}$/],
  ['GET', /^equity\/orders$/],
  ['GET', /^equity\/orders\/\d{1,20}$/],
  ['GET', /^equity\/metadata\/(instruments|exchanges)$/],
  ['GET', /^equity\/history\/orders$/],
  ['POST', /^equity\/orders\/(market|limit|stop|stop_limit)$/],
  ['DELETE', /^equity\/orders\/\d{1,20}$/],
];
const ORDER_FIELDS = new Set(['ticker', 'quantity', 'stopPrice', 'limitPrice', 'timeValidity', 'extendedHours']);

function origins(env) {
  const v = (env && env.ALLOWED_ORIGINS) || '';
  return v ? v.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean) : DEFAULT_ORIGINS;
}
const placeholder = (list) => list.some((o) => o.includes('TU-USUARIO'));

function safeEqual(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || !b || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function corsHeaders(origin, ok) {
  return {
    'Access-Control-Allow-Origin': ok ? origin : 'null',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-CAE-Token',
    'Access-Control-Expose-Headers': 'x-ratelimit-limit, x-ratelimit-period, x-ratelimit-remaining, x-ratelimit-reset, x-ratelimit-used',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
const json = (obj, status, cors) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const list = origins(env);
    const isT212 = url.pathname.startsWith('/t212/');
    // Datos: con el marcador TU-USUARIO sin cambiar se admite cualquier origen (compatibilidad).
    // Trading 212: SIEMPRE exige que tu origen esté configurado.
    const originOk = list.includes(origin) || (!isT212 && placeholder(list));
    const cors = corsHeaders(origin || '*', originOk);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!originOk) {
      return json({ error: isT212 && placeholder(list)
        ? 'Configura ALLOWED_ORIGINS en el Worker (tu https://TU-USUARIO.github.io) para usar Trading 212.'
        : 'Origen no permitido' }, 403, cors);
    }
    if (url.pathname === '/search' || url.pathname === '/search/') return search(request, url, cors);
    return isT212 ? t212(request, env, url, cors) : dataProxy(request, url, cors);
  },
};

// Buscador: /search?q=nvidia → { quotes: [{ symbol, shortname, longname, exchange, exchDisp, quoteType, typeDisp }] }
const SEARCH_TYPES = new Set(['EQUITY', 'ETF', 'INDEX', 'CURRENCY', 'CRYPTOCURRENCY', 'FUTURE', 'MUTUALFUND']);
async function search(request, url, cors) {
  if (request.method !== 'GET') return new Response('Solo GET', { status: 405, headers: cors });
  const q = (url.searchParams.get('q') || '').trim();
  if (!q || q.length > 64 || /[\u0000-\u001f]/.test(q)) return json({ error: 'Parámetro q vacío o demasiado largo (máx. 64)' }, 400, cors);
  const target = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=12&newsCount=0&listsCount=0&enableFuzzyQuery=true`;
  const cache = caches.default;
  const cacheKey = new Request(`https://cae-search.local/?q=${encodeURIComponent(q.toLowerCase())}`, { method: 'GET' });
  let body = null;
  const hit = await cache.match(cacheKey);
  if (hit) body = await hit.text();
  else {
    let upstream;
    for (const host of ['query1', 'query2']) {
      upstream = await fetch(target.replace('query1', host), { headers: { 'User-Agent': UA, Accept: 'application/json' } });
      if (upstream.ok) break;
    }
    if (!upstream.ok) return json({ error: `Yahoo respondió HTTP ${upstream.status}` }, 502, cors);
    let js;
    try { js = await upstream.json(); } catch { return json({ error: 'Respuesta de Yahoo no válida' }, 502, cors); }
    const quotes = (Array.isArray(js.quotes) ? js.quotes : [])
      .filter((x) => x && x.symbol && SEARCH_TYPES.has(String(x.quoteType || '').toUpperCase()))
      .slice(0, 12)
      .map((x) => ({ symbol: x.symbol, shortname: x.shortname || null, longname: x.longname || null, exchange: x.exchange || null, exchDisp: x.exchDisp || null, quoteType: x.quoteType, typeDisp: x.typeDisp || null }));
    body = JSON.stringify({ quotes });
    await cache.put(cacheKey, new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' } }));
  }
  return new Response(body, { status: 200, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=600' } });
}

async function dataProxy(request, url, cors) {
  if (request.method !== 'GET') return new Response('Solo GET', { status: 405, headers: cors });
  let target;
  try { target = new URL(url.searchParams.get('url')); } catch { return new Response('Falta ?url=', { status: 400, headers: cors }); }
  if (target.protocol !== 'https:' || !DATA_HOSTS.includes(target.hostname)) return new Response('Destino no permitido', { status: 403, headers: cors });
  // Caché de borde de 5 minutos para no repetir descargas idénticas
  const cache = caches.default;
  const cacheKey = new Request(target.toString(), { method: 'GET' });
  let res = await cache.match(cacheKey);
  if (!res) {
    const upstream = await fetch(target.toString(), {
      headers: { 'User-Agent': UA, Accept: 'application/json,text/csv,*/*' },
      cf: { cacheTtl: 300, cacheEverything: true },
    });
    res = new Response(upstream.body, upstream);
    res.headers.set('Cache-Control', 'public, max-age=300');
    if (upstream.ok) await cache.put(cacheKey, res.clone());
  }
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
  return out;
}

async function t212(request, env, url, cors) {
  const m = url.pathname.match(/^\/t212\/(demo|live)\/(.+)$/);
  if (!m) return json({ error: 'Ruta no válida: /t212/demo/... o /t212/live/...' }, 404, cors);
  const which = m[1];
  const path = m[2];
  const method = request.method;
  if (!T212_ROUTES.some(([mm, re]) => mm === method && re.test(path))) return json({ error: `Ruta no permitida por el Worker: ${method} ${path}` }, 403, cors);
  if (which === 'live' && String(env.ALLOW_LIVE || '').toLowerCase() !== 'true') {
    return json({ error: 'La cuenta REAL está bloqueada en el Worker. Añade la variable ALLOW_LIVE = true cuando estés listo.' }, 403, cors);
  }
  const KEY = which === 'live' ? env.T212_LIVE_KEY : env.T212_DEMO_KEY;
  const SECRET = which === 'live' ? env.T212_LIVE_SECRET : env.T212_DEMO_SECRET;
  const token = request.headers.get('X-CAE-Token');
  if (KEY && !env.ACCESS_TOKEN) return json({ error: 'Has guardado claves en el Worker: define también ACCESS_TOKEN (secreto) para que nadie más pueda usarlas.' }, 500, cors);
  if (env.ACCESS_TOKEN && !safeEqual(token, env.ACCESS_TOKEN)) return json({ error: 'Token de acceso del Worker incorrecto o ausente (X-CAE-Token).' }, 401, cors);
  let auth;
  if (KEY) auth = SECRET ? 'Basic ' + btoa(`${KEY}:${SECRET}`) : KEY;
  else auth = request.headers.get('Authorization');
  if (!auth) return json({ error: 'Faltan las credenciales de Trading 212 (ni en el navegador ni como secretos del Worker).' }, 401, cors);

  let body;
  if (method === 'POST') {
    const txt = await request.text();
    if (txt.length > 2000) return json({ error: 'Cuerpo demasiado grande' }, 413, cors);
    let obj;
    try { obj = JSON.parse(txt); } catch { return json({ error: 'JSON no válido' }, 400, cors); }
    if (!obj || typeof obj !== 'object' || Object.keys(obj).some((k) => !ORDER_FIELDS.has(k))) return json({ error: 'Campos de orden no permitidos' }, 400, cors);
    body = JSON.stringify(obj);
  }
  const target = T212_HOSTS[which] + path + (method === 'GET' ? url.search : '');
  const upstream = await fetch(target, {
    method,
    headers: { Authorization: auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body,
  });
  const out = new Response(upstream.body, { status: upstream.status, headers: { 'Content-Type': upstream.headers.get('Content-Type') || 'application/json', 'Cache-Control': 'no-store' } });
  for (const h of ['x-ratelimit-limit', 'x-ratelimit-period', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'x-ratelimit-used']) {
    const v = upstream.headers.get(h);
    if (v) out.headers.set(h, v);
  }
  for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
  return out;
}
