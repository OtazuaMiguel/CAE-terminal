// ═════════════════════════════════════════════════════════════════════════════
// Proxy CORS PERSONAL para CAE Terminal · Cloudflare Workers (plan gratuito: 100 000 peticiones/día)
//
// Por qué: Yahoo Finance y Stooq no permiten que una web (como tu GitHub Pages) les pida
// datos directamente (CORS). Los proxies públicos gratuitos se caen o limitan. Con este
// Worker tienes uno propio, gratis y solo para tus dominios.
//
// Instalación (5 minutos, sin instalar nada):
//   1. https://dash.cloudflare.com → crea una cuenta gratuita → Workers & Pages → Create → Worker.
//   2. Ponle nombre (p. ej. cae-proxy) → Deploy → Edit code → borra todo y pega ESTE archivo → Deploy.
//   3. Copia la URL (https://cae-proxy.TU-USUARIO.workers.dev) y pégala en CAE Terminal:
//      ⚙ Parámetros → Fuentes de datos → Proxy CORS personal.
//   4. (Recomendado) Cambia ALLOWED_ORIGINS por la dirección de tu web.
// ═════════════════════════════════════════════════════════════════════════════

// Orígenes que pueden usar el proxy. Pon aquí tu GitHub Pages (sin barra final).
const ALLOWED_ORIGINS = [
  'https://TU-USUARIO.github.io',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
];

// Solo se reenvían peticiones a estos servidores de datos (nunca a cualquier web)
const ALLOWED_HOSTS = [
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  'stooq.com',
  'api.twelvedata.com',
  'data-api.binance.vision',
  'api.binance.com',
];

export default {
  async fetch(request) {
    const origin = request.headers.get('Origin') || '';
    const allowOrigin = ALLOWED_ORIGINS.includes(origin) || ALLOWED_ORIGINS.some((o) => o.includes('TU-USUARIO')) ? (origin || '*') : null;
    const cors = {
      'Access-Control-Allow-Origin': allowOrigin || 'null',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return new Response('Solo GET', { status: 405, headers: cors });
    if (!allowOrigin) return new Response('Origen no permitido', { status: 403, headers: cors });

    const target = new URL(request.url).searchParams.get('url');
    let url;
    try { url = new URL(target); } catch { return new Response('Falta ?url=', { status: 400, headers: cors }); }
    if (url.protocol !== 'https:' || !ALLOWED_HOSTS.includes(url.hostname)) {
      return new Response('Destino no permitido', { status: 403, headers: cors });
    }

    // Caché de borde de 5 minutos para no repetir descargas idénticas
    const cache = caches.default;
    const cacheKey = new Request(url.toString(), { method: 'GET' });
    let res = await cache.match(cacheKey);
    if (!res) {
      const upstream = await fetch(url.toString(), {
        headers: { 'User-Agent': 'Mozilla/5.0 (CAE Terminal personal proxy)', Accept: 'application/json,text/csv,*/*' },
        cf: { cacheTtl: 300, cacheEverything: true },
      });
      res = new Response(upstream.body, upstream);
      res.headers.set('Cache-Control', 'public, max-age=300');
      if (upstream.ok) await cache.put(cacheKey, res.clone());
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
};
