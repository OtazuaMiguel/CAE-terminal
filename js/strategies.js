// ═════════════════════════════════════════════════════════════════════════════
// Comité de decisión multi-estrategia (ensemble) · CAE Terminal v3.1
//
// Cuatro estrategias independientes votan al cierre de cada vela CONFIRMADA:
//   1. CAE · Confluence Alpha Engine (6 pilares, la estrategia original)
//   2. TREND · Ruptura de Donchian + KAMA (seguimiento de tendencia)
//   3. MEANREV · Reversión a la media: Z-score de Bollinger + divergencia de momentum
//   4. SQUEEZE · Compresión (Bollinger dentro de Keltner) y explosión con volumen relativo
// y un META-DECISOR combina sus votos con pesos según el régimen de mercado.
//
// Cero repintado: todos los cálculos de la vela i usan solo velas ≤ i (canales de Donchian
// desplazados una vela, ventanas hacia atrás). Lo verifican las pruebas de historial truncado.
// Las señales finales alimentan EXACTAMENTE el mismo simulador del backtest (engine.simulate).
// ═════════════════════════════════════════════════════════════════════════════
import { highest, lowest, isNum, nan } from './indicators.js';
import { isInvest } from './engine.js';

export const DECISION_MODES = ['Comité (4 estrategias)', 'Solo CAE'];
export const STRATS = [
  { k: 'cae', name: 'CAE', long: 'Confluence Alpha Engine (6 pilares)' },
  { k: 'trend', name: 'Trend', long: 'Trend Following · Donchian + KAMA' },
  { k: 'mr', name: 'MeanRev', long: 'Reversión a la media · Z-score + divergencia' },
  { k: 'sqz', name: 'Squeeze', long: 'Compresión y explosión de volatilidad' },
];

export const ENS_DEFAULTS = {
  decision: DECISION_MODES[0],
  ens_min_votes: 2,          // estrategias a favor (mínimo)
  ens_min_weight: 1.5,       // suma de pesos (según régimen) de las estrategias a favor
  ens_min_conf: 55,          // confianza ponderada mínima (%)
  ens_strong_opp: 60,        // un voto contrario con esta confianza bloquea la entrada
  ens_window: 3,             // velas que dura vivo el voto de una estrategia tras su gatillo
  don_len: 55,               // Donchian de entrada (velas)
  don_exit: 20,              // Donchian de stop (velas)
  mr_z: 2.0,                 // sobreextensión mínima (desviaciones típicas)
  mr_div_look: 30,           // ventana de la divergencia de momentum
  sqz_bars: 6,               // velas mínimas en compresión antes de la expansión
  sqz_rvol: 1.2,             // volumen relativo mínimo en la expansión
};

/** Pesos del meta-decisor por régimen (1/-1 = tendencia, 0 = rango; 2 y 3 bloquean). */
export const REGIME_WEIGHTS = {
  trend: { cae: 1.0, trend: 1.0, mr: 0.25, sqz: 0.75 },
  range: { cae: 0.75, trend: 0.25, mr: 1.0, sqz: 0.75 },
};
export function weightsFor(reg) {
  if (reg === 1 || reg === -1) return REGIME_WEIGHTS.trend;
  if (reg === 0) return REGIME_WEIGHTS.range;
  return null;   // transición o volatilidad extrema → no se entra
}

/** Parámetros del comité a partir de los ajustes (makeParams del motor ignora estas claves). */
export function makeEnsParams(raw = {}) {
  const e = { ...ENS_DEFAULTS };
  for (const k of Object.keys(ENS_DEFAULTS)) {
    const v = raw[k];
    if (v === undefined || v === null || v === '') continue;
    e[k] = typeof ENS_DEFAULTS[k] === 'number' ? Number(v) : v;
  }
  if (!DECISION_MODES.includes(e.decision)) e.decision = DECISION_MODES[0];
  for (const k of ['ens_min_votes', 'ens_window', 'don_len', 'don_exit', 'mr_div_look', 'sqz_bars']) e[k] = Math.max(1, Math.trunc(e[k]));
  e.ens_min_votes = Math.min(4, e.ens_min_votes);
  for (const k of Object.keys(e)) if (typeof e[k] === 'number' && !Number.isFinite(e[k])) throw new Error(`Parámetro del comité no numérico: ${k}`);
  return e;
}
export const isCommittee = (e) => e.decision === DECISION_MODES[0];

const c01 = (x) => (x === x ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0);

/**
 * Calcula los gatillos, votos y confianzas de las 4 estrategias y la decisión del comité.
 * S = salida de engine.computeSignals (régimen, ATR, KAMA, Z-score, squeeze, momentum...).
 */
export function computeEnsemble(data, S, p, eIn) {
  const e = eIn || makeEnsParams();
  const { o, h, l, c } = data;
  const n = c.length;
  const a = S.atr;
  const tick = Math.max(1e-12, Math.abs(c[n - 1] || 1) * 1e-9);
  const clampDist = (d, i) => {
    if (!(d > 0) || !isNum(a[i])) d = p.sl_atr * a[i];
    return Math.max(tick, Math.max(p.sl_min * a[i], Math.min(p.sl_max * a[i], d)));
  };

  // Filtros comunes a todas las estrategias (mismos que el CAE): sesión, dirección/Invest, HTF contraria
  const htfOn = S.htf_active && p.htf_mode !== 'Solo puntuación' && p.htf_mode !== 'Desactivado';
  const must = p.htf_mode === 'Obligatoria (alineada)';
  const gateL = (i) => !htfOn || (must ? S.htf_state[i] === 1 : S.htf_state[i] !== -1);
  const gateS = (i) => !htfOn || (must ? S.htf_state[i] === -1 : S.htf_state[i] !== 1);
  const dirL = p.direction !== 'Solo cortos';
  const dirS = p.direction !== 'Solo largos' && !isInvest(p);
  const okL = (i) => dirL && S.sess_ok[i] && gateL(i) && S.regime[i] !== 3 && isNum(a[i]);
  const okS = (i) => dirS && S.sess_ok[i] && gateS(i) && S.regime[i] !== 3 && isNum(a[i]);

  const mk = () => ({ trig: new Int8Array(n), conf: new Float64Array(n), dist_l: new Float64Array(n), dist_s: new Float64Array(n) });
  const st = { cae: mk(), trend: mk(), mr: mk(), sqz: mk() };

  // ── 1 · CAE: sus propias señales (ya filtradas) y su puntuación como confianza ──
  for (let i = 0; i < n; i++) {
    const s = st.cae;
    s.dist_l[i] = S.dist_l[i]; s.dist_s[i] = S.dist_s[i];
    if (S.long_sig[i] && !S.short_sig[i]) { s.trig[i] = 1; s.conf[i] = Math.min(100, S.sig_tl[i] ? S.score_tl[i] : S.score_ml[i]); }
    else if (S.short_sig[i] && !S.long_sig[i]) { s.trig[i] = -1; s.conf[i] = Math.min(100, S.sig_ts[i] ? S.score_ts[i] : S.score_ms[i]); }
  }

  // ── 2 · TREND: cierre que rompe el máximo/mínimo de las N velas ANTERIORES + KAMA a favor + ADX ──
  {
    const s = st.trend;
    const dHi = highest(h, e.don_len), dLo = lowest(l, e.don_len);
    const xLo = lowest(l, e.don_exit), xHi = highest(h, e.don_exit);
    for (let i = 2; i < n; i++) {
      s.dist_l[i] = clampDist(c[i] - xLo[i] + 0.1 * a[i], i);
      s.dist_s[i] = clampDist(xHi[i] - c[i] + 0.1 * a[i], i);
      const up = isNum(dHi[i - 1]) && c[i] > dHi[i - 1] && !(c[i - 1] > dHi[i - 2]);
      const dn = isNum(dLo[i - 1]) && c[i] < dLo[i - 1] && !(c[i - 1] < dLo[i - 2]);
      const adxOk = S.adx[i] >= p.adx_range;   // por encima del umbral de rango: hay direccionalidad
      if (up && adxOk && S.kama_slope[i] > 0 && c[i] > S.kama[i] && okL(i)) {
        s.trig[i] = 1;
        s.conf[i] = 40 + 20 * c01((S.adx[i] - p.adx_range) / 20) + 20 * c01(S.kama_slope[i] / (2 * p.slope_min)) +
          20 * (S.htf_state[i] === 1 ? 1 : S.htf_state[i] === 0 ? 0.5 : 0);
      } else if (dn && adxOk && S.kama_slope[i] < 0 && c[i] < S.kama[i] && okS(i)) {
        s.trig[i] = -1;
        s.conf[i] = 40 + 20 * c01((S.adx[i] - p.adx_range) / 20) + 20 * c01(-S.kama_slope[i] / (2 * p.slope_min)) +
          20 * (S.htf_state[i] === -1 ? 1 : S.htf_state[i] === 0 ? 0.5 : 0);
      }
    }
  }

  // ── 3 · MEANREV: sobreextensión ≥ z (en las 3 últimas velas) que empieza a girar + divergencia ──
  {
    const s = st.mr;
    const z = S.zp, m = S.mz;
    const L = e.mr_div_look, R = Math.max(3, Math.floor(L / 3));
    const lo5 = lowest(l, 5), hi5 = highest(h, 5);
    for (let i = L; i < n; i++) {
      s.dist_l[i] = clampDist(c[i] - lo5[i] + 0.25 * a[i], i);
      s.dist_s[i] = clampDist(hi5[i] - c[i] + 0.25 * a[i], i);
      const zMin = Math.min(z[i], z[i - 1], z[i - 2]), zMax = Math.max(z[i], z[i - 1], z[i - 2]);
      // Divergencia: mínimo de precio reciente por debajo del anterior, pero momentum más alto
      let rLo = Infinity, rHi = -Infinity, oLo = Infinity, oHi = -Infinity, rmLo = Infinity, rmHi = -Infinity, omLo = Infinity, omHi = -Infinity;
      for (let j = i - R + 1; j <= i; j++) { rLo = Math.min(rLo, l[j]); rHi = Math.max(rHi, h[j]); rmLo = Math.min(rmLo, m[j]); rmHi = Math.max(rmHi, m[j]); }
      for (let j = i - L + 1; j <= i - R; j++) { oLo = Math.min(oLo, l[j]); oHi = Math.max(oHi, h[j]); omLo = Math.min(omLo, m[j]); omHi = Math.max(omHi, m[j]); }
      const divBull = rLo < oLo && rmLo > omLo;
      const divBear = rHi > oHi && rmHi < omHi;
      if (zMin <= -e.mr_z && z[i] > z[i - 1] && c[i] > o[i] && okL(i)) {
        s.trig[i] = 1;
        s.conf[i] = 45 + 25 * c01((-zMin - e.mr_z) / 1.0) + 30 * (divBull ? 1 : 0);
      } else if (zMax >= e.mr_z && z[i] < z[i - 1] && c[i] < o[i] && okS(i)) {
        s.trig[i] = -1;
        s.conf[i] = 45 + 25 * c01((zMax - e.mr_z) / 1.0) + 30 * (divBear ? 1 : 0);
      }
    }
  }

  // ── 4 · SQUEEZE: compresión ≥ N velas que se libera con momentum, volumen relativo y barrido ──
  {
    const s = st.sqz;
    const q = S.sqz_on, m = S.mz;
    const lo10 = lowest(l, 10), hi10 = highest(h, 10);
    let run = 0;
    for (let i = 1; i < n; i++) {
      s.dist_l[i] = clampDist(c[i] - lo10[i] + 0.1 * a[i], i);
      s.dist_s[i] = clampDist(hi10[i] - c[i] + 0.1 * a[i], i);
      const prevRun = run;
      run = q[i] ? run + 1 : 0;
      const release = q[i - 1] && !q[i] && prevRun >= e.sqz_bars;
      if (!release) continue;
      const volOk = !S.vol_avail[i] || S.rvol[i] >= e.sqz_rvol;
      let swL = 0, swH = 0;
      for (let j = Math.max(0, i - 5); j <= i; j++) { if (S.sweep_low[j]) swL = 1; if (S.sweep_high[j]) swH = 1; }
      const volScore = S.vol_avail[i] ? 25 * c01((S.rvol[i] - 1) / 1.5) : 10;
      if (volOk && m[i] > 0 && c[i] > c[i - 1] && okL(i)) {
        s.trig[i] = 1;
        s.conf[i] = 45 + volScore + 15 * c01(m[i] / 2) + 15 * swL;
      } else if (volOk && m[i] < 0 && c[i] < c[i - 1] && okS(i)) {
        s.trig[i] = -1;
        s.conf[i] = 45 + volScore + 15 * c01(-m[i] / 2) + 15 * swH;
      }
    }
  }

  // ── Votos vivos (el último gatillo dentro de la ventana) ──
  const W = e.ens_window;
  for (const k of Object.keys(st)) {
    const s = st[k];
    s.vote = new Int8Array(n); s.vconf = new Float64Array(n); s.vbar = new Int32Array(n).fill(-1);
    let last = -1;
    for (let i = 0; i < n; i++) {
      if (s.trig[i]) last = i;
      if (last >= 0 && i - last < W) { s.vote[i] = s.trig[last]; s.vconf[i] = s.conf[last]; s.vbar[i] = last; }
    }
  }

  // ── Meta-decisor ──
  const keys = STRATS.map((x) => x.k);
  const longSig = new Uint8Array(n), shortSig = new Uint8Array(n);
  const distL = new Float64Array(n), distS = new Float64Array(n);
  const confL = new Float64Array(n), confS = new Float64Array(n);
  const nL = new Uint8Array(n), nS = new Uint8Array(n);
  const wL = new Float64Array(n), wS = new Float64Array(n);
  const label = new Array(n).fill(null), lscore = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    distL[i] = S.dist_l[i]; distS[i] = S.dist_s[i];
    const w = weightsFor(S.regime[i]);
    for (const d of [1, -1]) {
      let cnt = 0, wsum = 0, wc = 0, fresh = false, opp = false, best = null;
      for (const k of keys) {
        const s = st[k];
        const wk = w ? w[k] : 0;
        if (s.vote[i] === d) {
          cnt++; wsum += wk; wc += wk * s.vconf[i];
          if (s.trig[i] === d) fresh = true;
          if (!best || s.vconf[i] * (wk || 0.01) > best.score) best = { k, score: s.vconf[i] * (wk || 0.01), dist: d === 1 ? s.dist_l[i] : s.dist_s[i] };
        } else if (s.vote[i] === -d && s.vconf[i] >= e.ens_strong_opp) opp = true;
      }
      const conf = wsum > 0 ? wc / wsum : 0;
      if (d === 1) { nL[i] = cnt; wL[i] = wsum; confL[i] = conf; } else { nS[i] = cnt; wS[i] = wsum; confS[i] = conf; }
      const go = !!w && fresh && !opp && cnt >= e.ens_min_votes && wsum >= e.ens_min_weight && conf >= e.ens_min_conf &&
        (d === 1 ? okL(i) : okS(i));
      if (go) {
        if (d === 1) { longSig[i] = 1; if (best && best.dist > 0) distL[i] = best.dist; }
        else { shortSig[i] = 1; if (best && best.dist > 0) distS[i] = best.dist; }
        label[i] = `Comité ${cnt}/4`;
        lscore[i] = Math.round(conf);
      }
    }
    if (longSig[i] && shortSig[i]) { longSig[i] = 0; shortSig[i] = 0; label[i] = null; }
  }
  return {
    e, strat: st, long_sig: longSig, short_sig: shortSig, dist_l: distL, dist_s: distS,
    conf_l: confL, conf_s: confS, n_long: nL, n_short: nS, w_long: wL, w_short: wS,
    entry_label: label, entry_score: lscore,
  };
}

/** Señales de decisión en un solo paso: { E, Sd } (Sd = señales que consume el simulador). */
export function decide(data, S, p, raw) {
  const e = makeEnsParams(raw || {});   // idempotente: acepta ajustes crudos o ya validados
  const E = computeEnsemble(data, S, p, e);
  return { E, Sd: decisionSignals(S, E) };
}

/** Señales que consume el simulador: las del comité o las del CAE. */
export function decisionSignals(S, E) {
  if (!E || !isCommittee(E.e)) return S;
  return { ...S, long_sig: E.long_sig, short_sig: E.short_sig, dist_l: E.dist_l, dist_s: E.dist_s, entry_label: E.entry_label, entry_score: E.entry_score };
}

/** Señales de UNA estrategia aislada (para su propia curva de capital en el backtest). */
export function strategySignals(S, E, k) {
  const s = E.strat[k];
  const n = s.trig.length;
  const ls = new Uint8Array(n), ss = new Uint8Array(n);
  const lab = new Array(n).fill(null), sc = new Float64Array(n);
  const name = STRATS.find((x) => x.k === k).name;
  for (let i = 0; i < n; i++) {
    if (s.trig[i] === 1) ls[i] = 1; else if (s.trig[i] === -1) ss[i] = 1;
    if (s.trig[i]) { lab[i] = name; sc[i] = Math.round(s.conf[i]); }
  }
  if (k === 'cae') return S;
  return { ...S, long_sig: ls, short_sig: ss, dist_l: s.dist_l, dist_s: s.dist_s, entry_label: lab, entry_score: sc };
}

/** Votos en una vela (por defecto la última cerrada) para el panel del comité. */
export function committeeSnapshot(E, S, i = S.regime.length - 1) {
  const w = weightsFor(S.regime[i]);
  const rows = STRATS.map((x) => {
    const s = E.strat[x.k];
    return {
      k: x.k, name: x.name, long: x.long, vote: s.vote[i], conf: s.vote[i] ? Math.round(s.vconf[i]) : 0,
      fresh: s.trig[i] !== 0, age: s.vbar[i] >= 0 ? i - s.vbar[i] : null, weight: w ? w[x.k] : 0,
    };
  });
  const dec = E.long_sig[i] ? 1 : E.short_sig[i] ? -1 : 0;
  // Stop sugerido por dirección: el de la estrategia a favor con más confianza (o el del CAE)
  const sugg = (d) => {
    let best = null;
    for (const x of STRATS) {
      const s = E.strat[x.k];
      if (s.vote[i] === d && (!best || s.vconf[i] > best.c)) best = { c: s.vconf[i], dist: d === 1 ? s.dist_l[i] : s.dist_s[i], k: x.name };
    }
    return best ? { dist: best.dist, from: best.k } : { dist: d === 1 ? S.dist_l[i] : S.dist_s[i], from: 'CAE (estructura/ATR)' };
  };
  return {
    sugg_long: sugg(1), sugg_short: sugg(-1),
    rows, blocked: !w, decision: dec,
    n_long: E.n_long[i], n_short: E.n_short[i], conf_long: Math.round(E.conf_l[i]), conf_short: Math.round(E.conf_s[i]),
    w_long: E.w_long[i], w_short: E.w_short[i], e: E.e,
  };
}

/** Series que deben ser inmutables ante nuevas velas (pruebas de no repintado). */
export function ensembleSeries(E) {
  const out = {
    ens_long: E.long_sig, ens_short: E.short_sig, ens_dist_l: E.dist_l, ens_dist_s: E.dist_s,
    ens_conf_l: E.conf_l, ens_conf_s: E.conf_s, ens_n_long: E.n_long, ens_n_short: E.n_short,
  };
  for (const x of STRATS) {
    const s = E.strat[x.k];
    out[`${x.k}_trig`] = s.trig; out[`${x.k}_conf`] = s.conf; out[`${x.k}_vote`] = s.vote;
    out[`${x.k}_dist_l`] = s.dist_l; out[`${x.k}_dist_s`] = s.dist_s;
  }
  return out;
}
export { nan };
