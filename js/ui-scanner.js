// ═════════════════════════════════════════════════════════════════════════════
// Interfaz de la pestaña «Escáner de mercado».
// ═════════════════════════════════════════════════════════════════════════════
import { scanAll, parseWatchlist, sortRows, DEFAULT_WATCHLIST } from './scanner.js';

const KEY = 'cae-scanner-v1';
const AUTO_MS = { '1H': 5 * 60e3, '4H': 15 * 60e3, '1D': 60 * 60e3 };
let ctx = null;
const S = { rows: [], tf: '4H', sort: 'best', abort: null, running: false, timer: null, seenSignals: new Set() };

export function initScanner(c) {
  ctx = c;
  const { $ } = ctx;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { saved = {}; }
  $('#scanList').value = saved.list || DEFAULT_WATCHLIST;
  S.tf = saved.tf || '4H';
  S.sort = saved.sort || 'best';
  $('#scanSort').value = S.sort;
  setTf(S.tf);
  document.querySelectorAll('#scanTf button').forEach((b) => (b.onclick = () => { setTf(b.dataset.tf); persist(); }));
  $('#scanList').onchange = persist;
  $('#scanSort').onchange = () => { S.sort = $('#scanSort').value; persist(); renderTable(); };
  $('#scanBtn').onclick = () => run();
  $('#scanStop').onclick = () => { if (S.abort) S.abort.aborted = true; };
  $('#scanAuto').onchange = () => schedule();
  renderTable();
}

function persist() {
  const { $ } = ctx;
  localStorage.setItem(KEY, JSON.stringify({ list: $('#scanList').value, tf: S.tf, sort: S.sort }));
}
function setTf(tf) {
  S.tf = tf;
  document.querySelectorAll('#scanTf button').forEach((b) => b.classList.toggle('active', b.dataset.tf === tf));
  schedule();
}
function schedule() {
  clearInterval(S.timer);
  S.timer = null;
  if (ctx && ctx.$('#scanAuto').checked) S.timer = setInterval(() => { if (!S.running) run(true); }, AUTO_MS[S.tf]);
}

async function run(auto = false) {
  const { $, getParams, getDataSettings, alertBar } = ctx;
  if (S.running) return;
  const assets = parseWatchlist($('#scanList').value);
  if (!assets.length) { alertBar('La lista de seguimiento está vacía o no tiene tickers válidos.', 'warn'); return; }
  S.running = true;
  S.abort = { aborted: false };
  $('#scanBtn').disabled = true;
  $('#scanStop').classList.remove('hidden');
  const tf = S.tf;
  const params = getParams();
  const t0 = performance.now();
  S.rows = [];
  let done = 0;
  renderTable();
  try {
    await scanAll(assets, tf, params, getDataSettings(), {
      concurrency: 3, abort: S.abort,
      onRow: (row) => {
        done++;
        S.rows.push(row);
        $('#scanInfo').textContent = `Analizando ${done}/${assets.length}… (${row.name})`;
        renderTable();
      },
    });
    const sig = S.rows.filter((r) => r.rank === 4);
    const errs = S.rows.filter((r) => r.error).length;
    $('#scanInfo').textContent = `${S.abort.aborted ? 'Detenido' : 'Completado'} · ${S.rows.length}/${assets.length} activos en ${tf} · ${((performance.now() - t0) / 1000).toFixed(1)} s · ${sig.length} señal(es) en la última vela${errs ? ` · ${errs} sin datos` : ''} · ${new Date().toLocaleTimeString('es-ES')}${auto ? ' (auto)' : ''}`;
    for (const r of sig) {
      const k = `${r.key}|${tf}|${r.time}`;
      if (S.seenSignals.has(k)) continue;
      S.seenSignals.add(k);
      if (auto) ctx.notify(`CAE · ${r.status} en ${r.name} (${tf})`, `Puntuación ${Math.round(r.best)} · cierre ${r.close}`);
    }
  } finally {
    S.running = false;
    $('#scanBtn').disabled = false;
    $('#scanStop').classList.add('hidden');
  }
}

function statusClass(r) {
  if (r.error) return 'err';
  if (r.status === 'SEÑAL COMPRA') return 'sig-l';
  if (r.status === 'SEÑAL VENTA') return 'sig-s';
  if (r.status === 'EN LARGO') return 'pos-l';
  if (r.status === 'EN CORTO') return 'pos-s';
  if (r.status.startsWith('ARMADO') || r.status.startsWith('OBSERVACIÓN')) return 'armed';
  if (r.status.startsWith('BLOQUEADO')) return 'blocked';
  return 'neutral';
}

function committeeCell(c, esc) {
  if (!c) return '<span class="muted small">solo CAE</span>';
  const dots = c.votes.map((v) => {
    const col = v.vote === 1 ? '#26a69a' : v.vote === -1 ? '#ef5350' : '#3a4252';
    const t = `${v.name}: ${v.vote === 1 ? 'compra' : v.vote === -1 ? 'venta' : 'neutral'}${v.vote ? ' ' + v.conf + '%' : ''}`;
    return `<i class="vdot" style="background:${col}" title="${esc(t)}"></i>`;
  }).join('');
  return `${dots} <span class="small muted">${c.n_long}▲ ${c.n_short}▼${c.blocked ? ' · bloq.' : ''}</span>`;
}

function renderTable() {
  const { $, fmt, escapeHtml } = ctx;
  const head = `<thead><tr><th>Activo</th><th>Estado</th><th title="Votos vivos de CAE · Trend · MeanRev · Squeeze">Comité</th><th data-sort="best">Score ▲ / umbral</th><th>Score ▼ / umbral</th><th data-sort="gap">Distancia al umbral</th><th>Régimen</th><th>HTF</th><th>ATR%</th><th>Último cierre</th><th>Vela (UTC)</th><th></th></tr></thead>`;
  if (!S.rows.length) {
    $('#scanTable').innerHTML = head + `<tbody><tr><td colspan="12" class="muted" style="text-align:center;padding:30px">${S.running ? 'Descargando y analizando…' : 'Pulsa <b>Escanear</b>.'}</td></tr></tbody>`;
    return;
  }
  const rows = sortRows(S.rows, S.sort);
  const body = rows.map((r) => {
    if (r.error) return `<tr data-key="${escapeHtml(r.key)}"><td class="txt">${escapeHtml(r.name)}</td><td><span class="st err">SIN DATOS</span></td><td colspan="10" class="txt muted" title="${escapeHtml(r.error)}">${escapeHtml(r.error.slice(0, 140))}</td></tr>`;
    const sc = (s, t, col) => `<span style="color:${s >= t ? col : 'inherit'}">${Math.round(s)}</span> <span class="muted">/ ${Math.round(t)}</span>`;
    const g = r.gap;
    const w = Math.max(0, Math.min(100, (g + 30) / 30 * 100));
    const gcol = g >= 0 ? '#26a69a' : g >= -10 ? '#f0b429' : '#4c5568';
    const htf = r.htf_state === 1 ? '<span class="pos">▲</span>' : r.htf_state === -1 ? '<span class="neg">▼</span>' : '<span class="muted">–</span>';
    return `<tr data-key="${escapeHtml(r.key)}">
      <td class="txt"><b>${escapeHtml(r.name)}</b> <span class="muted small">${escapeHtml(r.symbol || '')}</span></td>
      <td class="txt"><span class="st ${statusClass(r)}">${r.status}</span></td>
      <td class="txt">${committeeCell(r.committee, escapeHtml)}</td>
      <td>${sc(r.score_long, r.thr_long, '#26a69a')}</td><td>${sc(r.score_short, r.thr_short, '#ef5350')}</td>
      <td>${g >= 0 ? '+' : ''}${Math.round(g)} <span class="gapbar"><i style="width:${w}%;background:${gcol}"></i></span></td>
      <td class="txt">${r.regime_text}</td><td>${htf}</td><td>${fmt.num(r.atr_pct, 2)}%</td>
      <td>${Number(r.close).toLocaleString('es-ES', { maximumFractionDigits: r.close >= 100 ? 2 : r.close >= 1 ? 4 : 6 })}</td>
      <td>${fmt.date(r.time)}</td>
      <td><button class="mini-btn" data-act="chart">Gráfico</button> <button class="mini-btn" data-act="trade" ${r.cls === 'stock' || r.key === 'DEMO' ? '' : 'disabled title="Trading 212 Invest solo opera acciones y ETF"'}>Operar</button></td></tr>`;
  }).join('');
  $('#scanTable').innerHTML = head + '<tbody>' + body + '</tbody>';
  $('#scanTable thead').onclick = (ev) => {
    const th = ev.target.closest('th[data-sort]');
    if (!th) return;
    S.sort = th.dataset.sort;
    $('#scanSort').value = S.sort;
    persist();
    renderTable();
  };
  $('#scanTable tbody').onclick = (ev) => {
    const tr = ev.target.closest('tr[data-key]');
    if (!tr) return;
    const row = S.rows.find((x) => x.key === tr.dataset.key);
    if (!row || row.error) return;
    const act = ev.target.closest('button') ? ev.target.closest('button').dataset.act : 'chart';
    if (act === 'trade') ctx.openTicket(row.key, S.tf);
    else ctx.openAsset(row.key, S.tf);
  };
}
