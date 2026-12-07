// ═════════════════════════════════════════════════════════════════════════════
// Cliente de la API pública de Trading 212 (v0 · cuentas Invest y Stocks ISA).
//
// Hechos de la API que condicionan el diseño (documentación oficial, dic. 2026):
//   · Base: https://demo.trading212.com/api/v0 (práctica) · https://live.trading212.com/api/v0 (real).
//   · Autenticación: cabecera Authorization «Basic base64(API_KEY:API_SECRET)»
//     (las claves antiguas sin secreto se envían tal cual).
//   · Solo cuentas Invest / ISA: SOLO LARGOS, sin apalancamiento. Los CFD NO se pueden operar por API.
//   · En la cuenta REAL solo se aceptan órdenes A MERCADO. Stop/limit solo en Demo.
//   · Cantidad positiva = compra, negativa = venta. No se puede ordenar por importe.
//   · Límites por endpoint (p. ej. órdenes pendientes 1/5 s, instrumentos 1/30-50 s, mercado 50/min).
//   · La API NO es idempotente: repetir una petición puede duplicar la orden (por eso CAE nunca
//     reintenta un POST de orden y registra cada señal enviada).
//   · Sin CORS: el navegador no puede llamarla directamente → se pasa por tu Cloudflare Worker.
// ═════════════════════════════════════════════════════════════════════════════

export const T212_HOSTS = { demo: 'https://demo.trading212.com/api/v0', live: 'https://live.trading212.com/api/v0' };

// Intervalo mínimo entre peticiones del mismo tipo (ms), algo más conservador que los límites oficiales
const LIMITS = [
  ['GET', /^equity\/account\/cash$/, 2100], ['GET', /^equity\/account\/info$/, 30500], ['GET', /^equity\/account\/summary$/, 5100],
  ['GET', /^equity\/portfolio$/, 5100], ['GET', /^equity\/positions$/, 1100], ['GET', /^equity\/portfolio\/.+$/, 1100],
  ['GET', /^equity\/orders$/, 5100], ['GET', /^equity\/orders\/\d+$/, 1100],
  ['POST', /^equity\/orders\/market$/, 1300], ['POST', /^equity\/orders\/(limit|stop|stop_limit)$/, 2100],
  ['DELETE', /^equity\/orders\/\d+$/, 1300],
  ['GET', /^equity\/metadata\/instruments$/, 50500], ['GET', /^equity\/metadata\/exchanges$/, 30500],
  ['GET', /^equity\/history\/orders/, 10500],
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class T212Error extends Error {
  constructor(message, status = 0, body = null) { super(message); this.status = status; this.body = body; }
}

function errorText(status, body) {
  const known = {
    401: 'Credenciales rechazadas (401): revisa la API key y el secreto, y que sean del entorno correcto (Demo ≠ Real).',
    403: 'Permiso denegado (403): la clave no tiene el permiso necesario (p. ej. «Orders execute»), la IP no está autorizada o el Worker bloquea la petición.',
    404: 'No encontrado (404).',
    408: 'Tiempo de espera agotado en Trading 212 (408).',
    429: 'Demasiadas peticiones (429): límite de la API alcanzado.',
  };
  let detail = '';
  if (body && typeof body === 'object') detail = body.clarification || body.errorMessage || body.message || body.code || body.type || '';
  else if (typeof body === 'string') detail = body.slice(0, 200);
  return `${known[status] || `Error HTTP ${status}`}${detail ? ` · ${detail}` : ''}`;
}

/**
 * Cliente real, a través del Worker: {workerUrl}/t212/{demo|live}/{ruta}
 * auth: { key, secret } (claves en el navegador) o null (claves guardadas como secretos del Worker)
 */
export class T212Client {
  constructor({ workerUrl, env = 'demo', auth = null, token = '', fetchImpl = null }) {
    if (!/^https:\/\//.test(workerUrl || '') && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(workerUrl || '')) {
      throw new T212Error('Falta la URL de tu Cloudflare Worker (https://...). Trading 212 no admite llamadas directas desde una web (CORS).');
    }
    if (!T212_HOSTS[env]) throw new T212Error('Entorno no válido (demo | live)');
    this.base = workerUrl.replace(/\/+$/, '') + `/t212/${env}/`;
    this.env = env;
    this.auth = auth;
    this.token = token;
    this.fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    this.next = new Map();
    this.kind = 'real';
  }

  authHeader() {
    if (!this.auth || !this.auth.key) return null;
    return this.auth.secret ? 'Basic ' + btoa(`${this.auth.key}:${this.auth.secret}`) : this.auth.key;
  }

  async throttle(method, path) {
    const rule = LIMITS.find(([m, re]) => m === method && re.test(path));
    const key = rule ? `${method} ${rule[1]}` : 'otros';
    const gap = rule ? rule[2] : 1100;
    const now = Date.now();
    const at = Math.max(now, this.next.get(key) || 0);
    this.next.set(key, at + gap);
    if (at > now) await sleep(at - now);
  }

  async request(method, path, body = undefined, { retry429 = method === 'GET' } = {}) {
    path = path.replace(/^\/+/, '');
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.throttle(method, path);
      const headers = { Accept: 'application/json' };
      const ah = this.authHeader();
      if (ah) headers.Authorization = ah;
      if (this.token) headers['X-CAE-Token'] = this.token;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      let res;
      try {
        res = await this.fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
      } catch (e) {
        throw new T212Error(`No se pudo contactar con el Worker (${e.message}). ¿URL correcta y desplegado?`);
      }
      const txt = await res.text();
      let data = null;
      try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
      if (res.status === 429 && retry429 && attempt < 2) {
        const reset = Number(res.headers.get('x-ratelimit-reset'));
        const wait = reset > 1e9 ? reset * 1000 - Date.now() : 5000;
        await sleep(Math.min(Math.max(wait, 1000), 60000));
        continue;
      }
      if (!res.ok) throw new T212Error(errorText(res.status, data), res.status, data);
      return data;
    }
    throw new T212Error('Límite de peticiones de Trading 212 alcanzado repetidamente.', 429);
  }

  // ── Cuenta y cartera (con alternativa a los endpoints nuevos si los antiguos desaparecen) ──
  async accountInfo() {
    try { return await this.request('GET', 'equity/account/info'); } catch (e) { if (e.status === 404) return null; throw e; }
  }
  async cash() {
    try { return normCash(await this.request('GET', 'equity/account/cash')); } catch (e) {
      if (e.status !== 404) throw e;
      return normCash(await this.request('GET', 'equity/account/summary'));
    }
  }
  async positions() {
    try { return (await this.request('GET', 'equity/portfolio')).map(normPosition); } catch (e) {
      if (e.status !== 404) throw e;
      return (await this.request('GET', 'equity/positions')).map(normPosition);
    }
  }
  async orders() { return (await this.request('GET', 'equity/orders')).map(normOrder); }
  async order(id) { return normOrder(await this.request('GET', `equity/orders/${id}`)); }
  async instruments() { return this.request('GET', 'equity/metadata/instruments'); }
  /** Últimas órdenes (ejecutadas, canceladas o rechazadas), las más recientes primero. */
  async history(limit = 20) {
    const r = await this.request('GET', `equity/history/orders?limit=${Math.min(50, Math.max(1, limit))}`);
    const items = Array.isArray(r) ? r : (r && r.items) || [];
    return items.map((x) => normOrder(x.order ? { ...x.order, ...(x.fill ? { filledValue: x.fill.price * x.fill.quantity, fillPrice: x.fill.price, fillTime: x.fill.filledAt } : {}) } : x));
  }

  // ── Órdenes (nunca se reintentan: la API no es idempotente) ──
  async marketOrder(ticker, quantity) {
    return normOrder(await this.request('POST', 'equity/orders/market', { ticker, quantity }, { retry429: false }));
  }
  async stopOrder(ticker, quantity, stopPrice, timeValidity = 'GOOD_TILL_CANCEL') {
    if (this.env === 'live') throw new T212Error('En la cuenta real la API de Trading 212 solo acepta órdenes a mercado: el stop lo vigila CAE (stop virtual).');
    try {
      return normOrder(await this.request('POST', 'equity/orders/stop', { ticker, quantity, stopPrice, timeValidity }, { retry429: false }));
    } catch (e) {
      // Algunas versiones de la especificación usan «GTC» en lugar de «GOOD_TILL_CANCEL»
      if (e.status === 400 && timeValidity === 'GOOD_TILL_CANCEL' && /timeValidity|validity/i.test(JSON.stringify(e.body || ''))) {
        return this.stopOrder(ticker, quantity, stopPrice, 'GTC');
      }
      throw e;
    }
  }
  async cancelOrder(id) { return this.request('DELETE', `equity/orders/${id}`, undefined, { retry429: false }); }
  hintPrice() { /* solo lo usa el bróker simulado */ }
}

// ── Normalizadores (toleran los nombres de campos de las dos versiones de la API) ──
export function normCash(x) {
  if (!x) return null;
  if ('free' in x || 'total' in x) {
    return { free: x.free ?? 0, total: x.total ?? 0, invested: x.invested ?? 0, ppl: x.ppl ?? 0, blocked: x.blocked ?? 0, result: x.result ?? 0 };
  }
  const cash = x.cash || {};
  const inv = x.investments || {};
  return {
    free: cash.availableToTrade ?? cash.free ?? 0, total: x.totalValue ?? x.total ?? 0,
    invested: inv.currentValue ?? inv.totalCost ?? 0, ppl: inv.unrealizedProfitLoss ?? 0, blocked: cash.reservedForOrders ?? 0, result: inv.realizedProfitLoss ?? 0,
  };
}
export function normPosition(x) {
  const ticker = x.ticker || (x.instrument && x.instrument.ticker);
  return {
    ticker, quantity: Number(x.quantity ?? 0),
    averagePrice: Number(x.averagePrice ?? x.averagePricePaid ?? 0), currentPrice: Number(x.currentPrice ?? 0),
    ppl: Number(x.ppl ?? (x.walletImpact && x.walletImpact.unrealizedProfitLoss) ?? 0),
    maxSell: x.maxSell ?? null,
  };
}
export function normOrder(x) {
  if (!x) return x;
  return {
    id: x.id, ticker: x.ticker || (x.instrument && x.instrument.ticker), type: x.type, status: x.status,
    quantity: x.quantity, filledQuantity: x.filledQuantity ?? 0, stopPrice: x.stopPrice ?? null, limitPrice: x.limitPrice ?? null,
    filledValue: x.filledValue ?? null, creationTime: x.creationTime || x.createdAt || x.dateCreated || null,
    fillPrice: x.fillPrice ?? x.filledPrice ?? null,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// Bróker SIMULADO en el navegador («Simulación local»): misma interfaz, sin red y sin claves.
// Sirve para el primer ensayo completo (señal → orden → stop → gestión → kill switch) sin
// riesgo y para las pruebas automáticas. Las órdenes a mercado se llenan al último precio de
// cierre que conoce CAE; los stops saltan cuando ese precio los cruza.
// ═════════════════════════════════════════════════════════════════════════════
const PAPER_KEY = 'cae-t212-paper-v1';
export const PAPER_INSTRUMENTS = [
  ['AAPL_US_EQ', 'AAPL', 'Apple', 'USD', 'STOCK'], ['MSFT_US_EQ', 'MSFT', 'Microsoft', 'USD', 'STOCK'],
  ['NVDA_US_EQ', 'NVDA', 'NVIDIA', 'USD', 'STOCK'], ['AMZN_US_EQ', 'AMZN', 'Amazon', 'USD', 'STOCK'],
  ['GOOGL_US_EQ', 'GOOGL', 'Alphabet (Class A)', 'USD', 'STOCK'], ['META_US_EQ', 'META', 'Meta Platforms', 'USD', 'STOCK'],
  ['TSLA_US_EQ', 'TSLA', 'Tesla', 'USD', 'STOCK'], ['SPY_US_EQ', 'SPY', 'SPDR S&P 500 ETF', 'USD', 'ETF'],
  ['QQQ_US_EQ', 'QQQ', 'Invesco QQQ', 'USD', 'ETF'], ['DEMO_EQ', 'DEMO', 'Activo demo (simulado)', 'EUR', 'STOCK'],
].map(([ticker, shortName, name, currencyCode, type]) => ({ ticker, shortName, name, currencyCode, type, minTradeQuantity: 0.01, maxOpenQuantity: 100000, isin: '' }));

export class PaperBroker {
  constructor({ storage = globalThis.localStorage, startCash = 10000, currency = 'EUR' } = {}) {
    this.env = 'paper';
    this.kind = 'paper';
    this.storage = storage;
    this.prices = {};
    const saved = storage && storage.getItem(PAPER_KEY);
    this.s = saved ? JSON.parse(saved) : { cash: startCash, currency, positions: {}, orders: [], nextId: 1000, fills: [] };
  }
  save() {
    if (this.s.done && this.s.done.length > 100) this.s.done = this.s.done.slice(-100);
    if (this.s.fills && this.s.fills.length > 200) this.s.fills = this.s.fills.slice(-200);
    if (this.storage) this.storage.setItem(PAPER_KEY, JSON.stringify(this.s));
  }
  reset(startCash = 10000) { this.s = { cash: startCash, currency: this.s.currency, positions: {}, orders: [], nextId: 1000, fills: [] }; this.save(); }
  hintPrice(ticker, price) { if (price > 0) { this.prices[ticker] = price; this.checkStops(ticker); } }
  px(ticker) {
    const p = this.prices[ticker];
    if (!(p > 0)) throw new T212Error(`Simulación: no hay precio de referencia para ${ticker} (ejecuta antes un análisis de ese activo).`, 400);
    return p;
  }
  fill(ticker, qty, price, why) {
    const pos = this.s.positions[ticker] || { quantity: 0, averagePrice: 0 };
    if (qty > 0) {
      const cost = qty * price;
      if (cost > this.s.cash + 1e-9) throw new T212Error('Simulación: efectivo insuficiente para la compra.', 400, { code: 'InsufficientFreeForStocksBuy' });
      pos.averagePrice = (pos.averagePrice * pos.quantity + cost) / (pos.quantity + qty);
      pos.quantity += qty;
      this.s.cash -= cost;
    } else {
      const q = -qty;
      if (q > pos.quantity + 1e-9) throw new T212Error('Simulación: no puedes vender más de lo que tienes.', 400, { code: 'SellingEquityNotOwned' });
      pos.quantity -= q;
      this.s.cash += q * price;
    }
    if (pos.quantity <= 1e-9) delete this.s.positions[ticker]; else this.s.positions[ticker] = pos;
    this.s.fills.push({ t: Date.now(), ticker, qty, price, why });
  }
  reserved(ticker) {
    return this.s.orders.filter((o) => o.ticker === ticker && o.status === 'NEW' && o.quantity < 0).reduce((s, o) => s - o.quantity, 0);
  }
  checkStops(ticker) {
    const p = this.prices[ticker];
    for (const o of this.s.orders) {
      if (o.ticker !== ticker || o.status !== 'NEW' || o.type !== 'STOP') continue;
      const hit = o.quantity < 0 ? p <= o.stopPrice : p >= o.stopPrice;
      if (hit) {
        o.status = 'FILLED';
        o.filledQuantity = o.quantity;
        o.fillPrice = Math.min(p, o.stopPrice);
        this.fill(ticker, o.quantity, o.fillPrice, 'stop');
        (this.s.done = this.s.done || []).push({ ...o });
      }
    }
    this.s.orders = this.s.orders.filter((o) => o.status === 'NEW');
    this.save();
  }
  async request(method, path, body) {
    path = path.replace(/^\/+/, '');
    if (method === 'GET' && path === 'equity/account/info') return { id: 1, currencyCode: this.s.currency };
    if (method === 'GET' && path === 'equity/account/cash') {
      const inv = Object.entries(this.s.positions).reduce((s, [k, p]) => s + p.quantity * (this.prices[k] || p.averagePrice), 0);
      return { free: this.s.cash, total: this.s.cash + inv, invested: inv, ppl: 0, blocked: 0, result: 0, pieCash: 0 };
    }
    if (method === 'GET' && path === 'equity/portfolio') {
      return Object.entries(this.s.positions).map(([ticker, p]) => ({ ticker, quantity: p.quantity, averagePrice: p.averagePrice, currentPrice: this.prices[ticker] || p.averagePrice, ppl: (this.prices[ticker] ? (this.prices[ticker] - p.averagePrice) * p.quantity : 0), maxSell: p.quantity - this.reserved(ticker) }));
    }
    if (method === 'GET' && path === 'equity/orders') return this.s.orders.filter((o) => o.status === 'NEW');
    if (method === 'GET' && /^equity\/orders\/\d+$/.test(path)) {
      const id = Number(path.split('/').pop());
      const o = this.s.orders.find((x) => x.id === id) || (this.s.done || []).find((x) => x.id === id);
      if (!o) throw new T212Error('Orden no encontrada', 404);
      return o;
    }
    if (method === 'GET' && path === 'equity/metadata/instruments') return PAPER_INSTRUMENTS;
    if (method === 'GET' && path.startsWith('equity/history/orders')) return { items: (this.s.done || []).slice(-20).reverse(), nextPagePath: null };
    if (method === 'POST' && path === 'equity/orders/market') {
      const { ticker, quantity } = body;
      if (!quantity) throw new T212Error('Cantidad 0', 400);
      if (quantity < 0) {
        const pos = this.s.positions[ticker];
        if (!pos || -quantity > pos.quantity - this.reserved(ticker) + 1e-9) throw new T212Error('Simulación: las acciones están reservadas por otra orden o no las tienes.', 400, { code: 'SellingEquityNotOwned' });
      }
      const price = this.px(ticker);
      this.fill(ticker, quantity, price, 'market');
      const o = { id: this.s.nextId++, ticker, type: 'MARKET', status: 'FILLED', quantity, filledQuantity: quantity, filledValue: Math.abs(quantity) * price, fillPrice: price, creationTime: new Date().toISOString() };
      (this.s.done = this.s.done || []).push(o);
      this.save();
      return o;
    }
    if (method === 'POST' && path === 'equity/orders/stop') {
      const { ticker, quantity, stopPrice } = body;
      const pos = this.s.positions[ticker];
      if (quantity < 0 && (!pos || -quantity > pos.quantity - this.reserved(ticker) + 1e-9)) throw new T212Error('Simulación: stop por más acciones de las disponibles.', 400, { code: 'SellingEquityNotOwned' });
      const o = { id: this.s.nextId++, ticker, type: 'STOP', status: 'NEW', quantity, stopPrice, filledQuantity: 0, creationTime: new Date().toISOString() };
      this.s.orders.push(o);
      this.save();
      if (this.prices[ticker]) this.checkStops(ticker);
      return o;
    }
    if (method === 'DELETE' && /^equity\/orders\/\d+$/.test(path)) {
      const id = Number(path.split('/').pop());
      const o = this.s.orders.find((x) => x.id === id);
      if (!o) throw new T212Error('Orden no encontrada o ya ejecutada', 404);
      o.status = 'CANCELLED';
      (this.s.done = this.s.done || []).push({ ...o });
      this.s.orders = this.s.orders.filter((x) => x.status === 'NEW');
      this.save();
      return null;
    }
    throw new T212Error(`Simulación: ${method} ${path} no implementado`, 404);
  }
}
// La simulación reutiliza los métodos de alto nivel del cliente real
for (const m of ['accountInfo', 'cash', 'positions', 'orders', 'order', 'instruments', 'history', 'marketOrder', 'cancelOrder']) {
  PaperBroker.prototype[m] = T212Client.prototype[m];
}
PaperBroker.prototype.stopOrder = async function stopOrder(ticker, quantity, stopPrice) {
  return normOrder(await this.request('POST', 'equity/orders/stop', { ticker, quantity, stopPrice, timeValidity: 'GOOD_TILL_CANCEL' }));
};

// ═════════════════════════════════════════════════════════════════════════════
// Mapeo de tickers: símbolo de análisis (Yahoo) → ticker de Trading 212 (p. ej. AAPL → AAPL_US_EQ)
// ═════════════════════════════════════════════════════════════════════════════
const SUFFIX_CCY = {
  '': 'USD', L: 'GBX', DE: 'EUR', F: 'EUR', PA: 'EUR', MC: 'EUR', AS: 'EUR', MI: 'EUR', BR: 'EUR', LS: 'EUR', VI: 'EUR',
  HE: 'EUR', IR: 'EUR', SW: 'CHF', TO: 'CAD', ST: 'SEK', CO: 'DKK', OL: 'NOK',
};

/** Devuelve hasta 6 instrumentos candidatos, el mejor primero. [] si el activo no es una acción/ETF. */
export function suggestTickers(asset, instruments) {
  if (!asset || !instruments || !instruments.length) return [];
  if (asset.key === 'DEMO') return instruments.filter((x) => x.ticker === 'DEMO_EQ');
  if (asset.cls !== 'stock') return [];
  const sym = String(asset.symbol || asset.key || '').toUpperCase();
  const m = sym.match(/^([A-Z0-9\-&]+?)(?:\.([A-Z]{1,2}))?$/);
  if (!m) return [];
  const base = m[1].replace('-', '.');
  const suffix = m[2] || '';
  const ccy = SUFFIX_CCY[suffix] || null;
  const scored = [];
  for (const x of instruments) {
    const sn = String(x.shortName ?? x.shortname ?? '').toUpperCase();
    const tk = String(x.ticker || '').toUpperCase();
    const ok = ['STOCK', 'ETF'].includes(String(x.type || 'STOCK').toUpperCase());
    if (!ok) continue;
    let s = 0;
    if (!suffix && tk === `${base}_US_EQ`) s = 100;
    else if (sn === base && ccy && x.currencyCode === ccy) s = 80;
    else if (sn === base) s = 50;
    else if (tk.startsWith(`${base}_`) || tk.startsWith(base) && tk.endsWith('_EQ') && tk.length <= base.length + 5) s = 30;
    if (s) scored.push({ ...x, score: s });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 6);
}

/** Decimales de cantidad a partir de la cantidad mínima (0.01 → 2; 1 → 0). */
export function qtyDecimals(minTradeQuantity) {
  const m = Number(minTradeQuantity) || 1;
  if (m >= 1) return 0;
  return Math.min(6, Math.max(0, Math.ceil(-Math.log10(m) - 1e-9)));
}
const floorTo = (x, d) => Math.floor(x * 10 ** d + 1e-9) / 10 ** d;

/** Precio de stop redondeado al tick habitual (0.01 si ≥ 1; 0.0001 si < 1). Hacia el lado conservador. */
export function roundStop(price, dir = 1) {
  const step = price >= 1 ? 0.01 : 0.0001;
  const k = price / step;
  return Number(((dir === 1 ? Math.floor(k + 1e-9) : Math.ceil(k - 1e-9)) * step).toFixed(step === 0.01 ? 2 : 4));
}

/**
 * Tamaño de la orden (solo largos). fx = unidades de divisa de la cuenta por 1 unidad de la divisa
 * del instrumento (GBX = peniques: se divide entre 100).
 */
export function sizeOrder({ entry, stop, fx, instrCcy, equity, free, riskPct, maxPosPct, minQty, maxQty, decimals }) {
  const k = (instrCcy === 'GBX' ? 0.01 : 1) * fx;
  if (!(entry > 0) || !(k > 0)) return { qty: 0, reason: 'Falta el precio o el tipo de cambio' };
  const riskUnit = (entry - stop) * k;
  if (!(riskUnit > 0)) return { qty: 0, reason: 'El stop debe estar por debajo de la entrada (solo largos)' };
  const priceAcc = entry * k;
  const qRisk = equity * riskPct / 100 / riskUnit;
  const qCap = equity * maxPosPct / 100 / priceAcc;
  const qCash = free * 0.98 / priceAcc;
  let qty = Math.min(qRisk, qCap, qCash, maxQty || Infinity);
  const limit = qty === qRisk ? 'riesgo' : qty === qCap ? 'tamaño máximo por posición' : qty === qCash ? 'efectivo disponible' : 'máximo del instrumento';
  qty = floorTo(qty, decimals);
  if (qty < (minQty || 0) || qty <= 0) return { qty: 0, reason: `La cantidad (${qty}) es menor que el mínimo del instrumento (${minQty}) · límite: ${limit}` };
  return { qty, limit, valueAcc: qty * priceAcc, riskAcc: qty * riskUnit, riskPctReal: qty * riskUnit / equity * 100 };
}

// ── Caché de instrumentos (24 h) en IndexedDB, con alternativa en memoria ──
let memInstr = null;
function idb() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(new Error('sin IndexedDB')); return; }
    const r = indexedDB.open('cae-t212', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function kvGet(k) {
  try { const db = await idb(); return await new Promise((res) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(null); }); }
  catch { return memInstr && memInstr[k]; }
}
async function kvPut(k, v) {
  try { const db = await idb(); await new Promise((res) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = res; tx.onerror = res; }); }
  catch { memInstr = { ...(memInstr || {}), [k]: v }; }
}
export async function getInstruments(client, { force = false } = {}) {
  const k = `instruments:${client.env}`;
  const c = await kvGet(k);
  if (c && !force && Date.now() - c.at < 24 * 3600 * 1000) return c.list;
  const list = await client.instruments();
  const slim = list.map((x) => ({ ticker: x.ticker, shortName: x.shortName ?? x.shortname, name: x.name, currencyCode: x.currencyCode, type: x.type, minTradeQuantity: x.minTradeQuantity, maxOpenQuantity: x.maxOpenQuantity, isin: x.isin }));
  await kvPut(k, { at: Date.now(), list: slim });
  return slim;
}
