// Panel del Backtest: comité de estrategias frente a cada estrategia por separado.
const COLORS = { committee: '#f0b429', cae: '#3d7bfd', trend: '#26a69a', mr: '#ab47bc', sqz: '#ff7043' };

function svgEquity(t, rows) {
  const W = 520, H = 230, pad = { l: 46, r: 10, t: 30, b: 22 };
  const n = t.length;
  if (n < 2) return '<div class="muted small">Sin datos.</div>';
  // Escala logarítmica del capital (una curva de +1000 % no aplasta a las demás)
  const L = (v) => Math.log(Math.max(0.01, 1 + v / 100));
  let lo = 0, hi = 0;
  for (const r of rows) for (const v of r.curve) if (v != null) { const y = L(v); if (y < lo) lo = y; if (y > hi) hi = y; }
  if (hi - lo < 0.05) { hi += 0.025; lo -= 0.025; }
  const sx = (i) => pad.l + (i / (n - 1)) * (W - pad.l - pad.r);
  const sy = (y) => pad.t + (1 - (y - lo) / (hi - lo)) * (H - pad.t - pad.b);
  // El comité se dibuja el último (encima) y más grueso
  const order = [...rows.slice(1), rows[0]];
  const paths = order.map((r) => {
    let d = '';
    r.curve.forEach((v, i) => { if (v != null) d += `${d ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(L(v)).toFixed(1)}`; });
    return `<path d="${d}" fill="none" stroke="${COLORS[r.k]}" stroke-width="${r.k === 'committee' ? 2.4 : 1.2}" opacity="${r.k === 'committee' ? 1 : 0.85}"/>`;
  }).join('');
  const legend = rows.map((r, k) => `<text x="${pad.l + (k % 3) * 150}" y="${11 + Math.floor(k / 3) * 12}" fill="${COLORS[r.k]}" font-size="10">■ ${r.name}</text>`).join('');
  const cands = [-90, -75, -50, -25, -10, 0, 10, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
  const minGap = 13 / (H - pad.t - pad.b) * (hi - lo);
  const ticks = [];
  for (const v of cands) { const y = L(v); if (y >= lo - 1e-9 && y <= hi + 1e-9 && ticks.every((u) => Math.abs(L(u) - y) >= minGap)) ticks.push(v); }
  const yt = ticks.map((v) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${sy(L(v))}" y2="${sy(L(v))}" stroke="${v === 0 ? '#2a3245' : '#161c28'}"/><text x="${pad.l - 4}" y="${sy(L(v)) + 3}" fill="#7d8699" font-size="10" text-anchor="end">${v > 0 ? '+' : ''}${v}%</text>`).join('');
  const xt = [0, n - 1].map((i, k) => `<text x="${sx(i)}" y="${H - 6}" fill="#7d8699" font-size="10" text-anchor="${k ? 'end' : 'start'}">${new Date(t[i] * 1000).toISOString().slice(0, 10)}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}">${yt}${paths}${legend}${xt}<text x="${W - pad.r}" y="${H - 14}" fill="#4c5568" font-size="9" text-anchor="end">escala logarítmica</text></svg>`;
}

export function renderCommittee(js, ctx) {
  const { $, fmt } = ctx;
  const c = js.committee;
  if (!c) { $('#comPanel').classList.add('hidden'); return; }
  $('#comPanel').classList.remove('hidden');
  const rows = c.table;
  const pfv = (r) => (r.n >= 10 && r.pf != null ? r.pf : -1);
  const bestPf = Math.max(...rows.map(pfv));
  const pf = (x) => (x == null ? '—' : fmt.num(x, 2));
  $('#comInfo').textContent = `Decide: ${c.mode}${c.active ? '' : ' (el comité se muestra solo como comparación)'}`;
  $('#comTable').innerHTML = `<thead><tr><th>Estrategia</th><th>Ops</th><th>▲/▼</th><th>Acierto</th><th>Profit Factor</th><th>Expect.</th><th>Rentab.</th><th>DD máx.</th><th>Sharpe</th></tr></thead><tbody>${rows.map((r) => `
    <tr class="${r.k === 'committee' ? 'com' : ''} ${pfv(r) === bestPf && bestPf > 0 ? 'best' : ''}" title="${ctx.escapeHtml(r.long)}">
      <td class="txt"><span style="color:${COLORS[r.k]}">■</span> ${r.name}</td><td>${r.n}</td><td>${r.longs}/${r.shorts}</td>
      <td>${r.win == null ? '—' : fmt.num(r.win, 1) + '%'}</td><td class="${r.pf >= 1 ? 'pos' : r.pf != null ? 'neg' : ''}">${pf(r.pf)}</td>
      <td class="${ctx.cls(r.exp)}">${fmt.r(r.exp)}</td><td class="${ctx.cls(r.ret)}">${fmt.pct(r.ret, 1)}</td>
      <td class="neg">${fmt.num(r.max_dd, 1)}%</td><td>${fmt.num(r.sharpe, 2)}</td></tr>`).join('')}</tbody>`;
  const com = rows[0];
  const singles = rows.slice(1).filter((r) => r.n >= 10 && r.pf != null);
  const notes = [];
  if (com.n < 30) notes.push(`<li class="warnc">El comité solo tiene ${com.n} operaciones: muestra insuficiente para compararlo con nada.</li>`);
  if (singles.length && com.pf != null) {
    const beat = singles.filter((r) => com.pf > r.pf).length;
    const bestS = singles.reduce((a, b) => (b.pf > a.pf ? b : a));
    notes.push(`<li>Profit Factor del comité ${pf(com.pf)} vs mejor estrategia sola (${bestS.name}) ${pf(bestS.pf)}: supera a ${beat} de ${singles.length}.</li>`);
    const dd = singles.filter((r) => com.max_dd > r.max_dd).length;
    notes.push(`<li>Drawdown máximo del comité ${fmt.num(com.max_dd, 1)}%: menor que el de ${dd} de ${singles.length} estrategias.</li>`);
  }
  notes.push('<li>Todo es <b>in-sample</b> y con los pesos y umbrales por defecto (no optimizados). Que el comité gane aquí no prueba nada: confírmalo en el Walk-Forward (usa el mismo modo de decisión) y en varios activos.</li>');
  notes.push('<li>Una estrategia sola entra en cada gatillo; el comité exige consenso, por eso opera menos. Menos operaciones = más ruido estadístico en cada métrica.</li>');
  if (js.meta.source && js.meta.source.startsWith('Demo')) notes.push('<li class="neg">DATOS SIMULADOS: esta comparación no dice nada sobre mercados reales.</li>');
  $('#comNotes').innerHTML = notes.join('');
  $('#comCurves').innerHTML = svgEquity(c.curve_t, rows);
}
