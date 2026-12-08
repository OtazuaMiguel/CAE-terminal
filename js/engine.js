// ═════════════════════════════════════════════════════════════════════════════
// Confluence Alpha Engine (CAE) · motor cuantitativo en JavaScript
//
// Port 1:1 de la referencia Python (dev/referencia-python/engine.py), que a su vez
// replica el indicador/estrategia Pine Script v5:
//   · mismas fórmulas (ta.rma de Wilder, ta.dmi, KAMA, ta.percentrank, pivotes...),
//   · mismos 6 pilares y pesos (Régimen 20 · HTF 15 · Estructura 20 · Momentum 15 ·
//     Volumen 15 · Volatilidad 15), misma renormalización y mismos filtros duros,
//   · misma máquina de estados (una posición a la vez, stop primero si stop y objetivo
//     caen en la misma vela, BE tras TP1, stop a TP1 tras TP2, stop temporal, invalidación).
//
// Sin repintado: cada valor de la barra i depende solo de datos ≤ i. La HTF usa solo
// velas superiores YA CERRADAS. tests/parity.test.mjs lo verifica recalculando sobre
// historiales truncados y comparando bit a bit con la referencia Python.
// ═════════════════════════════════════════════════════════════════════════════
import {
  nan, nz, shift, rollingSum, sma, stdev, lowest, highest, atr, dmi, percentrank, pivots,
  anyLast, clamp01, pineRound, htfValues, nanMedian, isNum,
} from './indicators.js';

// ── Parámetros (idénticos a los valores por defecto del indicador Pine) ─────
export const DEFAULT_PARAMS = Object.freeze({
  // ① General
  direction: 'Ambas',                 // Ambas · Solo largos · Solo cortos
  mode: 'Adaptativo',                 // Adaptativo · Solo tendencia · Solo reversión
  min_score: 70,
  atr_len: 14,
  // ② Régimen
  adx_len: 14, adx_trend: 25.0, adx_range: 20.0,
  er_len: 10, kama_fast: 2, kama_slow: 30, slope_len: 5, slope_min: 0.5,
  vol_block: true, vol_plen: 144, vol_pmax: 95.0,
  // ③ HTF
  htf_mode: 'Bloquear solo contraria', // · Obligatoria (alineada) · Solo puntuación · Desactivado
  htf_len: 21,
  // ④ Gatillos
  piv_len: 5, use_bos: true, use_sweep: true, range_len: 21, fvg_min: 0.25,
  // ⑤ Ortogonales
  mom_len: 13, sig_len: 55, bb_len: 20, bb_mult: 2.0, kc_mult: 1.5, rvol_len: 20, atr_fast: 5, atr_slow: 34,
  // ⑥ Riesgo
  sl_mode: 'Híbrido',                 // Híbrido · ATR · Estructura
  sl_atr: 2.0, sl_look: 5, sl_buf: 0.25, sl_min: 1.0, sl_max: 3.0,
  tp1_r: 2.0, tp2_r: 3.0, tp3_r: 5.0, tp1_pct: 33, tp2_pct: 33,
  be: true, trail: true, time_stop: 34, inval: true,
  equity: 10000.0, risk_pct: 1.0, max_lev: 3.0,
  // Costes (% por lado). null = perfil por defecto de la clase de activo
  commission_pct: null, slippage_pct: null,
  // ⑦ Modo de cuenta (reglas del instrumento que se va a operar)
  account_mode: 'CFD (largos y cortos)',  // · Invest (solo largos, sin apalancamiento)
  // ⑧ Salidas. Por defecto, las del indicador original (TP parciales + BE)
  exit_mode: 'Clásico (TP parciales)',    // · Híbrido (TP1 + trailing ATR) · Trailing ATR (sin TP)
  trail_act_r: 1.5,                       // el trailing solo se activa con ≥ +1.5R de excursión a favor
  trail_atr: 3.0,                         // Chandelier: extremo desde la entrada − 3 × ATR
  // ⑨ Microestructura (todo apagado por defecto)
  sess_skip_open: 0,                      // velas bloqueadas tras cada apertura de sesión (solo 1H/4H)
  sess_block: '',                         // horas UTC bloqueadas, p. ej. "21-23,0"
  wick_max: 0.0,                          // mecha de rechazo en contra > wick_max × ATR → penalización
  spread_max: 0.0,                        // spread implícito (Corwin-Schultz) > spread_max × ATR → penalización
  spread_len: 20,
  pen_pts: 10,                            // puntos que se suman al umbral por cada penalización
  // ⑩ Umbral adaptativo (apagado por defecto)
  thr_adapt: false,
  thr_vol_rank: 80.0,                     // percentil de ATR% a partir del cual se exige más
  thr_vol_add: 5,
  thr_htf_adj: 5,                         // − con HTF a favor, + con HTF en contra
});

export const ACCOUNT_MODES = ['CFD (largos y cortos)', 'Invest (solo largos, sin apalancamiento)'];
export const EXIT_MODES = ['Clásico (TP parciales)', 'Híbrido (TP1 + trailing ATR)', 'Trailing ATR (sin TP)'];
export const isInvest = (p) => p.account_mode === ACCOUNT_MODES[1];

const INT_KEYS = new Set(['min_score', 'atr_len', 'adx_len', 'er_len', 'kama_fast', 'kama_slow', 'slope_len', 'vol_plen',
  'htf_len', 'piv_len', 'range_len', 'mom_len', 'sig_len', 'bb_len', 'rvol_len', 'atr_fast', 'atr_slow', 'sl_look',
  'tp1_pct', 'tp2_pct', 'time_stop', 'sess_skip_open', 'spread_len', 'pen_pts', 'thr_vol_add', 'thr_htf_adj']);

/** "21-23,0" → conjunto de horas UTC bloqueadas. Lanza error si el formato no es válido. */
export function parseHours(s) {
  const out = new Set();
  const txt = String(s || '').trim();
  if (!txt) return out;
  for (const part of txt.split(',')) {
    const m = part.trim().match(/^(\d{1,2})(?:\s*-\s*(\d{1,2}))?$/);
    if (!m) throw new Error(`Horas bloqueadas no válidas: "${part.trim()}" (formato: 21-23,0)`);
    const a = Number(m[1]), b = m[2] === undefined ? a : Number(m[2]);
    if (a > 23 || b > 23) throw new Error('Las horas bloqueadas van de 0 a 23 (UTC)');
    if (a <= b) for (let x = a; x <= b; x++) out.add(x);
    else { for (let x = a; x <= 23; x++) out.add(x); for (let x = 0; x <= b; x++) out.add(x); }
  }
  return out;
}

/** Equivalente a Params.from_dict + validate. */
export function makeParams(d) {
  const p = { ...DEFAULT_PARAMS };
  if (d) {
    for (const k of Object.keys(DEFAULT_PARAMS)) {
      const val = d[k];
      if (val === undefined || val === null || val === '') continue;
      const cur = DEFAULT_PARAMS[k];
      if (typeof cur === 'boolean') p[k] = typeof val === 'boolean' ? val : ['1', 'true', 'sí', 'si', 'on'].includes(String(val).toLowerCase());
      else if (INT_KEYS.has(k)) p[k] = Math.trunc(Number(val));
      else if (typeof cur === 'number' || k === 'commission_pct' || k === 'slippage_pct') p[k] = Number(val);
      else p[k] = val;
      if (typeof p[k] === 'number' && !Number.isFinite(p[k])) throw new Error(`Parámetro no numérico: ${k}`);
    }
  }
  validateParams(p);
  return p;
}

export function validateParams(p) {
  if (!['Ambas', 'Solo largos', 'Solo cortos'].includes(p.direction)) throw new Error('direction no válida');
  if (!['Adaptativo', 'Solo tendencia', 'Solo reversión'].includes(p.mode)) throw new Error('mode no válido');
  if (!['Bloquear solo contraria', 'Obligatoria (alineada)', 'Solo puntuación', 'Desactivado'].includes(p.htf_mode)) throw new Error('htf_mode no válido');
  if (!['Híbrido', 'ATR', 'Estructura'].includes(p.sl_mode)) throw new Error('sl_mode no válido');
  if (!(p.tp1_pct >= 0 && p.tp1_pct <= 60 && p.tp2_pct >= 0 && p.tp2_pct <= 40)) throw new Error('Los % de cierre parcial deben ser TP1 ≤ 60 y TP2 ≤ 40');
  if (!(p.risk_pct >= 0.05 && p.risk_pct <= 5)) throw new Error('El riesgo por operación debe estar entre 0.05% y 5%');
  if (p.bb_mult <= 1.0) throw new Error('Bollinger · desviaciones debe ser > 1');
  for (const name of ['atr_len', 'adx_len', 'er_len', 'piv_len', 'mom_len', 'sig_len', 'bb_len', 'rvol_len', 'atr_fast', 'atr_slow', 'range_len', 'sl_look', 'vol_plen', 'htf_len', 'slope_len', 'spread_len']) {
    if (p[name] < 1) throw new Error(`${name} debe ser ≥ 1`);
  }
  if (!ACCOUNT_MODES.includes(p.account_mode)) throw new Error('account_mode no válido');
  if (!EXIT_MODES.includes(p.exit_mode)) throw new Error('exit_mode no válido');
  if (isInvest(p) && p.direction === 'Solo cortos') throw new Error('En modo Invest (solo largos) no se puede elegir «Solo cortos».');
  if (!(p.trail_act_r >= 0 && p.trail_atr > 0)) throw new Error('Trailing: activación ≥ 0R y múltiplo de ATR > 0');
  if (p.sess_skip_open < 0 || p.wick_max < 0 || p.spread_max < 0 || p.pen_pts < 0 || p.thr_vol_add < 0 || p.thr_htf_adj < 0) {
    throw new Error('Los filtros de microestructura y del umbral adaptativo no admiten valores negativos');
  }
  parseHours(p.sess_block);
}

// Segundos de la vela base a partir de su HTF (misma tabla que config.TIMEFRAMES)
const BASE_SEC = { '4H': 3600, '1D': 14400, '1W': 86400 };
const CS_K = 3.0 - 2.0 * Math.SQRT2;

export const REGIME_TEXT = { 1: 'TENDENCIA ALCISTA', '-1': 'TENDENCIA BAJISTA', 0: 'RANGO', 2: 'TRANSICIÓN', 3: 'VOLATILIDAD EXTREMA' };

// Helpers vectoriales pequeños
const map = (n, f) => { const o = new Float64Array(n); for (let i = 0; i < n; i++) o[i] = f(i); return o; };
const mapB = (n, f) => { const o = new Uint8Array(n); for (let i = 0; i < n; i++) o[i] = f(i) ? 1 : 0; return o; };

/** Tick mínimo aproximado a partir del nivel de precios. */
export function minTick(c) {
  const ref = c.length ? nanMedian(c.subarray(Math.max(0, c.length - 500))) : 1.0;
  if (ref >= 1000) return 0.01;
  if (ref >= 10) return 0.001;
  if (ref >= 1) return 0.00001;
  return 1e-8;
}

// ═════════════════════════════════════════════════════════════════════════════
// Indicadores, régimen, estructura y puntuación
// data = { t: Float64Array(seg. Unix), o, h, l, c, v: Float64Array }
// ═════════════════════════════════════════════════════════════════════════════
export function computeCore(data, p, htf) {
  const { t, o, h, l, c } = data;
  const v = data.v;
  const n = c.length;

  // 3 · Volatilidad base
  const a = atr(h, l, c, p.atr_len);
  const atrPct = map(n, (i) => a[i] / c[i] * 100.0);
  const atrRank = percentrank(atrPct, p.vol_plen);
  const volExtrem = mapB(n, (i) => p.vol_block && atrRank[i] >= p.vol_pmax);
  const atrF = atr(h, l, c, p.atr_fast);
  const atrS = atr(h, l, c, p.atr_slow);
  const atrRatio = map(n, (i) => atrF[i] / atrS[i]);

  // 4 · Régimen: ADX + KAMA
  const { adx } = dmi(h, l, c, p.adx_len, p.adx_len);
  const cEr = shift(c, p.er_len);
  const absDiff = map(n, (i) => (i === 0 ? NaN : Math.abs(c[i] - c[i - 1])));
  const erDen = rollingSum(absDiff, p.er_len);
  const er = nz(map(n, (i) => Math.abs(c[i] - cEr[i]) / erDen[i]), 0.0);
  const fastSc = 2.0 / (p.kama_fast + 1);
  const slowSc = 2.0 / (p.kama_slow + 1);
  const sc = map(n, (i) => { const s = er[i] * (fastSc - slowSc) + slowSc; return s * s; });
  const kama = new Float64Array(n);
  if (n) kama[0] = c[0];
  for (let i = 1; i < n; i++) kama[i] = kama[i - 1] + sc[i] * (c[i] - kama[i - 1]);
  const kamaPrev = shift(kama, p.slope_len);
  const kamaSlope = nz(map(n, (i) => (kama[i] - kamaPrev[i]) / a[i]), 0.0);

  const regime = new Int8Array(n);
  let prev = 2;
  for (let i = 0; i < n; i++) {
    const trendUp = adx[i] >= p.adx_trend && kamaSlope[i] >= p.slope_min && c[i] > kama[i];
    const trendDn = adx[i] >= p.adx_trend && kamaSlope[i] <= -p.slope_min && c[i] < kama[i];
    const rangeRaw = adx[i] < p.adx_range;
    let nw;
    if (trendUp) nw = 1;
    else if (trendDn) nw = -1;
    else if (rangeRaw) nw = 0;
    else if (prev === 1 && kamaSlope[i] > 0 && c[i] > kama[i]) nw = 1;
    else if (prev === -1 && kamaSlope[i] < 0 && c[i] < kama[i]) nw = -1;
    else nw = 2;
    prev = volExtrem[i] ? 3 : nw;
    regime[i] = prev;
  }

  // 5 · HTF (solo velas superiores cerradas)
  const { hClose, hEma, hEmaPrev } = htfValues(t, c, htf, p.htf_len);
  const htfActive = p.htf_mode !== 'Desactivado';
  const htfBull = mapB(n, (i) => hClose[i] > hEma[i] && hEma[i] > hEmaPrev[i]);
  const htfBear = mapB(n, (i) => hClose[i] < hEma[i] && hEma[i] < hEmaPrev[i]);
  const htfState = new Int8Array(n);
  for (let i = 0; i < n; i++) htfState[i] = htfActive ? (htfBull[i] ? 1 : htfBear[i] ? -1 : 0) : 0;

  // 6 · Estructura y liquidez (un nivel solo se rompe/barre una vez)
  const { ph, pl } = pivots(h, l, p.piv_len, p.piv_len);
  const bosUp = new Uint8Array(n), bosDn = new Uint8Array(n);
  const sweepLow = new Uint8Array(n), sweepHigh = new Uint8Array(n);
  const bullStruct = new Uint8Array(n), bearStruct = new Uint8Array(n);
  const lastPhArr = nan(n), lastPlArr = nan(n);
  let lastPh = NaN, prevPh = NaN, lastPl = NaN, prevPl = NaN;
  let phUsed = false, plUsed = false;
  for (let i = 0; i < n; i++) {
    if (isNum(ph[i])) { prevPh = lastPh; lastPh = ph[i]; phUsed = false; }
    if (isNum(pl[i])) { prevPl = lastPl; lastPl = pl[i]; plUsed = false; }
    bullStruct[i] = lastPh > prevPh && lastPl > prevPl ? 1 : 0;
    bearStruct[i] = lastPh < prevPh && lastPl < prevPl ? 1 : 0;
    const hasPh = isNum(lastPh), hasPl = isNum(lastPl);
    const bu = !phUsed && hasPh && c[i] > lastPh;
    const bd = !plUsed && hasPl && c[i] < lastPl;
    const sl = !plUsed && hasPl && l[i] < lastPl && c[i] > lastPl;
    const sh = !phUsed && hasPh && h[i] > lastPh && c[i] < lastPh;
    if (bu || sh) phUsed = true;
    if (bd || sl) plUsed = true;
    bosUp[i] = bu ? 1 : 0; bosDn[i] = bd ? 1 : 0; sweepLow[i] = sl ? 1 : 0; sweepHigh[i] = sh ? 1 : 0;
    lastPhArr[i] = lastPh; lastPlArr[i] = lastPl;
  }

  const rangeLow = shift(lowest(l, p.range_len), 1);
  const rangeHigh = shift(highest(h, p.range_len), 1);
  const mrSweepLow = mapB(n, (i) => l[i] < rangeLow[i] && c[i] > rangeLow[i]);
  const mrSweepHigh = mapB(n, (i) => h[i] > rangeHigh[i] && c[i] < rangeHigh[i]);

  const fvgUp = mapB(n, (i) => i >= 2 && l[i] > h[i - 2] && (l[i] - h[i - 2]) >= p.fvg_min * a[i] && c[i - 1] > o[i - 1]);
  const fvgDn = mapB(n, (i) => i >= 2 && h[i] < l[i - 2] && (l[i - 2] - h[i]) >= p.fvg_min * a[i] && c[i - 1] < o[i - 1]);
  const fvgUpRec = anyLast(fvgUp, 3);
  const fvgDnRec = anyLast(fvgDn, 3);

  // 7 · Ortogonales
  const dc = map(n, (i) => (i === 0 ? NaN : c[i] - c[i - 1]));
  const sigma = stdev(dc, p.sig_len);
  const cMom = shift(c, p.mom_len);
  const sqrtMom = Math.sqrt(p.mom_len);
  const mz = map(n, (i) => (sigma[i] > 0 ? (c[i] - cMom[i]) / (sigma[i] * sqrtMom) : 0.0));
  const bbBasis = sma(c, p.bb_len);
  const bbDev = stdev(c, p.bb_len);
  const zp = map(n, (i) => (bbDev[i] > 0 ? (c[i] - bbBasis[i]) / bbDev[i] : 0.0));
  const kcAtr = atr(h, l, c, p.bb_len);
  const sqzOn = mapB(n, (i) => {
    const bbUp = bbBasis[i] + p.bb_mult * bbDev[i];
    const bbLo = bbBasis[i] - p.bb_mult * bbDev[i];
    const kcUp = bbBasis[i] + p.kc_mult * kcAtr[i];
    const kcLo = bbBasis[i] - p.kc_mult * kcAtr[i];
    return bbUp < kcUp && bbLo > kcLo;
  });
  const sqzFire = mapB(n, (i) => i > 0 && sqzOn[i - 1] && !sqzOn[i]);
  const sqzRec = anyLast(sqzFire, 3);
  const fmin = (x, y) => (x !== x ? y : y !== y ? x : Math.min(x, y));
  const fmax = (x, y) => (x !== x ? y : y !== y ? x : Math.max(x, y));
  const zMin3 = map(n, (i) => (i < 2 ? NaN : fmin(zp[i], fmin(zp[i - 1], zp[i - 2]))));
  const zMax3 = map(n, (i) => (i < 2 ? NaN : fmax(zp[i], fmax(zp[i - 1], zp[i - 2]))));

  const vz = nz(v);
  const volSma = sma(vz, p.rvol_len);
  const volAvail = mapB(n, (i) => volSma[i] > 0);
  const rvol = map(n, (i) => (volAvail[i] ? vz[i] / volSma[i] : NaN));
  const clv = map(n, (i) => (h[i] > l[i] ? ((c[i] - l[i]) - (h[i] - c[i])) / (h[i] - l[i]) : 0.0));

  // 8 · Puntuación (6 pilares) con renormalización
  const maxPts = map(n, (i) => 100.0 - (htfActive ? 0.0 : 15.0) - (volAvail[i] ? 0.0 : 15.0));
  const P = {
    regTl: new Float64Array(n), regTs: new Float64Array(n), regM: new Float64Array(n),
    htfTl: new Float64Array(n), htfTs: new Float64Array(n), htfMl: new Float64Array(n), htfMs: new Float64Array(n),
    strTl: new Float64Array(n), strTs: new Float64Array(n), strMl: new Float64Array(n), strMs: new Float64Array(n),
    momTl: new Float64Array(n), momTs: new Float64Array(n), extMl: new Float64Array(n), extMs: new Float64Array(n),
    volL: new Float64Array(n), volS: new Float64Array(n),
    vltTl: new Float64Array(n), vltTs: new Float64Array(n), vltM: new Float64Array(n),
  };
  const scoreTl = new Float64Array(n), scoreTs = new Float64Array(n), scoreMl = new Float64Array(n), scoreMs = new Float64Array(n);
  const scoreLong = new Float64Array(n), scoreShort = new Float64Array(n);
  const trigTl = new Uint8Array(n), trigTs = new Uint8Array(n);
  const bm1 = p.bb_mult - 1.0;

  for (let i = 0; i < n; i++) {
    const rg = regime[i];
    P.regTl[i] = rg === 1 ? 20.0 : (rg === 2 && kamaSlope[i] > 0 && c[i] > kama[i]) ? 8.0 : 0.0;
    P.regTs[i] = rg === -1 ? 20.0 : (rg === 2 && kamaSlope[i] < 0 && c[i] < kama[i]) ? 8.0 : 0.0;
    P.regM[i] = rg === 0 ? 20.0 : 0.0;
    if (htfActive) {
      const hs = htfState[i];
      P.htfTl[i] = hs === 1 ? 15.0 : hs === 0 ? 5.0 : 0.0;
      P.htfTs[i] = hs === -1 ? 15.0 : hs === 0 ? 5.0 : 0.0;
      P.htfMl[i] = hs === 1 ? 15.0 : hs === 0 ? 10.0 : 0.0;
      P.htfMs[i] = hs === -1 ? 15.0 : hs === 0 ? 10.0 : 0.0;
    }
    trigTl[i] = (p.use_bos && bosUp[i]) || (p.use_sweep && sweepLow[i]) ? 1 : 0;
    trigTs[i] = (p.use_bos && bosDn[i]) || (p.use_sweep && sweepHigh[i]) ? 1 : 0;
    P.strTl[i] = (trigTl[i] ? 12.0 : 0.0) + (bullStruct[i] || fvgUpRec[i] ? 8.0 : 0.0);
    P.strTs[i] = (trigTs[i] ? 12.0 : 0.0) + (bearStruct[i] || fvgDnRec[i] ? 8.0 : 0.0);
    P.strMl[i] = (mrSweepLow[i] ? 12.0 : 0.0) + (c[i] > o[i] ? 8.0 : 0.0);
    P.strMs[i] = (mrSweepHigh[i] ? 12.0 : 0.0) + (c[i] < o[i] ? 8.0 : 0.0);

    P.momTl[i] = clamp01(mz[i] / 1.5) * 15.0 * (mz[i] > 3.0 ? 0.5 : 1.0);
    P.momTs[i] = clamp01(-mz[i] / 1.5) * 15.0 * (mz[i] < -3.0 ? 0.5 : 1.0);
    P.extMl[i] = clamp01((-zMin3[i] - 1.0) / bm1) * 15.0;
    P.extMs[i] = clamp01((zMax3[i] - 1.0) / bm1) * 15.0;

    P.volL[i] = volAvail[i] ? clamp01(rvol[i] - 1.0) * 10.0 + (clv[i] > 0.25 ? 5.0 : 0.0) : 0.0;
    P.volS[i] = volAvail[i] ? clamp01(rvol[i] - 1.0) * 10.0 + (clv[i] < -0.25 ? 5.0 : 0.0) : 0.0;

    P.vltTl[i] = sqzRec[i] && mz[i] > 0 ? 15.0 : atrRatio[i] >= 1.0 ? 8.0 : 0.0;
    P.vltTs[i] = sqzRec[i] && mz[i] < 0 ? 15.0 : atrRatio[i] >= 1.0 ? 8.0 : 0.0;
    P.vltM[i] = clamp01((1.6 - (isNum(atrRatio[i]) ? atrRatio[i] : 1.6)) / 0.4) * 15.0;

    const mp = maxPts[i];
    scoreTl[i] = pineRound((P.regTl[i] + P.htfTl[i] + P.strTl[i] + P.momTl[i] + P.volL[i] + P.vltTl[i]) / mp * 100.0);
    scoreTs[i] = pineRound((P.regTs[i] + P.htfTs[i] + P.strTs[i] + P.momTs[i] + P.volS[i] + P.vltTs[i]) / mp * 100.0);
    scoreMl[i] = pineRound((P.regM[i] + P.htfMl[i] + P.strMl[i] + P.extMl[i] + P.volL[i] + P.vltM[i]) / mp * 100.0);
    scoreMs[i] = pineRound((P.regM[i] + P.htfMs[i] + P.strMs[i] + P.extMs[i] + P.volS[i] + P.vltM[i]) / mp * 100.0);
    scoreLong[i] = rg === 0 ? scoreMl[i] : scoreTl[i];
    scoreShort[i] = rg === 0 ? scoreMs[i] : scoreTs[i];
  }

  // Corwin-Schultz: spread implícito (fracción del precio) a partir de máximos y mínimos de 2 velas
  const csRaw = nan(n);
  for (let i = 1; i < n; i++) {
    if (!(l[i] > 0 && l[i - 1] > 0)) continue;
    const r0 = Math.log(h[i] / l[i]), r1 = Math.log(h[i - 1] / l[i - 1]);
    const beta = r0 * r0 + r1 * r1;
    const g = Math.log(Math.max(h[i], h[i - 1]) / Math.min(l[i], l[i - 1]));
    const gamma = g * g;
    const alpha = (Math.sqrt(2.0 * beta) - Math.sqrt(beta)) / CS_K - Math.sqrt(gamma / CS_K);
    const ea = Math.exp(alpha);
    csRaw[i] = Math.max(0.0, 2.0 * (ea - 1.0) / (1.0 + ea));
  }

  return {
    atr: a, atr_pct: atrPct, atr_rank: atrRank, vol_extrem: volExtrem, atr_ratio: atrRatio,
    adx, er, kama, kama_slope: kamaSlope, regime,
    htf_state: htfState, htf_bull: htfBull, htf_bear: htfBear, htf_ema: hEma, htf_active: htfActive,
    last_ph: lastPhArr, last_pl: lastPlArr, bos_up: bosUp, bos_dn: bosDn,
    sweep_low: sweepLow, sweep_high: sweepHigh, mr_sweep_low: mrSweepLow, mr_sweep_high: mrSweepHigh,
    bull_struct: bullStruct, bear_struct: bearStruct, fvg_up: fvgUp, fvg_dn: fvgDn,
    mz, zp, sqz_on: sqzOn, rvol, vol_avail: volAvail, clv,
    score_tl: scoreTl, score_ts: scoreTs, score_ml: scoreMl, score_ms: scoreMs,
    score_long: scoreLong, score_short: scoreShort,
    pillars_long: { reg: P.regTl, htf: P.htfTl, str: P.strTl, mom: P.momTl, vol: P.volL, vlt: P.vltTl },
    pillars_short: { reg: P.regTs, htf: P.htfTs, str: P.strTs, mom: P.momTs, vol: P.volS, vlt: P.vltTs },
    pillars_mr_long: { reg: P.regM, htf: P.htfMl, str: P.strMl, mom: P.extMl, vol: P.volL, vlt: P.vltM },
    pillars_mr_short: { reg: P.regM, htf: P.htfMs, str: P.strMs, mom: P.extMs, vol: P.volS, vlt: P.vltM },
    max_pts: maxPts,
    _trig_tl: trigTl, _trig_ts: trigTs, _cs_raw: csRaw,
  };
}

/**
 * Fase 2: filtros de microestructura, umbral efectivo, señales y distancia del stop.
 * Solo usa parámetros "baratos" (umbral, filtros, dirección, stop), así que el Walk-Forward
 * puede reutilizar la fase 1 (indicadores) para muchas combinaciones sin recalcularla.
 */
export function finalizeSignals(core, data, p, htf) {
  const { t, o, h, l, c } = data;
  const n = c.length;
  const a = core.atr, regime = core.regime, htfState = core.htf_state, htfActive = core.htf_active;
  const trigTl = core._trig_tl, trigTs = core._trig_ts;
  const scoreTl = core.score_tl, scoreTs = core.score_ts, scoreMl = core.score_ml, scoreMs = core.score_ms;
  const mrSweepLow = core.mr_sweep_low, mrSweepHigh = core.mr_sweep_high;

  // 9a · Sesiones (solo intradía): velas tras un hueco de sesión y horas UTC bloqueadas
  const baseSec = BASE_SEC[htf] || 86400;
  const intraday = baseSec < 86400;
  const blocked = parseHours(p.sess_block);
  const sessOk = new Uint8Array(n);
  let since = 0;
  for (let i = 0; i < n; i++) {
    if (!intraday) { sessOk[i] = 1; continue; }
    since = i === 0 || (t[i] - t[i - 1]) > 1.5 * baseSec ? 0 : since + 1;
    const hour = Math.floor((((t[i] % 86400) + 86400) % 86400) / 3600);
    sessOk[i] = since >= p.sess_skip_open && !blocked.has(hour) ? 1 : 0;
  }

  // 9b · Mecha de rechazo en contra y spread implícito
  const wickL = mapB(n, (i) => p.wick_max > 0 && (h[i] - Math.max(o[i], c[i])) > p.wick_max * a[i]);
  const wickS = mapB(n, (i) => p.wick_max > 0 && (Math.min(o[i], c[i]) - l[i]) > p.wick_max * a[i]);
  const spreadEst = sma(core._cs_raw, p.spread_len);
  const spreadBad = mapB(n, (i) => p.spread_max > 0 && spreadEst[i] * c[i] > p.spread_max * a[i]);

  // 9c · Umbral efectivo = umbral base + ajuste por volatilidad + ajuste por HTF + penalizaciones
  const thrL = new Float64Array(n), thrS = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let base = p.min_score;
    let adjL = 0, adjS = 0;
    if (p.thr_adapt) {
      if (core.atr_rank[i] >= p.thr_vol_rank) base += p.thr_vol_add;
      if (htfActive) {
        const hs = htfState[i];
        adjL = hs === 1 ? -p.thr_htf_adj : hs === -1 ? p.thr_htf_adj : 0;
        adjS = hs === -1 ? -p.thr_htf_adj : hs === 1 ? p.thr_htf_adj : 0;
      }
    }
    const penBoth = spreadBad[i] ? p.pen_pts : 0;
    thrL[i] = base + adjL + penBoth + (wickL[i] ? p.pen_pts : 0);
    thrS[i] = base + adjS + penBoth + (wickS[i] ? p.pen_pts : 0);
  }

  // 9d · Filtros duros y señales candidatas
  let gateL, gateS;
  if (!htfActive || p.htf_mode === 'Solo puntuación') { gateL = () => true; gateS = () => true; }
  else if (p.htf_mode === 'Obligatoria (alineada)') { gateL = (i) => htfState[i] === 1; gateS = (i) => htfState[i] === -1; }
  else { gateL = (i) => htfState[i] !== -1; gateS = (i) => htfState[i] !== 1; }
  const dirL = p.direction !== 'Solo cortos';
  const dirS = p.direction !== 'Solo largos' && !isInvest(p);
  const useTrend = p.mode !== 'Solo reversión';
  const useMr = p.mode !== 'Solo tendencia';

  const sigTl = mapB(n, (i) => useTrend && regime[i] === 1 && trigTl[i] && gateL(i) && sessOk[i] && scoreTl[i] >= thrL[i]);
  const sigTs = mapB(n, (i) => useTrend && regime[i] === -1 && trigTs[i] && gateS(i) && sessOk[i] && scoreTs[i] >= thrS[i]);
  const sigMl = mapB(n, (i) => useMr && regime[i] === 0 && mrSweepLow[i] && gateL(i) && sessOk[i] && scoreMl[i] >= thrL[i]);
  const sigMs = mapB(n, (i) => useMr && regime[i] === 0 && mrSweepHigh[i] && gateS(i) && sessOk[i] && scoreMs[i] >= thrS[i]);
  const longSig = mapB(n, (i) => dirL && (sigTl[i] || sigMl[i]) && isNum(a[i]));
  const shortSig = mapB(n, (i) => dirS && (sigTs[i] || sigMs[i]) && isNum(a[i]));

  // 10 · Distancia del stop
  const structLow = lowest(l, p.sl_look);
  const structHigh = highest(h, p.sl_look);
  const tick = minTick(c);
  const distL = new Float64Array(n), distS = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const dStrL = c[i] - (structLow[i] - p.sl_buf * a[i]);
    const dStrS = (structHigh[i] + p.sl_buf * a[i]) - c[i];
    let dl, ds;
    if (p.sl_mode === 'ATR') { dl = p.sl_atr * a[i]; ds = p.sl_atr * a[i]; }
    else if (p.sl_mode === 'Estructura') { dl = dStrL; ds = dStrS; }
    else {
      dl = Math.max(p.sl_min * a[i], Math.min(p.sl_max * a[i], dStrL));
      ds = Math.max(p.sl_min * a[i], Math.min(p.sl_max * a[i], dStrS));
    }
    distL[i] = Math.max(tick, dl);
    distS[i] = Math.max(tick, ds);
  }

  const out = { ...core };
  delete out._trig_tl; delete out._trig_ts; delete out._cs_raw;
  return Object.assign(out, {
    sess_ok: sessOk, wick_l: wickL, wick_s: wickS, spread_est: spreadEst, spread_bad: spreadBad,
    thr_long: thrL, thr_short: thrS,
    sig_tl: sigTl, sig_ts: sigTs, sig_ml: sigMl, sig_ms: sigMs,
    long_sig: longSig, short_sig: shortSig, dist_l: distL, dist_s: distS,
  });
}

export function computeSignals(data, p, htf) {
  return finalizeSignals(computeCore(data, p, htf), data, p, htf);
}

// ═════════════════════════════════════════════════════════════════════════════
// Máquina de estados + simulación monetaria (equivalente a la versión Backtest)
//
// Modelo de ejecución (igual que la estrategia Pine con process_orders_on_close):
//   · Entrada a mercado al CIERRE de la vela de señal (+ deslizamiento).
//   · Stop: al nivel, o a la apertura si hay hueco en contra (+ deslizamiento).
//   · TP1/TP2/TP3: órdenes límite al nivel exacto (sin deslizamiento).
//   · Stop temporal e invalidación: al cierre (+ deslizamiento).
//   · Comisión porcentual en cada ejecución (entrada y cada salida parcial).
//   · Si stop y objetivo caen en la misma vela, se asume que salta primero el stop.
//   · Tamaño = (capital realizado × riesgo%) / distancia del stop, con tope de apalancamiento.
// ═════════════════════════════════════════════════════════════════════════════
export function simulate(data, S, p, commissionPct, slippagePct) {
  const { t, o, h, l, c } = data;
  const n = c.length;
  const comm = commissionPct / 100.0;
  const slip = slippagePct / 100.0;
  const { regime } = S;
  const longSig = S.long_sig, shortSig = S.short_sig, atr_ = S.atr;

  const lv = { entry: nan(n), sl: nan(n), tp1: nan(n), tp2: nan(n), tp3: nan(n) };
  const inPos = new Uint8Array(n);
  const eqMtm = new Float64Array(n);
  const trades = [];
  const events = [];

  let cash = p.equity;
  let pos = 0;
  let entryBar = -1;
  let entryPx = 0, riskPx = 0, sl = 0, tp1 = 0, tp2 = 0, tp3 = 0;
  let fillEntry = 0, units = 0, qtyRem = 0;
  let tp1Hit = false, tp2Hit = false;
  let grossR = 0, remFrac = 0;
  let trade = null;
  // Salidas alternativas (por defecto: clásico, idéntico al indicador original)
  const classic = p.exit_mode === EXIT_MODES[0];
  const trailAll = p.exit_mode === EXIT_MODES[2];
  const levCap = isInvest(p) ? Math.min(p.max_lev, 1.0) : p.max_lev;
  let trailOn = false, trailMoved = false;
  let hiSince = -Infinity, loSince = Infinity;   // extremos desde la entrada (MAE/MFE y Chandelier)
  const excursion = () => ({
    mfe_r: Math.max(0.0, (pos === 1 ? hiSince - entryPx : entryPx - loSince) / riskPx),
    mae_r: Math.max(0.0, (pos === 1 ? entryPx - loSince : hiSince - entryPx) / riskPx),
  });

  const fill = (qty, px, d) => qty * (px - fillEntry) * d - qty * px * comm;

  for (let i = 0; i < n; i++) {
    // ── A) Gestión de la posición abierta ──
    if (pos !== 0 && i > entryBar) {
      const d = pos;
      let closed = false, px = 0.0, why = '', market = false;
      // Trailing ATR (Chandelier): con datos hasta la vela ANTERIOR (sin mirar el futuro).
      // Se activa cuando la excursión a favor alcanza trail_act_r × R.
      if (!classic) {
        const fav = d === 1 ? hiSince : loSince;
        const justOn = !trailOn && d * (fav - entryPx) >= p.trail_act_r * riskPx;
        if (justOn) trailOn = true;
        if (trailOn && isNum(atr_[i - 1])) {
          const cand = fav - d * p.trail_atr * atr_[i - 1];
          if (d === 1 ? cand > sl : cand < sl) { sl = cand; trailMoved = true; }
        }
        if (justOn) events.push({ t: t[i], type: 'trail_on', dir: d, price: sl });
      }
      if (h[i] > hiSince) hiSince = h[i];
      if (l[i] < loSince) loSince = l[i];
      const slHit = d === 1 ? l[i] <= sl : h[i] >= sl;
      if (slHit) {
        px = d === 1 ? Math.min(o[i], sl) : Math.max(o[i], sl);
        why = trailMoved ? 'Trailing ATR' : (tp2Hit && p.trail ? 'Stop dinámico' : (tp1Hit && p.be ? 'Breakeven' : 'Stop Loss'));
        closed = true; market = true;
      } else {
        if (!tp1Hit && (d === 1 ? h[i] >= tp1 : l[i] <= tp1)) {
          tp1Hit = true;
          const frac = p.tp1_pct / 100.0;
          grossR += frac * p.tp1_r;
          remFrac -= frac;
          const q = units * frac;
          if (q > 0) {
            const pnl = fill(q, tp1, d);
            cash += pnl; trade.pnl += pnl; trade.commission += q * tp1 * comm; qtyRem -= q;
          }
          if (p.be) sl = classic ? entryPx : (d === 1 ? Math.max(sl, entryPx) : Math.min(sl, entryPx));
          events.push({ t: t[i], type: 'tp1', dir: d, price: tp1 });
        }
        if (tp1Hit && !tp2Hit && (d === 1 ? h[i] >= tp2 : l[i] <= tp2)) {
          tp2Hit = true;
          const frac = p.tp2_pct / 100.0;
          grossR += frac * p.tp2_r;
          remFrac -= frac;
          const q = units * frac;
          if (q > 0) {
            const pnl = fill(q, tp2, d);
            cash += pnl; trade.pnl += pnl; trade.commission += q * tp2 * comm; qtyRem -= q;
          }
          if (p.trail) sl = tp1;
          events.push({ t: t[i], type: 'tp2', dir: d, price: tp2 });
        }
        if (tp2Hit && (d === 1 ? h[i] >= tp3 : l[i] <= tp3)) { px = tp3; why = 'TP3'; closed = true; }
        if (!closed && p.time_stop > 0 && !tp1Hit && !trailOn && i - entryBar >= p.time_stop) {
          px = c[i]; why = 'Stop temporal'; closed = true; market = true;
        }
        if (!closed && p.inval && (regime[i] === -d || (d === 1 ? shortSig[i] : longSig[i]))) {
          px = c[i]; why = 'Invalidación'; closed = true; market = true;
        }
      }
      if (closed) {
        grossR += remFrac * d * (px - entryPx) / riskPx;
        const execPx = market ? px * (1 - d * slip) : px;
        const pnl = fill(qtyRem, execPx, d);
        cash += pnl;
        trade.pnl += pnl;
        trade.commission += qtyRem * execPx * comm;
        Object.assign(trade, {
          exit_bar: i, exit_time: t[i], exit_price: execPx, reason: why,
          tp1_hit: tp1Hit, tp2_hit: tp2Hit, bars: i - entryBar, r_gross: grossR,
          r_net: trade.risk_cash > 0 ? trade.pnl / trade.risk_cash : 0.0,
          ret_pct: trade.pnl / trade.equity_before * 100.0,
          equity_after: cash,
          ...excursion(),
        });
        trades.push(trade);
        events.push({ t: t[i], type: 'exit', dir: d, price: execPx, reason: why, r: trade.r_net });
        pos = 0;
        qtyRem = 0.0;
      }
    }

    // ── B) Nuevas entradas (sin posición; una a la vez) ──
    if (pos === 0 && cash > 0) {
      const ls = !!longSig[i], ss = !!shortSig[i];
      const dNew = ls && !ss ? 1 : (ss && !ls ? -1 : 0);
      if (dNew !== 0) {
        const dist = dNew === 1 ? S.dist_l[i] : S.dist_s[i];
        const riskCash = cash * p.risk_pct / 100.0;
        // Invest: nunca más que el efectivo disponible (precio con deslizamiento + comisión)
        const unitsCap = isInvest(p) ? cash * levCap / (c[i] * (1 + dNew * slip) * (1 + comm)) : cash * levCap / c[i];
        units = Math.min(riskCash / dist, unitsCap);
        pos = dNew;
        entryBar = i;
        entryPx = c[i];
        riskPx = dist;
        sl = entryPx - dNew * dist;
        tp1 = trailAll ? NaN : entryPx + dNew * p.tp1_r * dist;
        tp2 = classic ? entryPx + dNew * p.tp2_r * dist : NaN;
        tp3 = classic ? entryPx + dNew * p.tp3_r * dist : NaN;
        fillEntry = entryPx * (1 + dNew * slip);
        qtyRem = units;
        tp1Hit = tp2Hit = false;
        trailOn = trailMoved = false;
        hiSince = -Infinity; loSince = Infinity;
        grossR = 0.0;
        remFrac = 1.0;
        const isTrend = dNew === 1 ? !!S.sig_tl[i] : !!S.sig_ts[i];
        // Señales de otra fuente (comité / estrategia aislada): etiqueta y confianza propias
        const ext = S.entry_label && S.entry_label[i];
        const score = ext ? Math.trunc(S.entry_score[i]) : Math.trunc(dNew === 1 ? (isTrend ? S.score_tl[i] : S.score_ml[i]) : (isTrend ? S.score_ts[i] : S.score_ms[i]));
        const entryComm = units * fillEntry * comm;
        trade = {
          id: trades.length + 1, dir: dNew, setup: ext ? S.entry_label[i] : (isTrend ? 'Tendencia' : 'Reversión'),
          score, regime: REGIME_TEXT[regime[i]],
          entry_bar: i, entry_time: t[i], signal_price: entryPx, entry_price: fillEntry,
          sl, tp1, tp2, tp3, dist_atr: atr_[i] > 0 ? dist / atr_[i] : null,
          units, notional: units * fillEntry, leverage: units * fillEntry / cash,
          risk_cash: units * dist, equity_before: cash,
          pnl: -entryComm, commission: entryComm,
        };
        cash -= entryComm;
        events.push({ t: t[i], type: 'entry', dir: dNew, price: entryPx, score, setup: trade.setup });
      }
    }

    // ── Niveles visibles y capital marcado a mercado ──
    if (pos !== 0) {
      inPos[i] = 1;
      lv.entry[i] = entryPx;
      lv.sl[i] = sl;
      lv.tp1[i] = tp1Hit ? NaN : tp1;
      lv.tp2[i] = tp2Hit ? NaN : tp2;
      lv.tp3[i] = tp3;
      eqMtm[i] = cash + qtyRem * (c[i] - fillEntry) * pos;
    } else {
      eqMtm[i] = cash;
    }
  }

  let openTrade = null;
  if (pos !== 0) {
    openTrade = {
      ...trade, current_sl: sl, tp1_hit: tp1Hit, tp2_hit: tp2Hit, bars: n - 1 - entryBar,
      unrealized: qtyRem * (c[n - 1] - fillEntry) * pos, units_open: qtyRem,
      trail_on: trailOn, ...(n - 1 > entryBar ? excursion() : { mfe_r: 0.0, mae_r: 0.0 }),
    };
  }
  return { trades, events, levels: lv, in_pos: inPos, equity: eqMtm, open_trade: openTrade, final_cash: cash };
}

/** Estado del panel en la última vela cerrada (equivalente al HUD del indicador). */
export function hudSnapshot(data, S, sim, p, htf) {
  const i = data.c.length - 1;
  const reg = S.regime[i];
  const ot = sim.open_trade;
  let status;
  if (ot) {
    status = (ot.dir === 1 ? 'LARGO ACTIVO · ' : 'CORTO ACTIVO · ') + ot.setup;
    status += ot.tp2_hit ? ' · TP2 ✓' : (ot.tp1_hit ? ' · TP1 ✓' : '');
  } else if (reg === 2) status = 'BLOQUEADO · transición';
  else if (reg === 3) status = 'BLOQUEADO · vol. extrema';
  else status = 'ESPERANDO GATILLO';
  let htfTxt;
  if (!S.htf_active) htfTxt = 'Desactivado';
  else if (S.htf_bull[i]) htfTxt = 'ALCISTA';
  else if (S.htf_bear[i]) htfTxt = 'BAJISTA';
  else htfTxt = 'NEUTRAL';
  const isMr = reg === 0;
  const pl = isMr ? S.pillars_mr_long : S.pillars_long;
  const ps = isMr ? S.pillars_mr_short : S.pillars_short;
  let lastEntry = null;
  for (let k = sim.events.length - 1; k >= 0; k--) if (sim.events[k].type === 'entry') { lastEntry = sim.events[k]; break; }
  const pick = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, v[i]]));
  const rv = S.rvol[i];
  return {
    time: data.t[i],
    close: data.c[i],
    regime: reg,
    regime_text: REGIME_TEXT[reg],
    adx: S.adx[i],
    kama_slope: S.kama_slope[i],
    htf,
    htf_text: htfTxt,
    score_long: Math.trunc(S.score_long[i]),
    score_short: Math.trunc(S.score_short[i]),
    score_kind: isMr ? 'reversión' : 'tendencia',
    min_score: p.min_score,
    thr_long: S.thr_long[i],
    thr_short: S.thr_short[i],
    sess_ok: !!S.sess_ok[i],
    pillars_long: pick(pl),
    pillars_short: pick(ps),
    max_pts: S.max_pts[i],
    atr: S.atr[i],
    atr_pct: S.atr_pct[i],
    atr_rank: isNum(S.atr_rank[i]) ? S.atr_rank[i] : null,
    vol_extrem: !!S.vol_extrem[i],
    squeeze: !!S.sqz_on[i],
    rvol: isNum(rv) ? rv : null,
    momentum_z: S.mz[i],
    status,
    open_trade: ot,
    last_signal: lastEntry,
  };
}
