// ═════════════════════════════════════════════════════════════════════════════
// Buscador universal de activos (estilo TradingView) · CAE Terminal v3.1
//
//   1. Diccionario local (instantáneo, sin red): índices, materias primas, divisas, acciones
//      españolas y de EE. UU. y criptomonedas, con nombres en español ("oro", "ibex", "santander").
//   2. Yahoo Finance Search (cualquier acción, ETF, índice, futuro o divisa del mundo), a través
//      del Worker propio (/search) o, si no existe, del proxy de datos (?url=) o proxies públicos.
//   3. Pares de contado de Binance (lista pública, en caché 24 h).
// Acepta también la notación de TradingView: BME:BBVA, NASDAQ:NVDA, BINANCE:BTCUSDT, FX:EURUSD…
// ═════════════════════════════════════════════════════════════════════════════
import { ASSETS } from './config.js';

const TF_ALL = ['1H', '4H', '1D'];
const FIAT = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'CAD', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN', 'MXN', 'TRY', 'ZAR', 'CNH', 'CNY', 'HKD', 'SGD', 'BRL', 'INR', 'KRW'];
const CRYPTO_QUOTES = ['USDT', 'USDC', 'FDUSD', 'EUR', 'BTC', 'ETH', 'TRY', 'BRL', 'JPY'];

/** Sin tildes, minúsculas, espacios simples. */
export function fold(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// ─── Diccionario local ───────────────────────────────────────────────────────
// [símbolo Yahoo, nombre, mercado, clase, alias...]
const LOCAL = [
  // Índices
  ['^GSPC', 'S&P 500', 'INDEX', 'index', 's&p 500', 'sp500', 'sp 500', 's&p', 'spx', 'us500', 'spx500', 'standard and poors'],
  ['^NDX', 'Nasdaq 100', 'INDEX', 'index', 'nasdaq', 'nasdaq 100', 'ndx', 'us100', 'nas100', 'ustec'],
  ['^IXIC', 'Nasdaq Composite', 'INDEX', 'index', 'nasdaq composite', 'ixic'],
  ['^DJI', 'Dow Jones Industrial', 'INDEX', 'index', 'dow jones', 'dow', 'djia', 'us30', 'dji'],
  ['^RUT', 'Russell 2000', 'INDEX', 'index', 'russell', 'russell 2000', 'us2000', 'rut'],
  ['^VIX', 'VIX (volatilidad S&P 500)', 'INDEX', 'index', 'vix', 'volatilidad'],
  ['^IBEX', 'IBEX 35', 'INDEX', 'index', 'ibex', 'ibex 35', 'ibex35', 'es35', 'spain35'],
  ['^GDAXI', 'DAX 40', 'INDEX', 'index', 'dax', 'dax 40', 'de40', 'ger40', 'alemania'],
  ['^FCHI', 'CAC 40', 'INDEX', 'index', 'cac', 'cac 40', 'fr40', 'francia'],
  ['^FTSE', 'FTSE 100', 'INDEX', 'index', 'ftse', 'ftse 100', 'uk100', 'londres'],
  ['^STOXX50E', 'Euro Stoxx 50', 'INDEX', 'index', 'euro stoxx', 'eurostoxx', 'stoxx 50', 'eu50', 'sx5e'],
  ['FTSEMIB.MI', 'FTSE MIB', 'INDEX', 'index', 'ftse mib', 'mib', 'it40', 'italia'],
  ['^N225', 'Nikkei 225', 'INDEX', 'index', 'nikkei', 'nikkei 225', 'jp225', 'japon'],
  ['^HSI', 'Hang Seng', 'INDEX', 'index', 'hang seng', 'hk50', 'hong kong'],
  // Materias primas (futuros continuos)
  ['GC=F', 'Oro (futuro)', 'FUTUROS', 'commodity', 'oro', 'gold', 'xauusd', 'xau', 'xau/usd'],
  ['SI=F', 'Plata (futuro)', 'FUTUROS', 'commodity', 'plata', 'silver', 'xagusd', 'xag'],
  ['CL=F', 'Petróleo WTI (futuro)', 'FUTUROS', 'commodity', 'petroleo', 'petroleo wti', 'wti', 'crudo', 'oil', 'usoil'],
  ['BZ=F', 'Petróleo Brent (futuro)', 'FUTUROS', 'commodity', 'brent', 'ukoil', 'petroleo brent'],
  ['NG=F', 'Gas natural (futuro)', 'FUTUROS', 'commodity', 'gas natural', 'gas', 'natgas', 'ngas'],
  ['HG=F', 'Cobre (futuro)', 'FUTUROS', 'commodity', 'cobre', 'copper'],
  ['PL=F', 'Platino (futuro)', 'FUTUROS', 'commodity', 'platino', 'platinum'],
  ['ZW=F', 'Trigo (futuro)', 'FUTUROS', 'commodity', 'trigo', 'wheat'],
  ['ZC=F', 'Maíz (futuro)', 'FUTUROS', 'commodity', 'maiz', 'corn'],
  ['ES=F', 'Futuro E-mini S&P 500', 'FUTUROS', 'index', 'es1', 'e-mini', 'emini'],
  ['NQ=F', 'Futuro E-mini Nasdaq 100', 'FUTUROS', 'index', 'nq1', 'nq'],
  // ETF
  ['SPY', 'SPDR S&P 500 ETF', 'NYSE ARCA', 'stock', 'spy'],
  ['QQQ', 'Invesco QQQ (Nasdaq 100)', 'NASDAQ', 'stock', 'qqq'],
  ['VOO', 'Vanguard S&P 500 ETF', 'NYSE ARCA', 'stock', 'voo'],
  ['GLD', 'SPDR Gold Shares', 'NYSE ARCA', 'stock', 'gld', 'etf oro'],
  ['IWM', 'iShares Russell 2000', 'NYSE ARCA', 'stock', 'iwm'],
  // España (BME)
  ['BBVA.MC', 'BBVA', 'BME', 'stock', 'bbva', 'banco bilbao'],
  ['SAN.MC', 'Banco Santander', 'BME', 'stock', 'santander', 'san', 'banco santander'],
  ['ITX.MC', 'Inditex', 'BME', 'stock', 'inditex', 'itx', 'zara'],
  ['IBE.MC', 'Iberdrola', 'BME', 'stock', 'iberdrola', 'ibe'],
  ['TEF.MC', 'Telefónica', 'BME', 'stock', 'telefonica', 'tef', 'movistar'],
  ['REP.MC', 'Repsol', 'BME', 'stock', 'repsol', 'rep'],
  ['CABK.MC', 'CaixaBank', 'BME', 'stock', 'caixabank', 'caixa', 'cabk'],
  ['SAB.MC', 'Banco Sabadell', 'BME', 'stock', 'sabadell', 'banco sabadell', 'sab'],
  ['BKT.MC', 'Bankinter', 'BME', 'stock', 'bankinter', 'bkt'],
  ['UNI.MC', 'Unicaja', 'BME', 'stock', 'unicaja'],
  ['AMS.MC', 'Amadeus IT', 'BME', 'stock', 'amadeus'],
  ['AENA.MC', 'Aena', 'BME', 'stock', 'aena'],
  ['FER.MC', 'Ferrovial', 'BME', 'stock', 'ferrovial'],
  ['ACS.MC', 'ACS', 'BME', 'stock', 'acs'],
  ['ANA.MC', 'Acciona', 'BME', 'stock', 'acciona'],
  ['ELE.MC', 'Endesa', 'BME', 'stock', 'endesa'],
  ['NTGY.MC', 'Naturgy', 'BME', 'stock', 'naturgy'],
  ['RED.MC', 'Redeia (Red Eléctrica)', 'BME', 'stock', 'redeia', 'red electrica'],
  ['ENG.MC', 'Enagás', 'BME', 'stock', 'enagas'],
  ['MAP.MC', 'Mapfre', 'BME', 'stock', 'mapfre'],
  ['GRF.MC', 'Grifols', 'BME', 'stock', 'grifols'],
  ['IAG.MC', 'IAG (Iberia, British Airways)', 'BME', 'stock', 'iag', 'iberia'],
  ['MTS.MC', 'ArcelorMittal', 'BME', 'stock', 'arcelormittal', 'arcelor'],
  ['CLNX.MC', 'Cellnex', 'BME', 'stock', 'cellnex'],
  ['IDR.MC', 'Indra', 'BME', 'stock', 'indra'],
  ['MEL.MC', 'Meliá Hotels', 'BME', 'stock', 'melia'],
  ['SLR.MC', 'Solaria', 'BME', 'stock', 'solaria'],
  ['ACX.MC', 'Acerinox', 'BME', 'stock', 'acerinox'],
  ['SCYR.MC', 'Sacyr', 'BME', 'stock', 'sacyr'],
  ['ROVI.MC', 'Laboratorios Rovi', 'BME', 'stock', 'rovi'],
  ['LOG.MC', 'Logista', 'BME', 'stock', 'logista'],
  ['PUIG.MC', 'Puig Brands', 'BME', 'stock', 'puig'],
  // EE. UU.
  ['AAPL', 'Apple', 'NASDAQ', 'stock', 'apple', 'aapl'],
  ['MSFT', 'Microsoft', 'NASDAQ', 'stock', 'microsoft', 'msft'],
  ['NVDA', 'NVIDIA', 'NASDAQ', 'stock', 'nvidia', 'nvda'],
  ['AMZN', 'Amazon', 'NASDAQ', 'stock', 'amazon', 'amzn'],
  ['GOOGL', 'Alphabet (Google) A', 'NASDAQ', 'stock', 'google', 'alphabet', 'googl'],
  ['META', 'Meta Platforms', 'NASDAQ', 'stock', 'meta', 'facebook'],
  ['TSLA', 'Tesla', 'NASDAQ', 'stock', 'tesla', 'tsla'],
  ['NFLX', 'Netflix', 'NASDAQ', 'stock', 'netflix'],
  ['AMD', 'Advanced Micro Devices', 'NASDAQ', 'stock', 'amd'],
  ['INTC', 'Intel', 'NASDAQ', 'stock', 'intel'],
  ['AVGO', 'Broadcom', 'NASDAQ', 'stock', 'broadcom'],
  ['PLTR', 'Palantir', 'NASDAQ', 'stock', 'palantir'],
  ['COIN', 'Coinbase', 'NASDAQ', 'stock', 'coinbase'],
  ['BRK-B', 'Berkshire Hathaway B', 'NYSE', 'stock', 'berkshire', 'buffett'],
  ['JPM', 'JPMorgan Chase', 'NYSE', 'stock', 'jpmorgan', 'jp morgan'],
  ['V', 'Visa', 'NYSE', 'stock', 'visa'],
  ['KO', 'Coca-Cola', 'NYSE', 'stock', 'coca cola', 'cocacola'],
  ['DIS', 'Walt Disney', 'NYSE', 'stock', 'disney'],
  ['NKE', 'Nike', 'NYSE', 'stock', 'nike'],
  ['XOM', 'Exxon Mobil', 'NYSE', 'stock', 'exxon'],
  // Europa
  ['ASML.AS', 'ASML Holding', 'EURONEXT', 'stock', 'asml'],
  ['MC.PA', 'LVMH', 'EURONEXT', 'stock', 'lvmh', 'louis vuitton'],
  ['SAP.DE', 'SAP', 'XETRA', 'stock', 'sap'],
  ['SIE.DE', 'Siemens', 'XETRA', 'stock', 'siemens'],
];

// Divisas con nombre en español
const FX_NAMES = { eurusd: 'euro dolar', gbpusd: 'libra dolar', usdjpy: 'dolar yen', eurgbp: 'euro libra', usdchf: 'dolar franco', audusd: 'dolar australiano', eurjpy: 'euro yen', usdcad: 'dolar canadiense' };

// Nombres de criptomonedas → base de Binance
const CRYPTO_NAMES = {
  bitcoin: 'BTC', ethereum: 'ETH', ether: 'ETH', solana: 'SOL', ripple: 'XRP', cardano: 'ADA', dogecoin: 'DOGE', doge: 'DOGE',
  binance: 'BNB', 'bnb coin': 'BNB', polkadot: 'DOT', chainlink: 'LINK', litecoin: 'LTC', avalanche: 'AVAX', tron: 'TRX',
  polygon: 'POL', shiba: 'SHIB', 'shiba inu': 'SHIB', pepe: 'PEPE', toncoin: 'TON', near: 'NEAR', uniswap: 'UNI', stellar: 'XLM',
  sui: 'SUI', aptos: 'APT', arbitrum: 'ARB', optimism: 'OP', cosmos: 'ATOM', 'bitcoin cash': 'BCH',
};

function localEntry(row) {
  const [symbol, name, market, cls, ...aliases] = row;
  return { symbol, name, market, cls, source: 'yahoo', aliases: aliases.map(fold) };
}
const LOCAL_ENTRIES = LOCAL.map(localEntry);
/** Símbolos de Yahoo del diccionario local (los publica el feed de datos de GitHub Actions). */
export const LOCAL_SYMBOLS = LOCAL.map((r) => r[0]);

// ─── Normalización de la notación de TradingView y similares ───────────────────
const TV_SUFFIX = { BME: '.MC', MCE: '.MC', XETR: '.DE', XETRA: '.DE', FWB: '.F', LSE: '.L', MIL: '.MI', EURONEXT: '.PA', EPA: '.PA', AMS: '.AS', SIX: '.SW', TSX: '.TO', ASX: '.AX', HKEX: '.HK', TSE: '.T' };
const SPECIAL = {
  XAUUSD: 'GC=F', XAGUSD: 'SI=F', USOIL: 'CL=F', UKOIL: 'BZ=F', WTI: 'CL=F', SPX: '^GSPC', SPX500: '^GSPC', US500: '^GSPC',
  NDX: '^NDX', US100: '^NDX', NAS100: '^NDX', DJI: '^DJI', US30: '^DJI', IBEX35: '^IBEX', ES35: '^IBEX', DAX: '^GDAXI', DE40: '^GDAXI',
  GER40: '^GDAXI', UK100: '^FTSE', FR40: '^FCHI', JP225: '^N225', VIX: '^VIX', EU50: '^STOXX50E',
};

/**
 * Convierte lo que escribe el usuario en un ticker directo si es reconocible.
 * Devuelve { ticker, source } o null (entonces hay que buscar por nombre).
 */
export function normalizeTicker(input) {
  let q = String(input || '').trim();
  if (!q) return null;
  const m = q.match(/^([A-Za-z]+):(.+)$/);
  if (m) {
    const ex = m[1].toUpperCase(), sym = m[2].trim().toUpperCase().replace(/\s+/g, '');
    if (['BINANCE', 'BINANCEUS', 'CRYPTO'].includes(ex)) return { ticker: sym.replace(/[/-]/g, ''), source: 'binance' };
    if (['FX', 'FX_IDC', 'OANDA', 'FOREXCOM', 'FXCM', 'PEPPERSTONE', 'CAPITALCOM', 'ICMARKETS', 'TVC', 'SP', 'DJ', 'INDEX', 'CBOE', 'COMEX', 'NYMEX', 'CME_MINI', 'CME'].includes(ex)) {
      const s = sym.replace(/[/!]/g, '').replace(/\d+$/, '');
      if (SPECIAL[s]) return { ticker: SPECIAL[s], source: 'yahoo' };
      if (/^[A-Z]{6}$/.test(s) && FIAT.includes(s.slice(0, 3)) && FIAT.includes(s.slice(3))) return { ticker: `${s}=X`, source: 'yahoo' };
      if (ex === 'COMEX' || ex === 'NYMEX' || ex.startsWith('CME')) return { ticker: `${s}=F`, source: 'yahoo' };
      return { ticker: s, source: 'yahoo' };
    }
    if (['NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'NYSEARCA', 'BATS', 'OTC'].includes(ex)) return { ticker: sym.replace('.', '-'), source: 'yahoo' };
    if (TV_SUFFIX[ex]) return { ticker: sym.split('.')[0] + TV_SUFFIX[ex], source: 'yahoo' };
    return null;
  }
  const up = q.toUpperCase().replace(/\s+/g, '');
  if (SPECIAL[up]) return { ticker: SPECIAL[up], source: 'yahoo' };
  // EUR/USD · EURUSD · eur-usd → EURUSD=X
  const fx = up.replace(/[/\-_]/g, '');
  if (/^[A-Z]{6}$/.test(fx) && FIAT.includes(fx.slice(0, 3)) && FIAT.includes(fx.slice(3)) && fx.slice(0, 3) !== fx.slice(3)) {
    return { ticker: fx === 'USDJPY' ? 'JPY=X' : `${fx}=X`, source: 'yahoo' };
  }
  // BTC/USDT · BTCUSDT · SOL-USDC → Binance
  const cr = up.replace(/[/\-_]/g, '');
  for (const qt of CRYPTO_QUOTES) {
    if (cr.length > qt.length + 1 && cr.endsWith(qt) && /^[A-Z0-9]+$/.test(cr) && !FIAT.includes(cr.slice(0, -qt.length))) {
      if (qt === 'EUR' || qt === 'JPY') continue;           // ambiguo con divisas: mejor que lo resuelva la búsqueda
      return { ticker: cr, source: 'binance' };
    }
  }
  if (/^[\^A-Z0-9.=\-]{1,15}$/.test(up) && /[\^.=\-]/.test(up)) return { ticker: up, source: 'yahoo' };   // ^IBEX, BBVA.MC, GC=F, BTC-USD
  return null;
}

// ─── Mercados y temporalidades ─────────────────────────────────────────────────
const EXCH = {
  MCE: 'BME', MAD: 'BME', NMS: 'NASDAQ', NGM: 'NASDAQ', NCM: 'NASDAQ', NAS: 'NASDAQ', NYQ: 'NYSE', NYS: 'NYSE', PCX: 'NYSE ARCA',
  ASE: 'NYSE AMERICAN', BTS: 'CBOE', GER: 'XETRA', FRA: 'FRANKFURT', LSE: 'LSE', PAR: 'EURONEXT', AMS: 'EURONEXT', BRU: 'EURONEXT',
  LIS: 'EURONEXT', MIL: 'MILÁN', EBS: 'SIX', TOR: 'TSX', JPX: 'TOKIO', HKG: 'HKEX', ASX: 'ASX', CMX: 'COMEX', NYM: 'NYMEX',
  CBT: 'CBOT', CME: 'CME', CCC: 'CRYPTO', CCY: 'FOREX', OTC: 'OTC', PNK: 'OTC',
};

/** Temporalidades que el proveedor sirve para cada tipo (Yahoo: intradía solo para los últimos 730 días). */
export function supportedTfs(type, source) {
  if (source === 'binance') return TF_ALL;
  if (type === 'MUTUALFUND' || type === 'MONEYMARKET' || type === 'BOND') return ['1D'];
  return TF_ALL;
}

/** Resultado de Yahoo (forma completa o la reducida del Worker) → resultado del buscador. */
export function fromYahooQuote(q) {
  const symbol = q.symbol;
  if (!symbol) return null;
  const type = String(q.quoteType || q.type || '').toUpperCase();
  const exch = String(q.exchange || '').toUpperCase();
  let cls = 'stock', market = EXCH[exch] || q.exchDisp || exch || '—';
  if (type === 'INDEX') { cls = 'index'; market = 'INDEX'; }
  else if (type === 'CURRENCY') { cls = 'forex'; market = 'FOREX'; }
  else if (type === 'CRYPTOCURRENCY') { cls = 'crypto'; market = 'CRYPTO'; }
  else if (type === 'FUTURE') { cls = /^(ES|NQ|YM|RTY)=F$/.test(symbol) ? 'index' : 'commodity'; market = 'FUTUROS'; }
  else if (type === 'ETF') market = `${market} · ETF`;
  else if (type === 'MUTUALFUND') market = `${market} · FONDO`;
  if (!['EQUITY', 'ETF', 'INDEX', 'CURRENCY', 'CRYPTOCURRENCY', 'FUTURE', 'MUTUALFUND', ''].includes(type)) return null;
  return {
    symbol, name: q.longname || q.shortname || q.name || symbol, market, cls, source: 'yahoo', type,
    tfs: supportedTfs(type, 'yahoo'),
  };
}

// ─── Búsqueda local ───────────────────────────────────────────────────────────
function scoreText(qf, entry) {
  let best = 0;
  const sym = fold(entry.symbol);
  if (sym === qf || sym.replace(/[\^=.].*$|^\^/, '') === qf) best = 100;
  else if (sym.startsWith(qf)) best = 80;
  for (const a of entry.aliases || []) {
    if (a === qf) best = Math.max(best, 95);
    else if (a.startsWith(qf)) best = Math.max(best, 70 - Math.min(20, a.length - qf.length));
    else if (qf.length >= 3 && a.includes(qf)) best = Math.max(best, 45);
  }
  const nm = fold(entry.name);
  if (nm === qf) best = Math.max(best, 92);
  else if (nm.startsWith(qf)) best = Math.max(best, 65);
  else if (qf.length >= 3 && nm.includes(qf)) best = Math.max(best, 40);
  return best;
}

export function catalogMatch(symbol) {
  return ASSETS.find((a) => a.symbol === symbol || a.yahoo === symbol || (a.source === 'binance' && a.symbol === symbol)) || null;
}

/** Resultados instantáneos sin red. */
export function searchLocal(query, limit = 8) {
  const qf = fold(query);
  if (!qf) return [];
  const out = [];
  const direct = normalizeTicker(query);
  if (direct) {
    const known = LOCAL_ENTRIES.find((e) => e.symbol === direct.ticker);
    if (direct.source === 'binance') out.push(binanceResult(direct.ticker, 99));
    else if (known) out.push({ ...known, score: 99, tfs: TF_ALL });
    else out.push({ ...guessFromTicker(direct.ticker), score: 90 });
  }
  for (const e of LOCAL_ENTRIES) {
    const sc = scoreText(qf, e);
    if (sc > 0) out.push({ ...e, score: sc, tfs: TF_ALL });
  }
  for (const [pair, nm] of Object.entries(FX_NAMES)) {
    if (nm.startsWith(qf) || (qf.length >= 4 && nm.includes(qf))) {
      const up = pair.toUpperCase();
      out.push({ symbol: up === 'USDJPY' ? 'JPY=X' : `${up}=X`, name: `${up.slice(0, 3)}/${up.slice(3)}`, market: 'FOREX', cls: 'forex', source: 'yahoo', score: 75, tfs: TF_ALL });
    }
  }
  for (const [nm, base] of Object.entries(CRYPTO_NAMES)) {
    if (nm === qf || nm.startsWith(qf) || (qf.length >= 3 && fold(base) === qf)) out.push({ ...binanceResult(`${base}USDT`, nm === qf || fold(base) === qf ? 94 : 72), name: `${base}/USDT · ${nm[0].toUpperCase()}${nm.slice(1)}` });
  }
  return dedupe(out).sort((a, b) => b.score - a.score).slice(0, limit);
}

function guessFromTicker(t) {
  const up = t.toUpperCase();
  let cls = 'stock', market = '—';
  let name = up;
  if (up.endsWith('=X')) {
    cls = 'forex'; market = 'FOREX';
    const b = up === 'JPY=X' ? 'USDJPY' : up.replace('=X', '');
    if (b.length === 6) name = `${b.slice(0, 3)}/${b.slice(3)}`;
  }
  else if (up.startsWith('^')) { cls = 'index'; market = 'INDEX'; }
  else if (up.endsWith('=F')) { cls = 'commodity'; market = 'FUTUROS'; }
  else if (/-(USD|EUR|USDT)$/.test(up)) { cls = 'crypto'; market = 'CRYPTO'; }
  else if (up.endsWith('.MC')) market = 'BME';
  else if (up.endsWith('.DE')) market = 'XETRA';
  else if (up.endsWith('.L')) market = 'LSE';
  else if (up.endsWith('.PA') || up.endsWith('.AS')) market = 'EURONEXT';
  else if (up.endsWith('.MI')) market = 'MILÁN';
  return { symbol: up, name, market, cls, source: 'yahoo', tfs: TF_ALL };
}

function binanceResult(sym, score = 50) {
  const quote = CRYPTO_QUOTES.find((q) => sym.endsWith(q) && sym.length > q.length) || 'USDT';
  const base = sym.slice(0, -quote.length);
  return {
    symbol: sym, name: `${base}/${quote}`, market: 'CRYPTO · Binance', cls: 'crypto', source: 'binance', score, tfs: TF_ALL,
    yahoo: quote === 'USDT' || quote === 'USDC' || quote === 'FDUSD' ? `${base}-USD` : quote === 'EUR' ? `${base}-EUR` : null,
  };
}

function dedupe(list) {
  const seen = new Map();
  for (const r of list) {
    const k = `${r.source}:${r.symbol}`;
    if (!seen.has(k) || seen.get(k).score < r.score) seen.set(k, r);
  }
  return [...seen.values()];
}

// ─── Binance: lista de pares (caché 24 h en localStorage) ──────────────────────
const BIN_KEY = 'cae-binance-symbols-v1';
let binMem = null;
export async function binanceSymbols(fetchFn = fetch) {
  if (binMem) return binMem;
  try {
    const c = JSON.parse(localStorage.getItem(BIN_KEY) || 'null');
    if (c && Date.now() - c.at < 86400000 && Array.isArray(c.s)) return (binMem = c.s);
  } catch { /* sin caché */ }
  const hosts = ['https://data-api.binance.vision', 'https://api.binance.com'];
  for (const h of hosts) {
    try {
      const r = await fetchFn(`${h}/api/v3/ticker/price`);
      if (!r.ok) continue;
      const js = await r.json();
      const s = js.map((x) => x.symbol).filter((x) => CRYPTO_QUOTES.some((q) => x.endsWith(q) && x.length > q.length));
      binMem = s;
      try { localStorage.setItem(BIN_KEY, JSON.stringify({ at: Date.now(), s })); } catch { /* lleno */ }
      return s;
    } catch { /* siguiente */ }
  }
  return [];
}

export function searchBinanceList(list, query, limit = 6) {
  const qf = String(query || '').toUpperCase().replace(/[\s/\-_]/g, '');
  if (qf.length < 2) return [];
  const base = CRYPTO_NAMES[fold(query)] || qf;
  const out = [];
  for (const s of list) {
    let sc = 0;
    if (s === qf) sc = 97;
    else if (s.startsWith(base)) {
      const quote = s.slice(base.length);
      if (CRYPTO_QUOTES.includes(quote)) sc = 90 - CRYPTO_QUOTES.indexOf(quote);
      else if (s.startsWith(qf)) sc = 55;
    } else if (s.startsWith(qf)) sc = 50;
    if (sc) out.push(binanceResult(s, sc));
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

// ─── Yahoo Search (Worker /search → ?url= del proxy → proxies públicos) ─────────
/** URL base del Worker propio a partir del ajuste «proxy personal». */
export function workerBase(proxyUrl) {
  const u = String(proxyUrl || '').trim();
  if (!u) return null;
  const noTpl = u.includes('{url}') ? u.split('?')[0] : u;
  return noTpl.replace(/\/?$/, '/');
}

export function yahooSearchUrl(q) {
  return `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=12&newsCount=0&listsCount=0&enableFuzzyQuery=true`;
}

export async function searchYahoo(query, { proxies = [], proxyUrl = '', fetchFn = fetch, timeoutMs = 6000 } = {}) {
  const q = String(query || '').trim().slice(0, 64);
  if (q.length < 1) return { results: [], via: null };
  const attempts = [];
  const wb = workerBase(proxyUrl);
  if (wb) attempts.push({ via: 'Worker /search', url: `${wb}search?q=${encodeURIComponent(q)}` });
  for (const p of proxies) attempts.push({ via: p.name, url: p.tpl.replace('{url}', encodeURIComponent(yahooSearchUrl(q))) });
  const errors = [];
  for (const a of attempts) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const r = await fetchFn(a.url, { signal: ctrl ? ctrl.signal : undefined });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const js = JSON.parse(await r.text());
      const quotes = Array.isArray(js.quotes) ? js.quotes : [];
      return { results: quotes.map(fromYahooQuote).filter(Boolean), via: a.via };
    } catch (e) {
      errors.push(`${a.via}: ${e.name === 'AbortError' ? 'tiempo agotado' : e.message}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return { results: [], via: null, errors };
}

/** Puntuación de un resultado remoto (Yahoo ordena por relevancia; los mantenemos en ese orden). */
export function rankRemote(results, query) {
  const qf = fold(query);
  return results.map((r, i) => {
    let sc = 60 - i * 2;
    if (fold(r.symbol) === qf || fold(r.symbol.split('.')[0]) === qf) sc = 88;
    if (r.symbol.endsWith('.MC') && fold(r.name).startsWith(qf)) sc += 6;   // preferencia por BME para usuarios en España
    return { ...r, score: sc };
  });
}

/** Mezcla resultados (local primero en empate) y elimina duplicados. */
export function mergeResults(...lists) {
  return dedupe(lists.flat()).sort((a, b) => b.score - a.score);
}

/** Resultado del buscador → activo que entiende getOhlcv / runAnalysis. */
export function resultToAsset(r) {
  const cat = catalogMatch(r.symbol);
  if (cat && (cat.source === r.source || (r.source === 'yahoo' && cat.source === 'yahoo'))) return { ...cat, market: r.market, tfs: r.tfs || TF_ALL };
  if (r.source === 'binance') {
    return { key: 'CUSTOM', name: r.name.split(' · ')[0], group: 'Personalizado', source: 'binance', symbol: r.symbol, yahoo: r.yahoo || null, cls: 'crypto', market: r.market, tfs: TF_ALL, ticker: `binance:${r.symbol}` };
  }
  const up = r.symbol.toUpperCase();
  let twelve = up;
  if (up.endsWith('=X')) { const b = up.replace('=X', ''); twelve = b.length === 6 ? `${b.slice(0, 3)}/${b.slice(3)}` : b; }
  else if (up.startsWith('^')) twelve = up.slice(1);
  return { key: 'CUSTOM', name: r.name, group: 'Personalizado', source: 'yahoo', symbol: up, twelve, cls: r.cls, market: r.market, tfs: r.tfs || TF_ALL, ticker: up };
}

/** Mensaje claro cuando un mercado no tiene la temporalidad pedida. */
export function tfHelp(asset, tf) {
  const tfs = asset.tfs || TF_ALL;
  if (tfs.includes(tf)) return null;
  return `${asset.name} (${asset.market || asset.symbol}) solo tiene datos en ${tfs.join(', ')} en Yahoo Finance (los fondos y bonos no publican velas intradía). Se usa ${tfs[tfs.length - 1]}.`;
}
