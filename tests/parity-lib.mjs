// Biblioteca común de las pruebas de paridad (Node y navegador).
// Recalcula en JavaScript cada caso de tests/fixtures/parity.json (generado por la referencia
// Python) y lo compara: series completas por SHA-256 de sus float64 (bit a bit), operaciones,
// eventos y métricas campo a campo. Solo 3 métricas que usan pow/exp de la librería matemática
// (CAGR, Calmar y p-valor) admiten una diferencia relativa ≤ 1e-12.
import { computeSignals, simulate, hudSnapshot, makeParams } from '../js/engine.js';
import * as M from '../js/metrics.js';
import { decodeDemo, resample, sliceCandles } from '../js/candles.js';
import { DEMO_RAW } from '../js/demo-data.js';
import { computeEnsemble, decisionSignals, ensembleSeries, makeEnsParams, strategySignals, STRATS } from '../js/strategies.js';

const ANNUAL = { crypto: 365, forex: 260, commodity: 252, index: 252, stock: 252 };
const COSTS = { crypto: [0.05, 0.02], forex: [0.0, 0.006], stock: [0.01, 0.02] };
const HTF = { '1H': '4H', '4H': '1D', '1D': '1W' };
const TF_SEC = { '1H': 3600, '4H': 14400, '1D': 86400 };
const TOLERANT = new Set(['p_value', 'cagr_pct', 'calmar']);

export const SERIES = ['atr', 'atr_pct', 'atr_rank', 'vol_extrem', 'atr_ratio', 'adx', 'er', 'kama', 'kama_slope', 'regime',
  'htf_state', 'htf_bull', 'htf_bear', 'htf_ema', 'last_ph', 'last_pl', 'bos_up', 'bos_dn', 'sweep_low',
  'sweep_high', 'mr_sweep_low', 'mr_sweep_high', 'bull_struct', 'bear_struct', 'fvg_up', 'fvg_dn', 'mz', 'zp',
  'sqz_on', 'rvol', 'vol_avail', 'clv', 'score_tl', 'score_ts', 'score_ml', 'score_ms', 'score_long',
  'score_short', 'sig_tl', 'sig_ts', 'sig_ml', 'sig_ms', 'long_sig', 'short_sig', 'dist_l', 'dist_s', 'max_pts',
  'sess_ok', 'wick_l', 'wick_s', 'spread_bad', 'thr_long', 'thr_short'];
// Usan log/exp de la librería matemática: tolerancia relativa ≤ 1e-12 (lo que depende de ellas es exacto)
export const TOL_SERIES = ['spread_est'];

/** SHA-256 de un vector como float64 little-endian (NaN canónico, −0 → +0). */
export async function h64(arr) {
  const n = arr.length;
  const buf = new ArrayBuffer(n * 8);
  const dv = new DataView(buf);
  for (let i = 0; i < n; i++) {
    let x = Number(arr[i]);
    if (x !== x) { dv.setUint32(i * 8, 0, true); dv.setUint32(i * 8 + 4, 0x7ff80000, true); continue; }
    if (x === 0) x = 0;
    dv.setFloat64(i * 8, x, true);
  }
  const d = await globalThis.crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Índices de remuestreo deterministas (mismo hash entero que dev/make_fixtures.py). */
export function mcIndex(sims) {
  return {
    make(n) {
      return {
        sims,
        get: (s, j) => {
          let h = (Math.imul(s, 2654435761 | 0) >>> 0) ^ (Math.imul(j, 2246822519 | 0) >>> 0);
          h = (h ^ (h >>> 15)) >>> 0;
          h = Math.imul(h, 2654435761 | 0) >>> 0;
          h = (h ^ (h >>> 13)) >>> 0;
          return h % n;
        },
      };
    },
  };
}

let BASE = null;
export function demoBase() { if (!BASE) BASE = decodeDemo(DEMO_RAW); return BASE; }

export function caseData(fx) {
  let d = demoBase();
  if (fx.tf !== '1H') d = resample(d, TF_SEC[fx.tf]);
  if (fx.last) d = sliceCandles(d, d.t.length - fx.last);
  if (fx.scale) { d = { ...d }; for (const k of ['o', 'h', 'l', 'c']) d[k] = d[k].map((x) => x * fx.scale); }
  if (fx.floor10) { d = { ...d }; for (const k of ['o', 'h', 'l', 'c']) d[k] = d[k].map((x) => Math.floor(x / 10) * 10); }
  if (fx.no_volume) d = { ...d, v: new Float64Array(d.t.length) };
  if (fx.sessions) {                        // mercado con horario: lunes-viernes, 13:00-20:59 UTC
    const keep = [];
    for (let i = 0; i < d.t.length; i++) {
      const day = Math.floor(d.t[i] / 86400), hour = Math.floor((d.t[i] % 86400) / 3600);
      const wd = (day + 3) % 7;              // lunes = 0
      if (wd < 5 && hour >= 13 && hour <= 20) keep.push(i);
    }
    const pick = (a) => Float64Array.from(keep, (i) => a[i]);
    d = { t: pick(d.t), o: pick(d.o), h: pick(d.h), l: pick(d.l), c: pick(d.c), v: pick(d.v) };
  }
  return d;
}

/** Ejecuta un caso en JS con el mismo flujo que dev/make_fixtures.py::run_case. */
export function runCase(fx) {
  const data = caseData(fx);
  const p = makeParams(fx.params);
  const [comm, slip] = COSTS[fx.cls];
  const htf = HTF[fx.tf];
  const S = computeSignals(data, p, htf);
  const sim = simulate(data, S, p, comm, slip);
  const trades = sim.trades;
  const stats = M.tradeStats(trades);
  const eqs = M.equityStats(data.t, sim.equity, data.c, p.equity, ANNUAL[fx.cls], sim.in_pos);
  const bh = eqs.bh_series, dd = eqs.dd_series;
  delete eqs.bh_series; delete eqs.dd_series;
  const split = M.splitStats(trades, data.t, fx.oos);
  const brk = M.breakdown(trades);
  const mc = trades.length >= 10 ? M.monteCarlo(trades, fx.mc_sims, 42, mcIndex(fx.mc_sims).make(trades.length)) : null;
  const checks = M.verdict(stats, split, mc);
  const hud = hudSnapshot(data, S, sim, p, htf);
  const series = {};
  for (const k of SERIES) series[k] = S[k];
  for (const k of TOL_SERIES) series[k] = S[k];
  for (const g of ['pillars_long', 'pillars_short', 'pillars_mr_long', 'pillars_mr_short']) {
    for (const [k, v] of Object.entries(S[g])) series[`${g}.${k}`] = v;
  }
  for (const [k, v] of Object.entries(sim.levels)) series[`level.${k}`] = v;
  series.equity = sim.equity; series.in_pos = sim.in_pos; series.bh = bh; series.dd = dd;
  const dataCols = { open: data.o, high: data.h, low: data.l, close: data.c, volume: data.v, time: data.t };
  return { data, series, dataCols, trades, events: sim.events, open_trade: sim.open_trade, final_cash: sim.final_cash,
    stats, equity_stats: eqs, split, breakdown: brk, verdict: checks, hud, monte_carlo: mc };
}

/** Normaliza como hace json.dumps en Python (NaN/inf → null, typed arrays → listas). */
function norm(x) {
  if (x === undefined) return null;
  if (typeof x === 'number') return Number.isFinite(x) ? x : null;
  if (ArrayBuffer.isView(x)) return Array.from(x, norm);
  if (Array.isArray(x)) return x.map(norm);
  if (x && typeof x === 'object') { const o = {}; for (const [k, v] of Object.entries(x)) o[k] = norm(v); return o; }
  return x;
}

/** Compara a (JS) con b (Python). Devuelve la lista de diferencias. */
export function diff(a, b, path = '', out = [], key = '') {
  a = norm(a);
  if (out.length > 20) return out;
  if (typeof b === 'number' && typeof a === 'number') {
    if (a === b) return out;
    if (TOLERANT.has(key) && Math.abs(a - b) <= 1e-12 * Math.max(Math.abs(a), Math.abs(b))) return out;
    out.push(`${path}: JS=${a} Python=${b} (Δ=${a - b})`);
    return out;
  }
  if (Array.isArray(b)) {
    if (!Array.isArray(a) || a.length !== b.length) { out.push(`${path}: longitud JS=${a && a.length} Python=${b.length}`); return out; }
    b.forEach((v, i) => diff(a[i], v, `${path}[${i}]`, out, key));
    return out;
  }
  if (b && typeof b === 'object') {
    if (!a || typeof a !== 'object') { out.push(`${path}: JS=${JSON.stringify(a)} Python=objeto`); return out; }
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
    if (ka.join() !== kb.join()) out.push(`${path}: claves JS=[${ka}] Python=[${kb}]`);
    for (const k of kb) diff(a[k], b[k], path ? `${path}.${k}` : k, out, k);
    return out;
  }
  if (a !== b) out.push(`${path}: JS=${JSON.stringify(a)} Python=${JSON.stringify(b)}`);
  return out;
}

/** Ejecuta todos los casos. log(texto, ok) recibe una línea por comprobación. Devuelve nº de fallos. */
export async function runParity(fixture, log, fullSeries = null) {
  let failures = 0;
  for (const fx of fixture.cases) {
    const t0 = performance.now();
    const js = runCase(fx);
    const ms = Math.round(performance.now() - t0);
    const problems = [];
    for (const [k, h] of Object.entries(fx.data_hash)) {
      if ((await h64(js.dataCols[k])) !== h) problems.push(`velas de entrada · columna ${k} distinta (remuestreo/decodificación)`);
    }
    let seriesOk = 0;
    const seriesNames = [...Object.keys(fx.series_hash), ...Object.keys(fx.series_tol || {})];
    for (const k of Object.keys(fx.series_hash)) {
      const hj = await h64(js.series[k]);
      if (hj === fx.series_hash[k]) { seriesOk++; continue; }
      let detail = '';
      const full = fullSeries && fullSeries(fx.name);
      if (full && full[k]) {
        const py = full[k];
        const arr = js.series[k];
        for (let i = 0; i < py.length; i++) {
          const a = Number(arr[i]), b = py[i] === null ? NaN : py[i];
          if (!(a === b || (a !== a && b !== b))) { detail = ` · primera diferencia en la vela ${i}: JS=${a} Python=${b}`; break; }
        }
      }
      problems.push(`serie ${k} distinta${detail}`);
    }
    for (const [k, spec] of Object.entries(fx.series_tol || {})) {
      const arr = js.series[k];
      let bad = -1;
      spec.values.forEach((b, j) => {
        if (bad >= 0) return;
        const a = arr[j * spec.stride];
        const bb = b === null ? NaN : b;
        const ok = (a !== a && bb !== bb) || a === bb || Math.abs(a - bb) <= 1e-12 * Math.max(Math.abs(a), Math.abs(bb));
        if (!ok) bad = j * spec.stride;
      });
      if (bad >= 0) problems.push(`serie ${k} fuera de tolerancia en la vela ${bad}`);
      else seriesOk++;
    }
    for (const k of ['trades', 'events', 'open_trade', 'final_cash', 'stats', 'equity_stats', 'split', 'breakdown', 'verdict', 'hud', 'monte_carlo']) {
      const d = diff(js[k], fx[k], k);
      if (d.length) problems.push(...d.slice(0, 5));
    }
    const ok = problems.length === 0;
    if (!ok) failures++;
    log(`${ok ? '✓' : '✗'} ${fx.name} · ${fx.bars} velas · ${fx.trades.length} operaciones · ${seriesOk}/${seriesNames.length} series idénticas (bit a bit; ${Object.keys(fx.series_tol || {}).length} con tolerancia 1e-12) · ${ms} ms — ${fx.desc}`, ok);
    for (const pr of problems.slice(0, 12)) log(`    ${pr}`, false);
  }
  return failures;
}

/**
 * NO REPINTADO: recalcula con el historial truncado en varios puntos y exige que todo lo
 * calculado hasta el corte sea idéntico al cálculo con el historial completo.
 */
export function runNoRepaint(log) {
  const full = demoBase();
  const n = full.t.length;
  const keys = ['regime', 'score_long', 'score_short', 'long_sig', 'short_sig', 'kama', 'htf_state', 'htf_ema', 'dist_l', 'dist_s',
    'adx', 'atr_rank', 'mz', 'zp', 'rvol', 'last_ph', 'last_pl', 'atr', 'sqz_on', 'clv',
    'sess_ok', 'wick_l', 'wick_s', 'spread_est', 'spread_bad', 'thr_long', 'thr_short'];
  const configs = [
    ['parámetros por defecto', {}],
    ['TODAS las mejoras activadas (híbrido + trailing ATR, sesiones, mechas, spread, umbral adaptativo)', {
      exit_mode: 'Híbrido (TP1 + trailing ATR)', sess_block: '21-23', sess_skip_open: 1, wick_max: 0.6, spread_max: 0.3,
      thr_adapt: true, min_score: 60,
    }],
    ['Invest solo largos + trailing ATR sin TP', { account_mode: 'Invest (solo largos, sin apalancamiento)', exit_mode: 'Trailing ATR (sin TP)', trail_act_r: 1.0, thr_adapt: true, min_score: 60 }],
  ];
  // Cortes: final, mitad de un bloque de 4 horas, justo tras el cierre de un bloque, y varios más
  const cuts = [n - 1, n - 2, n - 3, n - 5, n - 97, n - 1000, n - 4321, Math.floor(n / 2) + 1, 3000];
  let failures = 0;
  for (const [label, params] of configs) {
    const p = makeParams(params);
    const Sfull = computeSignals(full, p, '4H');
    const simFull = simulate(full, Sfull, p, 0.05, 0.02);
    log(`· ${label}`, true);
    for (const cut of cuts) {
      const part = sliceCandles(full, 0, cut);
      const S = computeSignals(part, p, '4H');
      const bad = [];
      for (const k of keys) {
        const a = S[k], b = Sfull[k];
        for (let i = 0; i < cut; i++) {
          const x = Number(a[i]), y = Number(b[i]);
          if (!(x === y || (x !== x && y !== y))) { bad.push(`${k}[${i}]`); break; }
        }
      }
      const sim = simulate(part, S, p, 0.05, 0.02);
      const closedBefore = simFull.trades.filter((t) => t.exit_bar < cut);
      const d = diff(sim.trades.slice(0, closedBefore.length), norm(closedBefore), 'trades');
      if (d.length) bad.push(...d.slice(0, 3));
      const ok = bad.length === 0;
      if (!ok) failures++;
      log(`${ok ? '✓' : '✗'} corte en la vela ${cut} de ${n}: ${keys.length} series y ${closedBefore.length} operaciones cerradas idénticas al cálculo completo`, ok);
      for (const b of bad) log(`    repinta: ${b}`, false);
    }
  }
  failures += runNoRepaintEnsemble(log, full, cuts);
  return failures;
}

/**
 * NO REPINTADO del COMITÉ: gatillos, votos, confianzas y stops de las 4 estrategias, la decisión
 * final, y las operaciones simuladas (del comité y de cada estrategia aislada) con historial truncado.
 */
function runNoRepaintEnsemble(log, full, cuts) {
  const n = full.t.length;
  const configs = [
    ['COMITÉ · parámetros por defecto (2 votos, peso 1.5)', {}, {}],
    ['COMITÉ · consenso laxo (1 voto) + Invest + sesiones', { account_mode: 'Invest (solo largos, sin apalancamiento)', sess_block: '21-23' },
      { ens_min_votes: 1, ens_min_weight: 0.5, ens_min_conf: 40, ens_window: 5, don_len: 20, sqz_bars: 3, mr_z: 1.6 }],
  ];
  let failures = 0;
  for (const [label, params, eparams] of configs) {
    const p = makeParams(params);
    const e = makeEnsParams(eparams);
    const Sf = computeSignals(full, p, '4H');
    const Ef = computeEnsemble(full, Sf, p, e);
    const serF = ensembleSeries(Ef);
    const sims = (S, E, data) => [['Comité', decisionSignals(S, E)], ...STRATS.map((x) => [x.name, strategySignals(S, E, x.k)])]
      .map(([nm, sig]) => [nm, simulate(data, sig, p, 0.05, 0.02)]);
    const simF = sims(Sf, Ef, full);
    const nTrig = STRATS.map((x) => `${x.name} ${Ef.strat[x.k].trig.reduce((a, b) => a + (b !== 0), 0)}`).join(' · ');
    log(`· ${label} — gatillos: ${nTrig} · entradas del comité: ${simF[0][1].trades.length}`, true);
    for (const cut of cuts) {
      const part = sliceCandles(full, 0, cut);
      const S = computeSignals(part, p, '4H');
      const E = computeEnsemble(part, S, p, e);
      const ser = ensembleSeries(E);
      const bad = [];
      for (const k of Object.keys(serF)) {
        const a = ser[k], b = serF[k];
        for (let i = 0; i < cut; i++) {
          const x = Number(a[i]), y = Number(b[i]);
          if (!(x === y || (x !== x && y !== y))) { bad.push(`${k}[${i}]`); break; }
        }
      }
      const simP = sims(S, E, part);
      let nClosed = 0;
      for (let j = 0; j < simF.length; j++) {
        const closed = simF[j][1].trades.filter((t) => t.exit_bar < cut);
        nClosed += closed.length;
        const d = diff(simP[j][1].trades.slice(0, closed.length), norm(closed), `trades ${simF[j][0]}`);
        if (d.length) bad.push(...d.slice(0, 2));
      }
      const ok = bad.length === 0;
      if (!ok) failures++;
      log(`${ok ? '✓' : '✗'} corte en la vela ${cut}: ${Object.keys(serF).length} series del comité y ${nClosed} operaciones cerradas (comité + 4 estrategias) idénticas`, ok);
      for (const b of bad) log(`    repinta: ${b}`, false);
    }
  }
  return failures;
}
