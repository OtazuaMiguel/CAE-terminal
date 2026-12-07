// Orquestación: velas → motor → simulación → métricas → objeto de resultados para la interfaz.
// Port de backend/service.py. No hace ninguna petición de red: recibe las velas ya cargadas.
import { ANNUALIZATION, COST_PROFILES, TIMEFRAMES } from './config.js';
import { computeSignals, hudSnapshot, isInvest, makeParams, REGIME_TEXT, simulate } from './engine.js';
import { excursionStats, exitComparison } from './validation.js';
import { nanMedian } from './indicators.js';
import * as M from './metrics.js';

export function priceDecimals(price) {
  if (price >= 1000) return 2;
  if (price >= 100) return price < 200 ? 3 : 2;
  if (price >= 10) return 3;
  if (price >= 1) return 5;
  if (price >= 0.01) return 6;
  return 8;
}

/** np.round(x, dec) → número (o null si NaN/inf). Redondeo a par como numpy. */
function roundHalfEven(x, dec) {
  const m = 10 ** dec;
  const y = x * m;
  let r = Math.round(y);
  if (Math.abs(y % 1) === 0.5 && r % 2 !== 0) r -= 1;
  return r / m;
}
function arr(x, dec = null) {
  const out = new Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    out[i] = Number.isFinite(v) ? (dec === null ? v : roundHalfEven(v, dec)) : null;
  }
  return out;
}

/** Convierte typed arrays a listas y NaN/inf a null en cualquier estructura. */
export function sanitize(obj) {
  if (obj === null || obj === undefined) return obj ?? null;
  if (typeof obj === 'number') return Number.isFinite(obj) ? obj : null;
  if (ArrayBuffer.isView(obj)) return Array.from(obj, (v) => (Number.isFinite(v) ? v : null));
  if (Array.isArray(obj)) return obj.map(sanitize);
  if (typeof obj === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(obj)) o[k] = sanitize(v);
    return o;
  }
  return obj;
}

/**
 * data  = { t, o, h, l, c, v } (Float64Array, t en segundos Unix, solo velas CERRADAS)
 * asset = { key, name, symbol, cls }
 * opts  = { tf, params, oosPct, mcSims, source, warnings, years, mcIndexSource }
 */
export function runAnalysis(data, asset, opts) {
  const t0 = performance.now();
  const tf = opts.tf;
  if (!TIMEFRAMES[tf]) throw new Error(`Temporalidad no soportada: ${tf}`);
  const n = data.c.length;
  if (n < 300) throw new Error(`Solo hay ${n} velas: se necesitan al menos 300 para calcular los indicadores y validar.`);
  const p = makeParams(opts.params);
  const oosPct = Math.min(Math.max(Number(opts.oosPct ?? 30), 0), 80);
  const mcSims = Number(opts.mcSims ?? 5000);
  const warnings = [...(opts.warnings || [])];

  const prof0 = COST_PROFILES[asset.cls] || COST_PROFILES.stock;
  // Trading 212 Invest: sin comisión, pero 0.15 % de cambio de divisa si el activo no cotiza en la divisa de la cuenta
  const prof = isInvest(p) ? { ...prof0, ...COST_PROFILES.t212_invest, slippage_pct: prof0.slippage_pct } : prof0;
  const commission = p.commission_pct === null ? prof.commission_pct : p.commission_pct;
  const slippage = p.slippage_pct === null ? prof.slippage_pct : p.slippage_pct;
  const htf = TIMEFRAMES[tf].htf;

  const S = computeSignals(data, p, htf);
  const sim = simulate(data, S, p, commission, slippage);

  const times = data.t;
  const close = data.c;
  const trades = sim.trades;
  const stats = M.tradeStats(trades);
  const eqs = M.equityStats(times, sim.equity, close, p.equity, ANNUALIZATION[asset.cls] || 252, sim.in_pos);
  const split = M.splitStats(trades, times, oosPct);
  const brk = M.breakdown(trades);
  const mc = M.monteCarlo(trades, mcSims, 42, opts.mcIndexSource || null);
  const checks = M.verdict(stats, split, mc);
  const hud = hudSnapshot(data, S, sim, p, htf);
  const annDays = ANNUALIZATION[asset.cls] || 252;
  const excursion = excursionStats(trades, p);
  const exitCmp = opts.skipExtras ? null : exitComparison(data, S, p, commission, slippage, annDays);

  if (!S.vol_avail.some((x) => x)) {
    warnings.push('Este activo no publica volumen fiable: el pilar de Volumen se excluye y la puntuación se renormaliza.');
  }
  if ((stats.n || 0) < 30) {
    warnings.push(`Solo ${stats.n || 0} operaciones: la muestra es demasiado pequeña para sacar conclusiones.`);
  }

  const dec = priceDecimals(nanMedian(close.subarray(Math.max(0, n - 200))));
  const bhSeries = eqs.bh_series;
  const ddSeries = eqs.dd_series;
  delete eqs.bh_series;
  delete eqs.dd_series;

  const payload = {
    meta: {
      asset: asset.name, asset_key: asset.key, symbol: asset.symbol ?? null, cls: asset.cls,
      source: opts.source || '—', tf, htf, bars: n,
      start: times[0], end: times[n - 1], years: opts.years ?? null,
      commission_pct: commission, slippage_pct: slippage, cost_label: prof.label,
      price_decimals: dec, warnings, elapsed_ms: null,
    },
    candles: {
      t: Array.from(times),
      o: arr(data.o, dec), h: arr(data.h, dec), l: arr(data.l, dec), c: arr(close, dec),
      v: arr(data.v, 2),
    },
    series: {
      kama: arr(S.kama, dec),
      regime: Array.from(S.regime),
      score_long: arr(S.score_long),
      score_short: arr(S.score_short),
      entry: arr(sim.levels.entry, dec),
      sl: arr(sim.levels.sl, dec),
      tp1: arr(sim.levels.tp1, dec),
      tp2: arr(sim.levels.tp2, dec),
      tp3: arr(sim.levels.tp3, dec),
      adx: arr(S.adx, 2),
      thr_long: arr(S.thr_long),
      thr_short: arr(S.thr_short),
    },
    regime_names: { ...REGIME_TEXT },
    events: sim.events,
    hud,
    trades,
    equity: {
      t: Array.from(times),
      eq: arr(sim.equity, 2),
      bh: arr(bhSeries, 2),
      dd: arr(ddSeries, 3),
    },
    stats,
    equity_stats: eqs,
    split,
    breakdown: brk,
    monte_carlo: mc,
    verdict: checks,
    excursion,
    exit_compare: exitCmp,
    params: p,
  };
  payload.meta.elapsed_ms = Math.round(performance.now() - t0);
  return sanitize(payload);
}
