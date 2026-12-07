// ═════════════════════════════════════════════════════════════════════════════
// Métricas de rendimiento, validación estadística y Monte Carlo.
// Port de dev/referencia-python/metrics.py. Las medias y sumas usan la suma exactamente
// redondeada (fsum) para coincidir bit a bit con la referencia.
// ═════════════════════════════════════════════════════════════════════════════
import { fsumArray } from './indicators.js';

export const fmean = (a) => fsumArray(a) / a.length;

export function fstd(a, ddof = 1) {
  const m = fsumArray(a) / a.length;
  return Math.sqrt(fsumArray(a.map((v) => (v - m) * (v - m))) / (a.length - ddof));
}

// ── erfc: port de s_erf.c de fdlibm (la misma base que usa glibc/CPython) ──
const F64 = new Float64Array(1);
const U32 = new Uint32Array(F64.buffer);
const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const HI = LITTLE ? 1 : 0, LO = LITTLE ? 0 : 1;
function highWord(x) { F64[0] = x; return U32[HI] | 0; }
function zeroLowWord(x) { F64[0] = x; U32[LO] = 0; return F64[0]; }

const erx = 8.45062911510467529297e-01,
  pp0 = 1.28379167095512558561e-01, pp1 = -3.25042107247001499370e-01, pp2 = -2.84817495755985104766e-02,
  pp3 = -5.77027029648944159157e-03, pp4 = -2.37630166566501626084e-05,
  qq1 = 3.97917223959155352819e-01, qq2 = 6.50222499887672944485e-02, qq3 = 5.08130628187576562776e-03,
  qq4 = 1.32494738004321644526e-04, qq5 = -3.96022827877536812320e-06,
  pa0 = -2.36211856075265944077e-03, pa1 = 4.14856118683748331666e-01, pa2 = -3.72207876035701323847e-01,
  pa3 = 3.18346619901161753674e-01, pa4 = -1.10894694282396677476e-01, pa5 = 3.54783043256182359371e-02,
  pa6 = -2.16637559486879084300e-03,
  qa1 = 1.06420880400844228286e-01, qa2 = 5.40397917702171048937e-01, qa3 = 7.18286544141962662868e-02,
  qa4 = 1.26171219808761642112e-01, qa5 = 1.36370839120290507362e-02, qa6 = 1.19844998467991074170e-02,
  ra0 = -9.86494403484714822705e-03, ra1 = -6.93858572707181764372e-01, ra2 = -1.05586262253232909814e+01,
  ra3 = -6.23753324503260060396e+01, ra4 = -1.62396669462573470355e+02, ra5 = -1.84605092906711035994e+02,
  ra6 = -8.12874355063065934246e+01, ra7 = -9.81432934416914548592e+00,
  sa1 = 1.96512716674392571292e+01, sa2 = 1.37657754143519042600e+02, sa3 = 4.34565877475229228821e+02,
  sa4 = 6.45387271733267880336e+02, sa5 = 4.29008140027567833386e+02, sa6 = 1.08635005541779435134e+02,
  sa7 = 6.57024977031928170135e+00, sa8 = -6.04244152148580987438e-02,
  rb0 = -9.86494292470009928597e-03, rb1 = -7.99283237680523006574e-01, rb2 = -1.77579549177547519889e+01,
  rb3 = -1.60636384855821916062e+02, rb4 = -6.37566443368389627722e+02, rb5 = -1.02509513161107724954e+03,
  rb6 = -4.83519191608651397019e+02,
  sb1 = 3.03380607434824582924e+01, sb2 = 3.25792512996573918826e+02, sb3 = 1.53672958608443695994e+03,
  sb4 = 3.19985821950859553908e+03, sb5 = 2.55305040643316442583e+03, sb6 = 4.74528541206955367215e+02,
  sb7 = -2.24409524465858183362e+01;

export function erfc(x) {
  const hx = highWord(x);
  const ix = hx & 0x7fffffff;
  if (ix >= 0x7ff00000) return (((hx >>> 31) << 1) + 1 / x);   // NaN → NaN, +∞ → 0, −∞ → 2
  if (ix < 0x3feb0000) {                                        // |x| < 0.84375
    if (ix < 0x3c700000) return 1 - x;
    const z = x * x;
    const r = pp0 + z * (pp1 + z * (pp2 + z * (pp3 + z * pp4)));
    const s = 1 + z * (qq1 + z * (qq2 + z * (qq3 + z * (qq4 + z * qq5))));
    const y = r / s;
    if (hx < 0x3fd00000) return 1 - (x + x * y);               // x < 1/4
    let rr = x * y;
    rr += (x - 0.5);
    return 0.5 - rr;
  }
  if (ix < 0x3ff40000) {                                        // 0.84375 ≤ |x| < 1.25
    const s = Math.abs(x) - 1;
    const P = pa0 + s * (pa1 + s * (pa2 + s * (pa3 + s * (pa4 + s * (pa5 + s * pa6)))));
    const Q = 1 + s * (qa1 + s * (qa2 + s * (qa3 + s * (qa4 + s * (qa5 + s * qa6)))));
    if (hx >= 0) return (1 - erx) - P / Q;
    return 1 + (erx + P / Q);
  }
  if (ix < 0x403c0000) {                                        // |x| < 28
    const ax = Math.abs(x);
    const s = 1 / (ax * ax);
    let R, S;
    if (ix < 0x4006db6d) {                                      // |x| < 1/0.35
      R = ra0 + s * (ra1 + s * (ra2 + s * (ra3 + s * (ra4 + s * (ra5 + s * (ra6 + s * ra7))))));
      S = 1 + s * (sa1 + s * (sa2 + s * (sa3 + s * (sa4 + s * (sa5 + s * (sa6 + s * (sa7 + s * sa8)))))));
    } else {
      if (hx < 0 && ix >= 0x40180000) return 2;                 // x < −6
      R = rb0 + s * (rb1 + s * (rb2 + s * (rb3 + s * (rb4 + s * (rb5 + s * rb6)))));
      S = 1 + s * (sb1 + s * (sb2 + s * (sb3 + s * (sb4 + s * (sb5 + s * (sb6 + s * sb7))))));
    }
    const z = zeroLowWord(ax);
    const r = Math.exp(-z * z - 0.5625) * Math.exp((z - ax) * (z + ax) + R / S);
    return hx > 0 ? r / ax : 2 - r / ax;
  }
  return hx > 0 ? 0 : 2;
}

/** p-valor (una cola) de H0: media ≤ 0. Aproximación normal del estadístico t (n ≥ 30). */
function pValueOneSided(mean, std, n) {
  if (n < 2 || std <= 0) return null;
  const t = mean / (std / Math.sqrt(n));
  return 0.5 * erfc(t / Math.SQRT2);
}

function streak(losses) {
  let best = 0, cur = 0;
  for (const x of losses) { cur = x ? cur + 1 : 0; if (cur > best) best = cur; }
  return best;
}

export function tradeStats(trades) {
  const n = trades.length;
  if (n === 0) return { n: 0 };
  const r = trades.map((t) => t.r_net);
  const pnl = trades.map((t) => t.pnl);
  const wins = r.map((x) => x > 0);
  const gp = fsumArray(pnl.filter((x) => x > 0));
  const gl = -fsumArray(pnl.filter((x) => x <= 0));
  const std = n > 1 ? fstd(r, 1) : 0.0;
  const mean = fmean(r);
  const winR = r.filter((x, i) => wins[i]);
  const lossR = r.filter((x, i) => !wins[i]);
  const nWins = winR.length;
  return {
    n,
    win_rate: nWins / n * 100,
    avg_win_r: nWins ? fmean(winR) : 0.0,
    avg_loss_r: lossR.length ? fmean(lossR) : 0.0,
    expectancy_r: mean,
    total_r: fsumArray(r),
    profit_factor: gl > 0 ? gp / gl : null,
    net_pnl: fsumArray(pnl),
    best_r: Math.max(...r),
    worst_r: Math.min(...r),
    max_loss_streak: streak(wins.map((w) => !w)),
    avg_bars: fmean(trades.map((t) => t.bars)),
    sqn: std > 0 ? Math.sqrt(Math.min(n, 100)) * mean / std : null,
    t_stat: std > 0 ? mean / (std / Math.sqrt(n)) : null,
    p_value: pValueOneSided(mean, std, n),
  };
}

export function equityStats(times, equity, close, initial, annDays, inPos) {
  const n = equity.length;
  // Remuestreo diario (último valor de cada día UTC con datos) y rendimientos
  const daily = [];
  let lastDay = null;
  for (let i = 0; i < n; i++) {
    const d = Math.floor(times[i] / 86400);
    if (d !== lastDay) { daily.push(equity[i]); lastDay = d; } else daily[daily.length - 1] = equity[i];
  }
  const rv = [];
  for (let i = 1; i < daily.length; i++) rv.push(daily[i] / daily[i - 1] - 1);
  let sharpe = null, sortino = null;
  if (rv.length > 10 && fstd(rv) > 0) {
    sharpe = fmean(rv) / fstd(rv) * Math.sqrt(annDays);
    const downside = rv.filter((x) => x < 0);
    if (downside.length > 1 && fstd(downside) > 0) {
      sortino = fmean(rv) / Math.sqrt(fmean(downside.map((x) => x * x))) * Math.sqrt(annDays);
    }
  }
  const dd = new Float64Array(n);
  let peak = -Infinity, maxDd = Infinity;
  for (let i = 0; i < n; i++) {
    if (equity[i] > peak) peak = equity[i];
    dd[i] = equity[i] / peak - 1.0;
    if (dd[i] < maxDd) maxDd = dd[i];
  }
  const years = Math.max(Math.floor((times[n - 1] - times[0]) / 86400) / 365.25, 1e-9);
  const final = equity[n - 1];
  const cagr = final > 0 ? Math.pow(final / initial, 1 / years) - 1 : -1.0;
  const bh = new Float64Array(n);
  let bhPeak = -Infinity, bhMaxDd = Infinity;
  for (let i = 0; i < n; i++) {
    bh[i] = close[i] / close[0] * initial;
    if (bh[i] > bhPeak) bhPeak = bh[i];
    const x = bh[i] / bhPeak - 1.0;
    if (x < bhMaxDd) bhMaxDd = x;
  }
  let inCount = 0;
  for (let i = 0; i < n; i++) inCount += inPos[i] ? 1 : 0;
  const maxDdPct = maxDd * 100;
  return {
    initial,
    final_equity: final,
    total_return_pct: (final / initial - 1) * 100,
    cagr_pct: cagr * 100,
    max_dd_pct: maxDdPct,
    calmar: maxDdPct < 0 ? cagr * 100 / Math.abs(maxDdPct) : null,
    sharpe,
    sortino,
    exposure_pct: inCount / n * 100,
    years,
    bh_return_pct: (bh[n - 1] / initial - 1) * 100,
    bh_max_dd_pct: bhMaxDd * 100,
    dd_series: Float64Array.from(dd, (x) => x * 100),
    bh_series: bh,
  };
}

/** Divide por fecha: primer (100-oos)% del histórico = in-sample; resto = out-of-sample. */
export function splitStats(trades, times, oosPct) {
  const n = times.length;
  let cutI = Math.trunc(n * (1 - oosPct / 100.0));
  cutI = Math.min(Math.max(cutI, 1), n - 1);
  const cutT = times[cutI];
  return {
    cut_time: cutT,
    oos_pct: oosPct,
    in_sample: tradeStats(trades.filter((t) => t.entry_time < cutT)),
    out_of_sample: tradeStats(trades.filter((t) => t.entry_time >= cutT)),
  };
}

export function breakdown(trades) {
  const out = {
    Largos: tradeStats(trades.filter((t) => t.dir === 1)),
    Cortos: tradeStats(trades.filter((t) => t.dir === -1)),
    Tendencia: tradeStats(trades.filter((t) => t.setup === 'Tendencia')),
    'Reversión': tradeStats(trades.filter((t) => t.setup === 'Reversión')),
  };
  const reasons = {};
  for (const t of trades) reasons[t.reason] = (reasons[t.reason] || 0) + 1;
  out.exit_reasons = reasons;
  return out;
}

// ── Monte Carlo ─────────────────────────────────────────────────────────────

/** Generador pseudoaleatorio con semilla (xoshiro128**, sembrado con splitmix32). */
export function makeRng(seed = 42) {
  let s = seed >>> 0;
  const sm = () => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
  let a = sm(), b = sm(), c = sm(), d = sm();
  const next = () => {
    const r = Math.imul(rotl(Math.imul(b, 5), 7), 9) >>> 0;
    const tt = b << 9;
    c ^= a; d ^= b; b ^= c; a ^= d; c ^= tt; d = rotl(d, 11);
    return r;
  };
  const rotl = (x, k) => (x << k) | (x >>> (32 - k));
  return {
    /** Entero uniforme en [0, n) sin sesgo (rechazo). */
    int(n) {
      const lim = Math.floor(4294967296 / n) * n;
      let x;
      do { x = next(); } while (x >= lim);
      return x % n;
    },
  };
}

/** np.percentile(a, q) con interpolación lineal (método por defecto de numpy). */
export function percentile(sorted, q) {
  const n = sorted.length;
  const vi = (q / 100) * (n - 1);
  const lo = Math.floor(vi);
  const hi = Math.min(lo + 1, n - 1);
  const g = vi - lo;
  const a = sorted[lo], b = sorted[hi];
  const diff = b - a;
  return g >= 0.5 ? b - diff * (1 - g) : a + diff * g;
}

/** np.histogram(a, bins) con bins uniformes. */
export function histogram(a, bins = 30) {
  let first = Infinity, last = -Infinity;
  for (const x of a) { if (x < first) first = x; if (x > last) last = x; }
  if (first === last) { first -= 0.5; last += 0.5; }
  const edges = new Array(bins + 1);
  const step = (last - first) / bins;
  for (let k = 0; k <= bins; k++) edges[k] = k * step + first;
  edges[bins] = last;
  const counts = new Array(bins).fill(0);
  const denom = last - first;
  for (const x of a) {
    let idx = Math.trunc(((x - first) / denom) * bins);
    if (idx === bins) idx -= 1;
    if (x < edges[idx]) idx -= 1;
    if (idx !== bins - 1 && x >= edges[idx + 1]) idx += 1;
    counts[idx]++;
  }
  return { counts, edges };
}

/**
 * Remuestreo con reemplazo de las operaciones (bootstrap). Devuelve la distribución
 * del drawdown máximo (% compuesto y en R), de la racha de pérdidas y del resultado final.
 * `indexSource(sim, j)` permite inyectar los índices (lo usan las pruebas de paridad).
 */
export function monteCarlo(trades, sims = 5000, seed = 42, indexSource = null) {
  const n = trades.length;
  if (n < 10) return null;
  sims = Math.trunc(Math.min(Math.max(sims, 500), 20000));
  if (indexSource && indexSource.sims) sims = indexSource.sims;
  const r = trades.map((t) => t.r_net);
  const ret = trades.map((t) => t.ret_pct / 100.0);
  const rng = makeRng(seed);
  const pick = indexSource ? indexSource.get : () => rng.int(n);

  const step = Math.max(1, Math.floor(n / 150));
  const cols = [];
  for (let j = 0; j < n; j += step) cols.push(j);
  if (cols[cols.length - 1] !== n - 1) cols.push(n - 1);
  const colGrowth = cols.map(() => new Float64Array(sims));
  const colPos = new Int32Array(n).fill(-1);
  cols.forEach((j, k) => { colPos[j] = k; });

  const ddPct = new Float64Array(sims), finalPct = new Float64Array(sims), ddR = new Float64Array(sims), best = new Float64Array(sims);
  for (let s = 0; s < sims; s++) {
    let g = 1.0, peak = 1.0, maxDd = -Infinity;
    let cum = 0.0, peakR = 0.0, maxDdR = -Infinity;
    let cur = 0, bst = 0;
    for (let j = 0; j < n; j++) {
      const k = pick(s, j);
      g *= 1.0 + ret[k];
      const gp = Math.max(g, 1.0);
      if (gp > peak) peak = gp;
      const dd = 1.0 - g / peak;
      if (dd > maxDd) maxDd = dd;
      cum += r[k];
      const cp = Math.max(cum, 0.0);
      if (cp > peakR) peakR = cp;
      const dr = peakR - cum;
      if (dr > maxDdR) maxDdR = dr;
      if (r[k] <= 0) { cur += 1; if (cur > bst) bst = cur; } else cur = 0;
      if (colPos[j] >= 0) colGrowth[colPos[j]][s] = g;
    }
    ddPct[s] = maxDd * 100.0;
    finalPct[s] = (g - 1.0) * 100.0;
    ddR[s] = maxDdR;
    best[s] = bst;
  }
  const sorted = (a) => Float64Array.from(a).sort();
  const sDd = sorted(ddPct), sDdR = sorted(ddR), sBest = sorted(best), sFin = sorted(finalPct);
  const fan = { x: cols.map((j) => j + 1), p5: [], p50: [], p95: [] };
  colGrowth.forEach((col) => {
    const sc = sorted(col);
    fan.p5.push((percentile(sc, 5) - 1) * 100);
    fan.p50.push((percentile(sc, 50) - 1) * 100);
    fan.p95.push((percentile(sc, 95) - 1) * 100);
  });
  let rg = 1.0;
  const realGrowth = ret.map((x) => (rg *= 1.0 + x));
  fan.real = cols.map((j) => (realGrowth[j] - 1) * 100);
  let losses = 0;
  for (const x of finalPct) if (x <= 0) losses++;
  return {
    sims,
    trades: n,
    dd_pct: { p50: percentile(sDd, 50), p95: percentile(sDd, 95), p99: percentile(sDd, 99) },
    dd_r: { p50: percentile(sDdR, 50), p95: percentile(sDdR, 95), p99: percentile(sDdR, 99) },
    loss_streak: { p50: percentile(sBest, 50), p95: percentile(sBest, 95), p99: percentile(sBest, 99) },
    final_pct: { p5: percentile(sFin, 5), p50: percentile(sFin, 50), p95: percentile(sFin, 95) },
    prob_loss: losses / sims * 100,
    hist: histogram(ddPct, 30),
    fan,
  };
}

const fmt = (x, d) => x.toFixed(d);
const sign = (x, d) => (x >= 0 ? '+' : '') + x.toFixed(d);

/** Criterios mínimos del protocolo de validación. */
export function verdict(stats, split, mc) {
  const n = stats.n || 0;
  const pf = stats.profit_factor ?? null;
  const pv = stats.p_value ?? null;
  const oos = split.out_of_sample || {};
  const exp = stats.expectancy_r ?? 0;
  return [
    { ok: n >= 100, text: `Muestra ≥ 100 operaciones (${n})` },
    { ok: pf !== null && pf >= 1.3, text: pf !== null ? `Profit Factor ≥ 1.30 tras costes (${fmt(pf, 2)})` : 'Profit Factor ≥ 1.30 (sin pérdidas o sin datos)' },
    { ok: exp >= 0.15, text: `Expectativa ≥ +0.15R (${sign(exp, 2)}R)` },
    { ok: pv !== null && pv < 0.05, text: pv !== null ? `Media > 0 estadísticamente (p = ${fmt(pv, 4)})` : 'Media > 0 estadísticamente (sin datos)' },
    { ok: mc !== null && mc.final_pct.p5 > 0, text: 'Percentil 5 del Monte Carlo en positivo' + (mc ? ` (${sign(mc.final_pct.p5, 1)}%)` : '') },
    { ok: (oos.n || 0) >= 20 && (oos.expectancy_r ?? -1) > 0, text: `Out-of-sample positivo con ≥ 20 operaciones (${oos.n || 0} ops, ${sign(oos.expectancy_r ?? 0, 2)}R)` },
  ];
}
