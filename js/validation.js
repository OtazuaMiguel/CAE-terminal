// ═════════════════════════════════════════════════════════════════════════════
// Validación avanzada: Walk-Forward Analysis, excursión MAE/MFE y comparación de salidas.
//
// Principios (contra el sobreajuste):
//   · El Walk-Forward elige parámetros SOLO con operaciones cerradas dentro de la ventana de
//     entrenamiento y los aplica a la ventana siguiente, que nunca ha visto. El resultado que
//     cuenta es la concatenación de las ventanas de prueba (out-of-sample).
//   · La rejilla de candidatos es pequeña y fija (umbral ± 10, 3 salidas, umbral adaptativo sí/no).
//     Cuantos más candidatos, más probable es elegir ruido.
//   · Siempre se compara con los parámetros fijos del usuario en las MISMAS ventanas: si optimizar
//     no mejora fuera de muestra, la optimización no aporta nada.
// Todo se calcula con velas cerradas y con el mismo motor sin repintado.
// ═════════════════════════════════════════════════════════════════════════════
import { computeCore, finalizeSignals, simulate, makeParams, EXIT_MODES } from './engine.js';
import { tradeStats, equityStats, fmean } from './metrics.js';
import { decide, makeEnsParams } from './strategies.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
const SHORT_EXIT = { [EXIT_MODES[0]]: 'Clásico', [EXIT_MODES[1]]: 'Híbrido', [EXIT_MODES[2]]: 'Trailing' };

/** Rejilla de candidatos alrededor de los parámetros del usuario. El índice 0 = parámetros fijos. */
export function buildCandidates(base, grid = {}) {
  const deltas = grid.thresholds || [0, -10, -5, 5, 10];
  const exits = grid.exits || EXIT_MODES;
  const adapt = grid.adaptive || [base.thr_adapt, !base.thr_adapt];
  const out = [];
  const seen = new Set();
  const push = (c) => {
    const key = `${c.min_score}|${c.exit_mode}|${c.thr_adapt}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ...c, label: `${c.min_score} · ${SHORT_EXIT[c.exit_mode]}${c.thr_adapt ? ' · adapt.' : ''}` });
  };
  push({ min_score: base.min_score, exit_mode: base.exit_mode, thr_adapt: base.thr_adapt });
  for (const dt of deltas) for (const ex of exits) for (const ad of adapt) {
    const ms = Math.min(95, Math.max(40, base.min_score + dt));
    push({ min_score: ms, exit_mode: ex, thr_adapt: ad });
  }
  return out;
}

/** Estadísticas en R de una lista de operaciones (PF en R: comparable entre candidatos). */
export function rStats(trades) {
  const n = trades.length;
  if (!n) return { n: 0, exp: null, pf: null, total: 0, sqn: null, win: null };
  const r = trades.map((t) => t.r_net);
  const st = tradeStats(trades.map((t) => ({ r_net: t.r_net, pnl: t.r_net, bars: t.bars })));
  return { n, exp: st.expectancy_r, pf: st.profit_factor, total: st.total_r, sqn: st.sqn, win: st.win_rate, worst: Math.min(...r) };
}

/** Función objetivo robusta: SQN (media/σ·√n, n ≤ 100) con un mínimo de operaciones. */
function objective(trades, minTrades) {
  if (trades.length < minTrades) return -Infinity;
  const s = rStats(trades);
  if (s.sqn === null) return s.exp > 0 ? 10 : -Infinity;
  return s.sqn;
}

function curve(trades) {
  // Curva compuesta (cada operación arriesga lo que arriesgó en su propia simulación) y en R
  let g = 1, peak = 1, maxDd = 0, cum = 0;
  const pts = [];
  for (const t of trades) {
    g *= 1 + t.ret_pct / 100;
    cum += t.r_net;
    if (g > peak) peak = g;
    maxDd = Math.min(maxDd, g / peak - 1);
    pts.push({ t: t.exit_time, eq: (g - 1) * 100, r: cum });
  }
  return { pts, ret: (g - 1) * 100, maxDd: maxDd * 100 };
}

/**
 * Walk-Forward Analysis.
 * opts = { folds, trainMult, anchored, minTrades, warmup, grid, comm, slip }
 */
export async function walkForward(data, params, htf, opts = {}, onProgress = () => {}) {
  const n = data.c.length;
  const folds = Math.max(2, Math.min(12, Math.trunc(opts.folds ?? 5)));
  const trainMult = Math.max(1, Math.min(8, Number(opts.trainMult ?? 3)));
  const anchored = !!opts.anchored;
  const minTrades = Math.max(3, Math.trunc(opts.minTrades ?? 10));
  const warm = Math.min(Math.max(300, Math.trunc(opts.warmup ?? 300)), Math.floor(n / 3));
  const L = Math.floor((n - warm) / (trainMult + folds));
  if (L < 60) throw new Error(`Historia insuficiente para ${folds} ventanas: hacen falta más velas (cada ventana de prueba tendría ${L}).`);

  const base = makeParams(params);
  const ens = makeEnsParams(params);   // modo de decisión (comité o solo CAE), fijo en todos los candidatos
  const cands = buildCandidates(base, opts.grid);
  onProgress(`Walk-Forward · indicadores (una sola vez)…`, 0);
  await tick();
  const core = computeCore(data, base, htf);
  const runs = [];
  for (let k = 0; k < cands.length; k++) {
    const c = cands[k];
    const p = makeParams({ ...base, min_score: c.min_score, exit_mode: c.exit_mode, thr_adapt: c.thr_adapt });
    const { Sd: S } = decide(data, finalizeSignals(core, data, p, htf), p, ens);
    const sim = simulate(data, S, p, opts.comm ?? 0, opts.slip ?? 0);
    runs.push({ ...c, trades: sim.trades });
    onProgress(`Walk-Forward · candidato ${k + 1}/${cands.length} (${c.label})`, (k + 1) / cands.length);
    if (k % 3 === 2) await tick();
  }

  const T = data.t;
  const foldRows = [];
  const oosTrades = [], baseOosTrades = [];
  const choice = {};
  let isRsum = 0, isBars = 0, oosRsum = 0, oosBars = 0;
  for (let k = 0; k < folds; k++) {
    const testStart = warm + (trainMult + k) * L;
    const testEnd = k === folds - 1 ? n : testStart + L;
    const trainEnd = testStart;
    const trainStart = anchored ? warm : testStart - trainMult * L;
    // Entrenamiento: solo operaciones que ENTRAN y SALEN dentro de la ventana (sin fuga de información)
    let best = 0, bestScore = -Infinity;
    runs.forEach((r, j) => {
      const tr = r.trades.filter((t) => t.entry_bar >= trainStart && t.exit_bar < trainEnd);
      const sc = objective(tr, minTrades);
      if (sc > bestScore) { bestScore = sc; best = j; }     // empate → gana el anterior (el índice 0 = fijo)
    });
    const noSample = bestScore === -Infinity;
    if (noSample) best = 0;
    const chosen = runs[best];
    const isTr = chosen.trades.filter((t) => t.entry_bar >= trainStart && t.exit_bar < trainEnd);
    const inTest = (t) => t.entry_bar >= testStart && t.entry_bar < testEnd;
    const oosTr = chosen.trades.filter(inTest);
    const baseTr = runs[0].trades.filter(inTest);
    oosTrades.push(...oosTr);
    baseOosTrades.push(...baseTr);
    choice[chosen.label] = (choice[chosen.label] || 0) + 1;
    const isS = rStats(isTr), oosS = rStats(oosTr);
    isRsum += isS.total; isBars += trainEnd - trainStart;
    oosRsum += oosS.total; oosBars += testEnd - testStart;
    foldRows.push({
      k: k + 1, train: [T[trainStart], T[trainEnd - 1]], test: [T[testStart], T[testEnd - 1]],
      chosen: chosen.label, no_sample: noSample, is: isS, oos: oosS, base_oos: rStats(baseTr),
    });
  }
  const oos = rStats(oosTrades), baseOos = rStats(baseOosTrades);
  const isRate = isBars ? isRsum / isBars : 0, oosRate = oosBars ? oosRsum / oosBars : 0;
  const wfe = isRate > 0 ? oosRate / isRate : null;
  const withTrades = foldRows.filter((f) => f.oos.n > 0);
  const posFolds = withTrades.filter((f) => f.oos.total > 0).length;
  const pctPos = withTrades.length ? posFolds / withTrades.length * 100 : 0;
  const oc = curve(oosTrades), bc = curve(baseOosTrades);

  // Mapa de estabilidad: todo el histórico (in-sample) por candidato, solo para ver mesetas vs picos
  const surface = runs.map((r) => ({ label: r.label, min_score: r.min_score, exit: SHORT_EXIT[r.exit_mode], adapt: r.thr_adapt, ...rStats(r.trades) }));

  const checks = [
    { ok: oos.n >= 30, text: `Operaciones fuera de muestra ≥ 30 (${oos.n})` },
    { ok: oos.exp !== null && oos.exp > 0, text: `Expectativa OOS concatenada > 0 (${oos.exp === null ? '—' : (oos.exp >= 0 ? '+' : '') + oos.exp.toFixed(2) + 'R'})` },
    { ok: oos.pf !== null && oos.pf >= 1.2, text: `Profit Factor OOS (en R) ≥ 1.20 (${oos.pf === null ? '—' : oos.pf.toFixed(2)})` },
    { ok: pctPos >= 60, text: `Ventanas de prueba en positivo ≥ 60 % (${posFolds}/${withTrades.length})` },
    { ok: wfe !== null && wfe >= 0.5, text: `Eficiencia Walk-Forward ≥ 50 % (${wfe === null ? '— (IS sin beneficio)' : Math.round(wfe * 100) + ' %'})` },
    { ok: (oos.exp ?? -9) >= (baseOos.exp ?? -9), text: `Re-optimizar mejora a los parámetros fijos fuera de muestra (${fmtR(oos.exp)} vs ${fmtR(baseOos.exp)})` },
  ];
  return {
    folds, trainMult, anchored, minTrades, bars_per_test: L, candidates: cands.length,
    rows: foldRows, oos, base_oos: baseOos, wfe, pct_pos: pctPos, choice, surface, checks,
    curve: oc, base_curve: bc,
    robust: checks.slice(0, 5).every((c) => c.ok),
  };
}
const fmtR = (x) => (x === null || x === undefined ? '—' : (x >= 0 ? '+' : '') + x.toFixed(2) + 'R');

// ─────────────────────────────────────────────────────────────────────────────
// Excursión: MAE (máxima excursión adversa) y MFE (máxima excursión favorable), en R
// ─────────────────────────────────────────────────────────────────────────────
function pct(sorted, q) {
  if (!sorted.length) return null;
  const v = (q / 100) * (sorted.length - 1);
  const lo = Math.floor(v), hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (v - lo);
}

export function excursionStats(trades, p) {
  const tr = trades.filter((t) => Number.isFinite(t.mfe_r) && Number.isFinite(t.mae_r));
  if (tr.length < 5) return null;
  const win = tr.filter((t) => t.r_net > 0), loss = tr.filter((t) => t.r_net <= 0);
  const sort = (a) => a.slice().sort((x, y) => x - y);
  const maeW = sort(win.map((t) => t.mae_r)), mfeL = sort(loss.map((t) => t.mfe_r));
  const be = tr.filter((t) => t.reason === 'Breakeven');
  const mfeAll = fmean(tr.map((t) => t.mfe_r)), maeAll = fmean(tr.map((t) => t.mae_r));
  const out = {
    n: tr.length,
    mfe_avg: mfeAll, mae_avg: maeAll,
    e_ratio: maeAll > 0 ? mfeAll / maeAll : null,
    win_mae_p50: pct(maeW, 50), win_mae_p90: pct(maeW, 90),
    loss_mfe_p50: pct(mfeL, 50),
    loss_gave_1r: loss.length ? loss.filter((t) => t.mfe_r >= 1).length / loss.length * 100 : null,
    loss_gave_act: loss.length ? loss.filter((t) => t.mfe_r >= p.trail_act_r).length / loss.length * 100 : null,
    be_n: be.length,
    be_mfe_avg: be.length ? fmean(be.map((t) => t.mfe_r)) : null,
    left_on_table: win.length ? fmean(win.map((t) => t.mfe_r - t.r_gross)) : null,
    points: tr.map((t) => ({ mae: t.mae_r, mfe: t.mfe_r, r: t.r_net, id: t.id })),
  };
  const notes = [];
  if (out.win_mae_p90 !== null && out.win_mae_p90 < 0.6) notes.push(`El 90 % de las ganadoras nunca fue más allá de −${out.win_mae_p90.toFixed(2)}R: el stop parece holgado. Un stop más corto reduciría la pérdida media, pero comprueba el cambio en el Walk-Forward antes de tocarlo.`);
  else if (out.win_mae_p90 !== null && out.win_mae_p90 > 0.9) notes.push(`El 10 % de las ganadoras llegó a −${out.win_mae_p90.toFixed(2)}R antes de ganar: el stop está cerca del límite; estrecharlo cortaría ganadoras.`);
  if (out.loss_gave_1r !== null && out.loss_gave_1r >= 25) notes.push(`${Math.round(out.loss_gave_1r)} % de las perdedoras llegó a +1R antes de girarse: hay beneficio que se devuelve. El trailing ATR o la salida híbrida pueden capturarlo.`);
  if (out.be_n >= 3 && out.be_mfe_avg !== null) notes.push(`${out.be_n} operaciones salieron a breakeven tras cobrar TP1; de media habían llegado a +${out.be_mfe_avg.toFixed(2)}R (TP2 = ${p.tp2_r}R). Para saber si el BE estrangula ganadoras, mira en la tabla de abajo la fila «Clásico sin breakeven» y el trailing.`);
  if (out.e_ratio !== null) notes.push(`Ratio de excursión (MFE medio / MAE medio) = ${out.e_ratio.toFixed(2)}. ${out.e_ratio > 1.3 ? 'Las entradas tienen ventaja direccional.' : out.e_ratio < 1.05 ? 'Casi sin ventaja direccional en la entrada: el resultado depende de la gestión.' : 'Ventaja direccional modesta.'}`);
  out.notes = notes;
  return out;
}

/** Compara las 3 salidas (y el clásico sin BE) con las MISMAS señales. Diagnóstico in-sample. */
export function exitComparison(data, S, p, comm, slip, annDays) {
  const variants = [
    { label: 'Clásico (TP parciales + BE)', params: { exit_mode: EXIT_MODES[0], be: true } },
    { label: 'Clásico sin breakeven', params: { exit_mode: EXIT_MODES[0], be: false } },
    { label: `Híbrido (TP1 + trailing ${p.trail_atr}×ATR desde +${p.trail_act_r}R)`, params: { exit_mode: EXIT_MODES[1] } },
    { label: `Trailing ATR sin TP (${p.trail_atr}×ATR desde +${p.trail_act_r}R)`, params: { exit_mode: EXIT_MODES[2] } },
  ];
  return variants.map((v) => {
    const pp = { ...p, ...v.params };
    const sim = simulate(data, S, pp, comm, slip);
    const st = tradeStats(sim.trades);
    const es = equityStats(data.t, sim.equity, data.c, pp.equity, annDays, sim.in_pos);
    return {
      label: v.label, current: pp.exit_mode === p.exit_mode && pp.be === p.be,
      n: st.n || 0, win: st.win_rate ?? null, pf: st.profit_factor ?? null, exp: st.expectancy_r ?? null,
      sharpe: es.sharpe, max_dd: es.max_dd_pct, ret: es.total_return_pct, avg_bars: st.avg_bars ?? null,
    };
  });
}
