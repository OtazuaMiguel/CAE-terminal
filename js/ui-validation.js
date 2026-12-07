// ═════════════════════════════════════════════════════════════════════════════
// Interfaz de la validación avanzada (pestaña «Backtest y Validación»):
//   · Excursión MAE/MFE por operación + notas de diagnóstico
//   · Comparación de salidas con las MISMAS señales
//   · Walk-Forward Analysis bajo demanda (ventanas móviles o ancladas)
// ═════════════════════════════════════════════════════════════════════════════
import { walkForward } from './validation.js';

let ctx = null;
let busy = false;

export function initValidation(c) {
  ctx = c;
  const { $ } = ctx;
  $('#wfaRun').onclick = runWfa;
}

/** Se llama tras cada análisis: excursión y salidas al instante; el WFA queda pendiente. */
export function renderValidation(d) {
  renderExcursion(d.excursion, d.params);
  renderExitCompare(d.exit_compare);
  ctx.$('#wfaOut').innerHTML = '<div class="muted small">Pulsa <b>Ejecutar Walk-Forward</b>. Re-simula el histórico con ~30 combinaciones (umbral ± 10, 3 salidas, umbral adaptativo sí/no), elige en cada ventana de entrenamiento la mejor por SQN y la aplica a la ventana siguiente, que no ha visto.</div>';
  ctx.$('#wfaProgress').textContent = '';
}

// ─────────────────────────────────── Excursión ───────────────────────────────────
function renderExcursion(ex, p) {
  const { $, fmt } = ctx;
  if (!ex) {
    $('#excCards').innerHTML = '';
    $('#excPlot').innerHTML = '<div class="muted small">Se necesitan al menos 5 operaciones cerradas.</div>';
    $('#excNotes').innerHTML = '';
    return;
  }
  const r = (x, d = 2) => (x == null ? '—' : fmt.num(x, d) + 'R');
  const card = (l, v, s = '') => `<div class="card"><div class="lbl">${l}</div><div class="val">${v}</div>${s ? `<div class="sub">${s}</div>` : ''}</div>`;
  $('#excCards').innerHTML = [
    card('MFE medio', r(ex.mfe_avg), 'máx. a favor'),
    card('MAE medio', r(ex.mae_avg), 'máx. en contra'),
    card('Ratio E', ex.e_ratio == null ? '—' : fmt.num(ex.e_ratio, 2), 'MFE / MAE'),
    card('MAE P90 ganadoras', r(ex.win_mae_p90), `P50 ${r(ex.win_mae_p50)}`),
    card('Perdedoras que tocaron +1R', ex.loss_gave_1r == null ? '—' : fmt.num(ex.loss_gave_1r, 0) + '%', `+${p.trail_act_r}R: ${ex.loss_gave_act == null ? '—' : fmt.num(ex.loss_gave_act, 0) + '%'}`),
    card('Beneficio no capturado', r(ex.left_on_table), 'ganadoras: MFE − R'),
  ].join('');
  $('#excPlot').innerHTML = svgScatter(ex.points, p);
  $('#excNotes').innerHTML = ex.notes.map((n) => `<li>${n}</li>`).join('');
}

function svgScatter(points, p) {
  const W = 460, H = 230, pad = { l: 38, r: 10, t: 10, b: 28 };
  const q = (arr, k) => { const s = arr.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(k * (s.length - 1)))]; };
  const xMax = Math.max(1.2, q(points.map((x) => x.mae), 0.99) * 1.05);
  const yMax = Math.max(p.tp1_r + 0.5, q(points.map((x) => x.mfe), 0.98) * 1.05);
  const sx = (x) => pad.l + Math.min(x, xMax) / xMax * (W - pad.l - pad.r);
  const sy = (y) => H - pad.b - Math.min(y, yMax) / yMax * (H - pad.t - pad.b);
  let g = '';
  // Referencias: stop inicial (MAE = 1R) y objetivos
  g += `<line x1="${sx(1)}" x2="${sx(1)}" y1="${pad.t}" y2="${H - pad.b}" stroke="#ef5350" stroke-dasharray="3,3" opacity=".6"/><text x="${sx(1) + 3}" y="${pad.t + 10}" fill="#ef5350" font-size="10">stop 1R</text>`;
  [['TP1', p.tp1_r], ['TP2', p.tp2_r], ['TP3', p.tp3_r], [`trail +${p.trail_act_r}R`, p.trail_act_r]].forEach(([lbl, v]) => {
    if (!(v < yMax)) return;
    g += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${sy(v)}" y2="${sy(v)}" stroke="${lbl.startsWith('trail') ? '#f0b429' : '#26a69a'}" stroke-dasharray="2,4" opacity=".5"/><text x="${W - pad.r - 2}" y="${sy(v) - 3}" fill="#7d8699" font-size="9.5" text-anchor="end">${lbl}</text>`;
  });
  for (const pt of points) {
    const col = pt.r > 0 ? '#26a69a' : '#ef5350';
    g += `<circle cx="${sx(pt.mae).toFixed(1)}" cy="${sy(pt.mfe).toFixed(1)}" r="3" fill="${col}" fill-opacity=".55" stroke="${col}" stroke-width=".6"><title>#${pt.id} · MAE ${pt.mae.toFixed(2)}R · MFE ${pt.mfe.toFixed(2)}R · resultado ${pt.r.toFixed(2)}R</title></circle>`;
  }
  const ticks = (max, f) => [0, max / 2, max].map(f).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="scatter">
    <line x1="${pad.l}" x2="${W - pad.r}" y1="${H - pad.b}" y2="${H - pad.b}" stroke="#2a3245"/>
    <line x1="${pad.l}" x2="${pad.l}" y1="${pad.t}" y2="${H - pad.b}" stroke="#2a3245"/>
    ${g}
    ${ticks(xMax, (v) => `<text x="${sx(v)}" y="${H - 14}" fill="#7d8699" font-size="10" text-anchor="middle">${v.toFixed(1)}</text>`)}
    ${ticks(yMax, (v) => `<text x="${pad.l - 4}" y="${sy(v) + 3}" fill="#7d8699" font-size="10" text-anchor="end">${v.toFixed(1)}</text>`)}
    <text x="${W - pad.r}" y="${H - 2}" fill="#7d8699" font-size="10" text-anchor="end">MAE (R) → cuánto fue en contra</text>
    <text x="${pad.l + 4}" y="${pad.t + 10}" fill="#7d8699" font-size="10">↑ MFE (R) · verde = ganadora</text></svg>`;
}

function renderExitCompare(rows) {
  const { $, fmt, cls } = ctx;
  if (!rows) { $('#exitTable').innerHTML = ''; return; }
  const head = '<thead><tr><th>Salida (mismas señales)</th><th>Ops</th><th>Acierto</th><th>PF</th><th>Expect.</th><th>Rentab.</th><th>Máx. DD</th><th>Sharpe</th><th>Velas</th></tr></thead>';
  const best = Math.max(...rows.map((r) => r.exp ?? -99));
  const body = rows.map((r) => `<tr class="${r.current ? 'cur' : ''}">
    <td class="txt">${r.current ? '● ' : ''}${r.label}</td><td>${r.n}</td><td>${fmt.num(r.win, 1)}%</td><td>${fmt.num(r.pf, 2)}</td>
    <td class="${cls(r.exp)}">${fmt.r(r.exp)}${r.exp === best && rows.length > 1 ? ' ★' : ''}</td><td class="${cls(r.ret)}">${fmt.pct(r.ret, 1)}</td>
    <td class="neg">${fmt.pct(r.max_dd, 1, false)}</td><td>${fmt.num(r.sharpe, 2)}</td><td>${fmt.num(r.avg_bars, 0)}</td></tr>`).join('');
  $('#exitTable').innerHTML = head + '<tbody>' + body + '</tbody>';
}

// ─────────────────────────────────── Walk-Forward ───────────────────────────────────
async function runWfa() {
  const { $, state, alertBar, escapeHtml } = ctx;
  if (busy) return;
  const raw = state.raw;
  if (!raw) { alertBar('Ejecuta primero un análisis.', 'warn'); return; }
  busy = true;
  const btn = $('#wfaRun');
  btn.disabled = true;
  const opts = {
    folds: Number($('#wfaFolds').value), trainMult: Number($('#wfaTrain').value), anchored: $('#wfaAnchored').checked,
    minTrades: Number($('#wfaMin').value) || 10, comm: raw.comm, slip: raw.slip,
  };
  const t0 = performance.now();
  try {
    const res = await walkForward(raw.data, raw.params, raw.htf, opts, (txt, f) => { $('#wfaProgress').textContent = `${txt} · ${Math.round(f * 100)}%`; });
    $('#wfaProgress').textContent = `Hecho en ${((performance.now() - t0) / 1000).toFixed(1)} s · ${res.candidates} candidatos × ${res.folds} ventanas · ${raw.asset.name} ${raw.tf}`;
    renderWfa(res);
  } catch (e) {
    console.error(e);
    $('#wfaProgress').textContent = '';
    $('#wfaOut').innerHTML = `<div class="alert error">${escapeHtml(e.message)}</div>`;
  } finally {
    busy = false;
    btn.disabled = false;
  }
}

function renderWfa(w) {
  const { $, fmt, cls } = ctx;
  const d = (ts) => fmt.date(ts, false);
  const card = (l, v, s = '', k = '') => `<div class="card"><div class="lbl">${l}</div><div class="val ${k}">${v}</div>${s ? `<div class="sub">${s}</div>` : ''}</div>`;
  const checks = w.checks.map((c) => `<li><span class="ic ${c.ok ? 'pos' : 'neg'}">${c.ok ? '✓' : '✗'}</span><span>${c.text}</span></li>`).join('');
  const summary = w.robust
    ? '<li class="verdict-summary ok">Supera las pruebas Walk-Forward básicas. Aun así, cada cambio de parámetros que hagas después cuenta como otra prueba: confirma en Demo.</li>'
    : '<li class="verdict-summary ko">NO supera el Walk-Forward: los resultados del backtest completo probablemente están inflados por haber elegido los parámetros con datos que ya conocías.</li>';
  const rows = w.rows.map((r) => `<tr>
    <td>${r.k}</td><td class="txt">${d(r.train[0])} → ${d(r.train[1])}</td><td class="txt">${d(r.test[0])} → ${d(r.test[1])}</td>
    <td class="txt">${r.no_sample ? '<span class="warnc" title="Ningún candidato llegó al mínimo de operaciones: se usan los parámetros fijos">fijos (sin muestra)</span>' : r.chosen}</td>
    <td>${r.is.n}</td><td class="${cls(r.is.exp)}">${fmt.r(r.is.exp)}</td>
    <td>${r.oos.n}</td><td class="${cls(r.oos.exp)}">${fmt.r(r.oos.exp)}</td><td>${fmt.num(r.oos.pf, 2)}</td><td class="${cls(r.oos.total)}">${fmt.r(r.oos.total, 1)}</td>
    <td>${r.base_oos.n}</td><td class="${cls(r.base_oos.exp)}">${fmt.r(r.base_oos.exp)}</td></tr>`).join('');
  const choice = Object.entries(w.choice).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<span class="chip">${k}: <b>${v}</b></span>`).join('');
  $('#wfaOut').innerHTML = `
    <ul class="verdict">${checks}${summary}</ul>
    <div class="cards">
      ${card('Ops. fuera de muestra', w.oos.n, `${w.folds} ventanas de ${w.bars_per_test} velas`)}
      ${card('Expectativa OOS', fmt.r(w.oos.exp), `total ${fmt.r(w.oos.total, 1)}`, cls(w.oos.exp))}
      ${card('PF OOS (en R)', fmt.num(w.oos.pf, 2), `acierto ${fmt.num(w.oos.win, 1)}%`, w.oos.pf >= 1.2 ? 'pos' : w.oos.pf < 1 ? 'neg' : 'warnc')}
      ${card('Eficiencia WF', w.wfe == null ? '—' : Math.round(w.wfe * 100) + '%', 'R/vela OOS ÷ IS', w.wfe >= 0.5 ? 'pos' : 'neg')}
      ${card('Ventanas positivas', fmt.num(w.pct_pos, 0) + '%', 'de las que operaron')}
      ${card('Parámetros fijos OOS', fmt.r(w.base_oos.exp), `${w.base_oos.n} ops · total ${fmt.r(w.base_oos.total, 1)}`, cls(w.base_oos.exp))}
    </div>
    <div class="grid-2" style="margin-top:12px">
      <div><h4>Curva fuera de muestra concatenada (R acumulado)</h4><div class="svg-box tall">${svgCurves([
        { pts: w.base_curve.pts, color: '#f0b429', label: 'Parámetros fijos' },
        { pts: w.curve.pts, color: '#3d7bfd', label: 'Walk-Forward (re-optimizado)' },
      ])}</div></div>
      <div><h4>Mapa de estabilidad (histórico completo, expectativa en R)</h4>${stabilityTable(w.surface)}
        <div class="muted small" style="margin-top:6px">Una <b>meseta</b> (vecinos con resultados parecidos) es robusta; un <b>pico aislado</b> suele ser ruido. Este mapa es in-sample: sirve para ver la forma, no para elegir.</div></div>
    </div>
    <div class="panel-head small"><h4>Ventanas (entrenamiento ${w.trainMult}× la de prueba · ${w.anchored ? 'ancladas al inicio' : 'móviles'} · mínimo ${w.minTrades} operaciones para elegir)</h4></div>
    <div class="table-scroll"><table class="tbl"><thead><tr><th>#</th><th>Entrenamiento</th><th>Prueba (OOS)</th><th>Elegido</th><th>IS ops</th><th>IS exp.</th><th>OOS ops</th><th>OOS exp.</th><th>OOS PF</th><th>OOS total</th><th>Fijos ops</th><th>Fijos exp.</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="reasons">${choice}</div>`;
}

function stabilityTable(surface) {
  const { fmt } = ctx;
  const thr = [...new Set(surface.map((s) => s.min_score))].sort((a, b) => a - b);
  const cols = [];
  for (const ex of ['Clásico', 'Híbrido', 'Trailing']) for (const ad of [false, true]) cols.push({ ex, ad });
  const base = surface[0];
  const vals = surface.map((s) => s.exp).filter((x) => x != null);
  const m = Math.max(0.05, ...vals.map(Math.abs));
  const cell = (s) => {
    if (!s) return '<td class="muted">·</td>';
    if (s.exp == null) return `<td class="muted" title="${s.n} ops">—</td>`;
    const a = Math.min(1, Math.abs(s.exp) / m) * 0.55;
    const bg = s.exp >= 0 ? `rgba(38,166,154,${a})` : `rgba(239,83,80,${a})`;
    const isBase = s === base;
    return `<td style="background:${bg}${isBase ? ';outline:1px solid #f0b429' : ''}" title="${s.label} · ${s.n} ops · PF ${fmt.num(s.pf, 2)}">${fmt.num(s.exp, 2)}<small class="muted"> ${s.n}</small></td>`;
  };
  const head = `<thead><tr><th>Umbral</th>${cols.map((c) => `<th>${c.ex}${c.ad ? ' · ad.' : ''}</th>`).join('')}</tr></thead>`;
  const body = thr.map((t) => `<tr><td>${t}</td>${cols.map((c) => cell(surface.find((s) => s.min_score === t && s.exit === c.ex && s.adapt === c.ad))).join('')}</tr>`).join('');
  return `<table class="tbl heat">${head}<tbody>${body}</tbody></table>`;
}

/** Curvas de R acumulado frente al tiempo (SVG ligero). */
function svgCurves(series) {
  const W = 460, H = 210, pad = { l: 40, r: 10, t: 18, b: 22 };
  const all = series.flatMap((s) => s.pts);
  if (!all.length) return '<div class="muted small">Sin operaciones fuera de muestra.</div>';
  const t0 = Math.min(...all.map((p) => p.t)), t1 = Math.max(...all.map((p) => p.t));
  let lo = Math.min(0, ...all.map((p) => p.r)), hi = Math.max(0, ...all.map((p) => p.r));
  if (hi === lo) hi = lo + 1;
  const sx = (t) => pad.l + (t1 > t0 ? (t - t0) / (t1 - t0) : 0.5) * (W - pad.l - pad.r);
  const sy = (y) => pad.t + (1 - (y - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const paths = series.map((s) => {
    if (!s.pts.length) return '';
    let dd = `M${sx(s.pts[0].t).toFixed(1)},${sy(0).toFixed(1)}`;
    s.pts.forEach((p) => { dd += `L${sx(p.t).toFixed(1)},${sy(p.r).toFixed(1)}`; });
    return `<path d="${dd}" fill="none" stroke="${s.color}" stroke-width="1.6"/>`;
  }).join('');
  const legend = series.map((s, k) => `<text x="${pad.l + 4 + k * 190}" y="11" fill="${s.color}" font-size="10">■ ${s.label}</text>`).join('');
  const yt = [...new Set([lo, 0, hi])].map((v) => `<text x="${pad.l - 4}" y="${sy(v) + 3}" fill="#7d8699" font-size="10" text-anchor="end">${v.toFixed(0)}R</text>`).join('');
  const xt = [t0, t1].map((t, k) => `<text x="${sx(t)}" y="${H - 6}" fill="#7d8699" font-size="10" text-anchor="${k ? 'end' : 'start'}">${new Date(t * 1000).toISOString().slice(0, 10)}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}"><line x1="${pad.l}" x2="${W - pad.r}" y1="${sy(0)}" y2="${sy(0)}" stroke="#2a3245"/>${paths}${legend}${yt}${xt}</svg>`;
}
