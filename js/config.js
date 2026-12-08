// Catálogo de activos, perfiles de coste y valores por defecto de CAE Terminal (versión estática).

// Temporalidades soportadas y su HTF automática (misma regla que el indicador Pine:
// ≤1H → 4H · ≤4H → D · ≤D → W)
export const TIMEFRAMES = {
  '1H': { seconds: 3600, htf: '4H', binance: '1h', twelve: '1h', label: '1 hora' },
  '4H': { seconds: 14400, htf: '1D', binance: '4h', twelve: '4h', label: '4 horas' },
  '1D': { seconds: 86400, htf: '1W', binance: '1d', twelve: '1day', label: 'Diario' },
};

// Años de historia por defecto. Yahoo solo sirve ~730 días en velas horarias.
export const YEARS_DEFAULT = { '1H': 3, '4H': 8, '1D': 15 };
export const YAHOO_INTRADAY_MAX_DAYS = 729;

// Costes por defecto, en % POR LADO: comisión sobre el nocional y deslizamiento en órdenes a mercado/stop
export const COST_PROFILES = {
  crypto: { commission_pct: 0.05, slippage_pct: 0.02, label: 'Cripto · taker 0.05% + slip 0.02%' },
  forex: { commission_pct: 0.0, slippage_pct: 0.006, label: 'Forex · spread ≈0.6-1 pip' },
  commodity: { commission_pct: 0.01, slippage_pct: 0.01, label: 'Futuros materias primas' },
  index: { commission_pct: 0.01, slippage_pct: 0.01, label: 'Índices (CFD/futuro)' },
  stock: { commission_pct: 0.01, slippage_pct: 0.02, label: 'Acciones' },
  // Se aplica en modo de cuenta «Invest»: 0 % de comisión + 0.15 % de cambio de divisa por lado
  // (cuenta en EUR operando acciones en USD). Si tu cuenta y el activo usan la misma divisa, pon 0.
  t212_invest: { commission_pct: 0.15, slippage_pct: 0.02, label: 'Trading 212 Invest · 0 % comisión + 0.15 % divisa' },
};

// Días de cotización por año para anualizar el Sharpe
export const ANNUALIZATION = { crypto: 365, forex: 260, commodity: 252, index: 252, stock: 252 };

// source: binance | yahoo | demo   ·   twelve: símbolo en Twelve Data   ·   stooq: símbolo en Stooq (solo diario)
export const ASSETS = [
  // Cripto · API pública de Binance (sin clave, con CORS)
  { key: 'BTCUSDT', name: 'BTC/USDT', group: 'Cripto', source: 'binance', symbol: 'BTCUSDT', yahoo: 'BTC-USD', twelve: 'BTC/USD', cls: 'crypto' },
  { key: 'ETHUSDT', name: 'ETH/USDT', group: 'Cripto', source: 'binance', symbol: 'ETHUSDT', yahoo: 'ETH-USD', twelve: 'ETH/USD', cls: 'crypto' },
  { key: 'SOLUSDT', name: 'SOL/USDT', group: 'Cripto', source: 'binance', symbol: 'SOLUSDT', yahoo: 'SOL-USD', twelve: 'SOL/USD', cls: 'crypto' },
  { key: 'BNBUSDT', name: 'BNB/USDT', group: 'Cripto', source: 'binance', symbol: 'BNBUSDT', yahoo: 'BNB-USD', twelve: 'BNB/USD', cls: 'crypto' },
  { key: 'XRPUSDT', name: 'XRP/USDT', group: 'Cripto', source: 'binance', symbol: 'XRPUSDT', yahoo: 'XRP-USD', twelve: 'XRP/USD', cls: 'crypto' },
  // Forex
  { key: 'EURUSD', name: 'EUR/USD', group: 'Forex', source: 'yahoo', symbol: 'EURUSD=X', twelve: 'EUR/USD', stooq: 'eurusd', cls: 'forex' },
  { key: 'GBPUSD', name: 'GBP/USD', group: 'Forex', source: 'yahoo', symbol: 'GBPUSD=X', twelve: 'GBP/USD', stooq: 'gbpusd', cls: 'forex' },
  { key: 'USDJPY', name: 'USD/JPY', group: 'Forex', source: 'yahoo', symbol: 'JPY=X', twelve: 'USD/JPY', stooq: 'usdjpy', cls: 'forex' },
  { key: 'AUDUSD', name: 'AUD/USD', group: 'Forex', source: 'yahoo', symbol: 'AUDUSD=X', twelve: 'AUD/USD', stooq: 'audusd', cls: 'forex' },
  // Materias primas · futuros continuos (Twelve Data: XAU/USD al contado)
  { key: 'GOLD', name: 'Oro (futuro GC)', group: 'Materias primas', source: 'yahoo', symbol: 'GC=F', twelve: 'XAU/USD', stooq: 'gc.f', cls: 'commodity' },
  { key: 'OIL', name: 'Petróleo WTI (futuro CL)', group: 'Materias primas', source: 'yahoo', symbol: 'CL=F', twelve: 'WTI/USD', stooq: 'cl.f', cls: 'commodity' },
  // Índices
  { key: 'SPX', name: 'S&P 500', group: 'Índices', source: 'yahoo', symbol: '^GSPC', twelve: 'SPX', stooq: '^spx', cls: 'index' },
  { key: 'NDX', name: 'Nasdaq 100', group: 'Índices', source: 'yahoo', symbol: '^NDX', twelve: 'NDX', stooq: '^ndx', cls: 'index' },
  { key: 'DAX', name: 'DAX 40', group: 'Índices', source: 'yahoo', symbol: '^GDAXI', twelve: 'DAX', stooq: '^dax', cls: 'index' },
  { key: 'IBEX', name: 'IBEX 35', group: 'Índices', source: 'yahoo', symbol: '^IBEX', twelve: 'IBEX', stooq: '^ibex', cls: 'index' },
  // Acciones / ETF
  { key: 'SPY', name: 'SPY (ETF S&P 500)', group: 'Acciones y ETF', source: 'yahoo', symbol: 'SPY', twelve: 'SPY', stooq: 'spy.us', cls: 'stock' },
  { key: 'AAPL', name: 'Apple', group: 'Acciones y ETF', source: 'yahoo', symbol: 'AAPL', twelve: 'AAPL', stooq: 'aapl.us', cls: 'stock' },
  { key: 'MSFT', name: 'Microsoft', group: 'Acciones y ETF', source: 'yahoo', symbol: 'MSFT', twelve: 'MSFT', stooq: 'msft.us', cls: 'stock' },
  { key: 'NVDA', name: 'NVIDIA', group: 'Acciones y ETF', source: 'yahoo', symbol: 'NVDA', twelve: 'NVDA', stooq: 'nvda.us', cls: 'stock' },
  // Sin conexión
  { key: 'DEMO', name: 'Demo · datos simulados (sin Internet)', group: 'Pruebas', source: 'demo', symbol: 'DEMO', cls: 'crypto' },
];

export const ASSETS_BY_KEY = Object.fromEntries(ASSETS.map((a) => [a.key, a]));

/**
 * Crea un activo a partir de un ticker libre.
 *  · 'binance:SOLUSDT' → Binance
 *  · Cualquier otro → Yahoo Finance (AAPL, BTC-EUR, EURGBP=X, ^FCHI, SI=F ...) con
 *    Twelve Data como alternativa si tienes clave.
 */
export function customAsset(ticker) {
  const t = String(ticker || '').trim();
  if (!t) throw new Error('Escribe un ticker personalizado (por ejemplo TSLA, EURGBP=X o binance:SOLUSDT).');
  if (t.toLowerCase().startsWith('binance:')) {
    const sym = t.split(':')[1].toUpperCase().replace('/', '');
    return { key: 'CUSTOM', name: sym, group: 'Personalizado', source: 'binance', symbol: sym, yahoo: null, cls: 'crypto' };
  }
  const up = t.toUpperCase();
  let cls = 'stock';
  let twelve = up;
  if (up.endsWith('=X')) { cls = 'forex'; const b = up.replace('=X', ''); twelve = b.length === 6 ? `${b.slice(0, 3)}/${b.slice(3)}` : b; }
  else if (up.startsWith('^')) { cls = 'index'; twelve = up.slice(1); }
  else if (up.endsWith('=F')) cls = 'commodity';
  else if (up.includes('-USD') || up.includes('-EUR') || up.includes('-USDT')) { cls = 'crypto'; twelve = up.replace('-', '/'); }
  return { key: 'CUSTOM', name: up, group: 'Personalizado', source: 'yahoo', symbol: up, twelve, cls };
}

// Worker personal de Cloudflare que usa la web si no has puesto otro en ⚙ → Fuentes de datos.
// No es un secreto: solo acepta peticiones de los orígenes de ALLOWED_ORIGINS, y el puente de
// Trading 212 exige además tus credenciales. Déjalo vacío si publicas tu propia copia.
export const DEFAULT_PROXY_URL = '';

// Feed de datos que publica GitHub Actions (.github/workflows/data-feed.yml) en la rama `data`.
// En GitHub Pages se deduce del propio dominio (USUARIO.github.io/REPO → raw.githubusercontent.com/
// USUARIO/REPO/data); este valor solo se usa fuera de GitHub Pages (por ejemplo, en local).
export const DATA_FEED_URL = 'https://raw.githubusercontent.com/OtazuaMiguel/CAE-terminal/data';

// Proxies CORS públicos de respaldo (mejor esfuerzo: pueden caerse o limitar peticiones).
// {url} se sustituye por la URL de destino codificada. El proxy personal del usuario
// (Ajustes → Fuentes de datos) siempre se prueba primero.
// corsproxy.io se retiró en v3.1.1: desde 2026 exige clave de pago (HTTP 401).
export const PUBLIC_PROXIES = [
  { name: 'allorigins', tpl: 'https://api.allorigins.win/raw?url={url}' },
  { name: 'codetabs', tpl: 'https://api.codetabs.com/v1/proxy?quest={url}' },
];

export const BINANCE_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api1.binance.com'];
