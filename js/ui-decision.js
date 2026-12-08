// ═════════════════════════════════════════════════════════════════════════════
// Panel «¿Qué hago ahora?» · semáforo, plan de la operación, comité y alertas al cierre de vela.
//
// Todo se lee de la ÚLTIMA VELA CERRADA del análisis (mismas señales que el backtest, sin
// repintado). Con las alertas activadas, la web vuelve a calcular en silencio cuando cierra la
// vela siguiente y avisa (sonido + notificación del navegador) si aparece una nueva orden.
// ═════════════════════════════════════════════════════════════════════════════
const ALERT_KEY = 'cae-decision-alerts-v1';
const SEEN_KEY = 'cae-decision-seen-v1';
const TF_SEC = { '1H': 3600, '4H': 14400, '1D': 86400 };
let ctx = null;
let last = null;           // último análisis mostrado
let timer = null;
let nextCheck = 0;
let audio = null;

export function initDecision(c) {
  ctx = c;
  clearInterval(timer);
  timer = setInterval(tick, 15000);
}

const alertsOn = () => localStorage.getItem(ALERT_KEY) === '1';

function setAlerts(on) {
  localStorage.setItem(ALERT_KEY, on ? '1' : '0');
  if (on) {
    try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch { /* sin permisos */ }
    beep(0, true);   // desbloquea el audio con el clic del usuario
    scheduleNext();
  }
  if (last) renderDecision(last.js, { quiet: true, noAlert: true });
}

function scheduleNext() {
  if (!last) return;
  const tf = last.js.meta.tf;
  const lastT = last.js.meta.end;
  // La vela con apertura lastT cerró en lastT + tf; la siguiente cierra en lastT + 2·tf (+20 s de margen del proveedor)
  nextCheck = (lastT + 2 * TF_SEC[tf] + 20) * 1000;
}

async function tick() {
  if (!last || !alertsOn() || !ctx) return;
  const src = last.js.meta.source || '';
  if (last.js.meta.asset_key === 'CSV' || src.startsWith('Demo') || src.startsWith('CSV')) return;
  updateCountdown();
  if (Date.now() < nextCheck || ctx.state.running) return;
  const before = last.js.meta.end;
  await ctx.rerun({ quiet: true });
  // Mercado cerrado (fin de semana, noche): si no llegó vela nueva, se espera antes de reintentar
  if (last && last.js.meta.end === before) nextCheck = Date.now() + Math.min(TF_SEC[last.js.meta.tf] * 1000, 15 * 60 * 1000);
}

function updateCountdown() {
  const el = document.getElementById('decCountdown');
  if (!el || !last) return;
  const ms = nextCheck - Date.now();
  const src = last.js.meta.source || '';
  if (alertsOn() && (src.startsWith('Demo') || src.startsWith('CSV'))) { el.textContent = 'demo/CSV: no llegan velas nuevas'; return; }
  el.textContent = !alertsOn() ? '' : ms > 0 ? `próximo cierre en ${fmtDur(ms)}` : 'comprobando nueva vela…';
}
const fmtDur = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m}:${String(ss).padStart(2, '0')}`;
};

// ─── Sonido (WebAudio, sin archivos) y notificación ──────────────────────────
function beep(dir, silent = false) {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    if (silent) return;
    const notes = dir === 1 ? [660, 880, 1100] : dir === -1 ? [880, 660, 440] : [700, 700];
    notes.forEach((f, k) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'sine'; o.frequency.value = f;
      const t0 = audio.currentTime + k * 0.18;
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.25, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      o.connect(g).connect(audio.destination); o.start(t0); o.stop(t0 + 0.17);
    });
  } catch { /* sin audio */ }
}

function fireAlert(dec, js) {
  const key = `${js.meta.asset_key}|${js.meta.symbol}|${js.meta.tf}|${js.meta.end}|${dec.code}`;
  if (localStorage.getItem(SEEN_KEY) === key) return;
  localStorage.setItem(SEEN_KEY, key);
  beep(dec.code === 'buy' ? 1 : -1);
  const title = `${dec.label} · ${js.meta.asset} ${js.meta.tf}`;
  const body = dec.plan ? `Entrada ${ctx.fmt.price(dec.plan.entry)} · SL ${ctx.fmt.price(dec.plan.sl)} · ${dec.why}` : dec.why;
  try { if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, tag: 'cae-decision' }); } catch { /* sin notificaciones */ }
  ctx.alertBar(`🔔 ${ctx.escapeHtml(title)} — ${ctx.escapeHtml(body)}`, dec.code === 'buy' ? 'ok' : 'warn');
}

// ─── Lógica del semáforo ─────────────────────────────────────────────────────
const VOTE_TXT = { 1: 'Compra', '-1': 'Venta', 0: 'Neutral' };

/** Tamaño con el CAPITAL configurado (no el del backtest) y el % de riesgo. */
function sizing(p, entry, dist) {
  const invest = String(p.account_mode || '').startsWith('Invest');
  const lev = invest ? Math.min(1, p.max_lev) : p.max_lev;
  const risk = p.equity * p.risk_pct / 100;
  const byRisk = dist > 0 ? risk / dist : 0;
  const cap = p.equity * lev / entry;
  const units = Math.min(byRisk, cap);
  return { units, notional: units * entry, risk: units * dist, capped: cap < byRisk, lev: units * entry / p.equity };
}

function buildPlan(p, dir, entry, dist, provisional) {
  const trailOnly = p.exit_mode && p.exit_mode.startsWith('Trailing');
  const classic = !p.exit_mode || p.exit_mode.startsWith('Clásico');
  const sl = entry - dir * dist;
  return {
    dir, entry, sl, dist, provisional,
    tp1: trailOnly ? null : entry + dir * p.tp1_r * dist,
    tp2: classic ? entry + dir * p.tp2_r * dist : null,
    tp3: classic ? entry + dir * p.tp3_r * dist : null,
    size: sizing(p, entry, dist),
  };
}

export function decide(js) {
  const c = js.committee, h = js.hud, p = js.params, ot = h.open_trade;
  const lastT = js.meta.end;
  const invest = String(p.account_mode || '').startsWith('Invest');
  const snap = c ? c.snapshot : null;
  const comMode = c && c.active;
  const evNow = js.events.filter((e) => e.t === lastT);
  const exitNow = evNow.find((e) => e.type === 'exit');
  const close = h.close;
  const regBlocked = h.regime === 2 || h.regime === 3;

  if (ot && ot.entry_time === lastT) {
    const plan = buildPlan(p, ot.dir, ot.signal_price, Math.abs(ot.signal_price - ot.sl), false);
    return ot.dir === 1
      ? { code: 'buy', cls: 'sem-buy', label: '🟢 COMPRAR AHORA', why: comMode ? `Comité ${ot.setup.replace('Comité ', '')} a favor · confianza ${ot.score}% · ${h.regime_text}` : `Señal CAE ${ot.setup} · ${ot.score}/100 · ${h.regime_text}`, plan }
      : { code: 'sell', cls: 'sem-sell', label: '🔴 VENDER (ABRIR CORTO)', why: `${comMode ? `Comité ${ot.setup.replace('Comité ', '')} · confianza ${ot.score}%` : `Señal CAE ${ot.setup} · ${ot.score}/100`} · ${h.regime_text}`, plan };
  }
  if (exitNow) {
    return { code: 'close', cls: 'sem-sell', label: '🔴 VENDER / CERRAR POSICIÓN', why: `El modelo cierra el ${exitNow.dir === 1 ? 'largo' : 'corto'} en esta vela: ${exitNow.reason}${exitNow.r != null ? ` (${exitNow.r >= 0 ? '+' : ''}${exitNow.r.toFixed(2)}R)` : ''}.`, plan: null };
  }
  if (ot) {
    return { code: 'hold', cls: 'sem-hold', label: ot.dir === 1 ? '🔵 MANTENER LARGO' : '🔵 MANTENER CORTO', why: `Posición del modelo abierta desde ${ctx.fmt.date(ot.entry_time)} · stop actual ${ctx.fmt.price(ot.current_sl)}${ot.tp1_hit ? ' · TP1 ✓' : ''}${ot.trail_on ? ' · trailing activo' : ''}. No añadas: el sistema opera una posición a la vez.`, plan: null };
  }
  if (regBlocked) {
    return { code: 'wait', cls: 'sem-wait', label: '⚪ ESPERAR — NO OPERAR', why: `Régimen ${h.regime_text}: el meta-decisor bloquea cualquier entrada.`, plan: null };
  }
  // ¿Casi lista? (votos vivos a favor sin consenso suficiente, o CAE a ≤ 10 puntos del umbral)
  if (comMode && snap) {
    const dirs = [1, -1].filter((d) => !(d === -1 && (invest || p.direction === 'Solo largos')) && !(d === 1 && p.direction === 'Solo cortos'));
    let best = null;
    for (const d of dirs) {
      const nv = d === 1 ? snap.n_long : snap.n_short, no = d === 1 ? snap.n_short : snap.n_long;
      const w = d === 1 ? snap.w_long : snap.w_short;
      if (nv >= 1 && no === 0 && (!best || nv > best.nv || (nv === best.nv && w > best.w))) best = { d, nv, w, conf: d === 1 ? snap.conf_long : snap.conf_short };
    }
    if (best) {
      const e = c.params;
      const miss = [];
      if (best.nv < e.ens_min_votes) miss.push(`${e.ens_min_votes - best.nv} estrategia(s) más a favor`);
      if (best.w < e.ens_min_weight) miss.push(`peso ${best.w.toFixed(2)} de ${e.ens_min_weight}`);
      if (best.conf < e.ens_min_conf) miss.push(`confianza ${best.conf}% de ${e.ens_min_conf}%`);
      if (!miss.length) miss.push('un gatillo nuevo en la próxima vela cerrada');
      const sugg = best.d === 1 ? snap.sugg_long : snap.sugg_short;
      return {
        code: 'watch', cls: 'sem-watch', label: '🟡 EN OBSERVACIÓN / CASI LISTA',
        why: `${best.nv}/4 a favor de ${best.d === 1 ? 'COMPRAR' : 'VENDER'}. Falta: ${miss.join(' · ')}.`,
        plan: buildPlan(p, best.d, close, sugg.dist, true), from: sugg.from,
      };
    }
  } else if (!comMode) {
    const gapL = h.score_long - h.thr_long, gapS = h.score_short - h.thr_short;
    const d = gapL >= gapS || invest ? 1 : -1;
    const g = d === 1 ? gapL : gapS;
    if (g >= -10) return { code: 'watch', cls: 'sem-watch', label: '🟡 EN OBSERVACIÓN / CASI LISTA', why: `Score ${d === 1 ? 'largo' : 'corto'} a ${Math.abs(Math.round(g))} puntos del umbral; falta el gatillo.`, plan: null };
  }
  return { code: 'wait', cls: 'sem-wait', label: '⚪ ESPERAR — NO OPERAR', why: `${h.regime_text} · ninguna estrategia vota a favor ahora. No hay ventaja estadística: no operar también es una posición.`, plan: null };
}

// ─── Render ──────────────────────────────────────────────────────────────────
function planHtml(dec, js) {
  const { fmt, escapeHtml } = ctx;
  const P = dec.plan;
  if (!P) return '';
  const pct = (x) => `${((x / P.entry - 1) * 100 >= 0 ? '+' : '')}${fmt.num((x / P.entry - 1) * 100, 2)}%`;
  const asset = ctx.state.raw ? ctx.state.raw.asset : null;
  const stockOk = asset && (asset.cls === 'stock' || asset.key === 'DEMO');
  const invest = String(js.params.account_mode || '').startsWith('Invest');
  let btn, note;
  if (P.dir === -1) { btn = 'disabled'; note = 'Trading 212 Invest (la única cuenta con API) <b>no permite cortos</b>: este plan solo sirve para CFD.'; }
  else if (!stockOk) { btn = 'disabled'; note = 'Trading 212 Invest por API solo opera <b>acciones y ETF</b>; este mercado no.'; }
  else if (P.provisional) { btn = ''; note = 'Plan provisional: se abrirá el ticket con la última vela; el sistema solo compra con señal confirmada al cierre.'; }
  else { btn = ''; note = 'Abre el ticket de la pestaña Ejecución (modo Invest, solo largos). Siempre pide confirmación.'; }
  const row = (lbl, v, extra = '') => `<tr><td>${lbl}</td><td>${v}${extra ? ` <span class="tag">${extra}</span>` : ''}</td></tr>`;
  return `<div class="plan">
    <h5><span>${P.provisional ? 'Plan si se confirma' : 'Plan de la operación'}</span><span>${P.dir === 1 ? '<span class="pos">LARGO</span>' : '<span class="neg">CORTO</span>'}</span></h5>
    <table>
      ${row(P.provisional ? 'Entrada (≈ último cierre)' : 'Entrada (cierre de la vela)', fmt.price(P.entry))}
      ${row('<span class="neg">Stop Loss</span>', `<span class="neg">${fmt.price(P.sl)}</span>`, pct(P.sl))}
      ${P.tp1 != null ? row('<span class="pos">TP1</span> · ' + js.params.tp1_r + 'R', fmt.price(P.tp1), pct(P.tp1)) : row('Salida', 'trailing ATR', 'sin objetivo fijo')}
      ${P.tp2 != null ? row('<span class="pos">TP2</span> · ' + js.params.tp2_r + 'R', fmt.price(P.tp2), pct(P.tp2)) : (P.tp1 != null ? row('Resto', 'trailing ATR', '') : '')}
      ${P.tp3 != null ? row('<span class="pos">TP3</span> · ' + js.params.tp3_r + 'R', fmt.price(P.tp3), pct(P.tp3)) : ''}
      ${row('Cantidad', `${fmt.units(P.size.units)} uds`, `${fmt.money(P.size.notional)} de nominal`)}
      ${row('Riesgo si salta el stop', fmt.money(P.size.risk), `${fmt.num(js.params.risk_pct, 2)}% de ${fmt.money(js.params.equity)}`)}
    </table>
    ${P.size.capped ? `<div class="exec-note warnc">Tamaño limitado por el apalancamiento máximo (${invest ? '1x en Invest' : js.params.max_lev + 'x'}): el riesgo real es menor que el ${fmt.num(js.params.risk_pct, 2)}%.</div>` : ''}
    <button class="btn-primary exec-btn" id="decExec" ${btn}>⚡ Ejecutar en Trading 212</button>
    <div class="exec-note">${note}${dec.from ? ` · Stop sugerido por ${escapeHtml(dec.from)}.` : ''}</div>
  </div>`;
}

function committeeHtml(js) {
  const c = js.committee;
  if (!c) return '';
  const s = c.snapshot;
  const word = (v) => (v === 1 ? 'Compra' : v === -1 ? 'Venta' : 'Neutral');
  const rows = s.rows.map((r) => `<tr>
    <td>${r.name}</td>
    <td class="${r.vote === 1 ? 'vote-b' : r.vote === -1 ? 'vote-s' : 'vote-n'}">${word(r.vote)}${r.vote ? ` <b>${r.conf}%</b>` : ''}${r.vote && r.age ? ` <span class="w">hace ${r.age}v</span>` : r.fresh ? ' <span class="w">ahora</span>' : ''}</td>
    <td class="r w">peso ${s.blocked ? '—' : r.weight}</td></tr>`).join('');
  const final = s.decision === 1 ? '<b class="vote-b">COMPRAR</b>' : s.decision === -1 ? '<b class="vote-s">VENDER</b>' : s.blocked ? '<b>BLOQUEADO (régimen)</b>' : '<b>ESPERAR</b>';
  const line = s.rows.map((r) => `${r.name}: ${word(r.vote)}${r.vote ? ' ' + r.conf + '%' : ''}`).join(' | ');
  return `<div>
    <div class="dec-title"><span>Comité ${c.active ? '' : '(informativo: decide solo CAE)'}</span><span>${s.n_long}▲ ${s.n_short}▼ · mín. ${c.params.ens_min_votes} votos</span></div>
    <table class="comm-mini">${rows}</table>
    <div class="comm-line" style="margin-top:6px">${line} → DECISIÓN FINAL: ${final}</div>
  </div>`;
}

export function renderDecision(js, { quiet = false, noAlert = false } = {}) {
  if (!ctx) return;
  const { $, fmt } = ctx;
  last = { js };
  scheduleNext();
  const dec = decide(js);
  const box = $('#decision');
  box.classList.remove('hidden');
  box.innerHTML = `
    <div class="dec-title"><span>¿Qué hago ahora?</span><span>vela cerrada ${fmt.date(js.meta.end)} UTC</span></div>
    <div class="semaforo ${dec.cls}"><div class="light"></div><div><div class="big">${dec.label}</div><div class="why">${ctx.escapeHtml(dec.why)}</div></div></div>
    ${planHtml(dec, js)}
    ${committeeHtml(js)}
    <div class="dec-tools">
      <label title="Vuelve a calcular cuando cierra cada vela y avisa con sonido y notificación si hay una nueva orden"><input type="checkbox" id="decAlerts" ${alertsOn() ? 'checked' : ''}> 🔔 Avisarme al cierre de vela</label>
      <span id="decCountdown"></span>
    </div>`;
  $('#decAlerts').onchange = (e) => setAlerts(e.target.checked);
  const btn = $('#decExec');
  if (btn) btn.onclick = () => {
    const a = ctx.state.raw.asset;
    const key = a.key === 'CUSTOM' ? (a.source === 'binance' ? `binance:${a.symbol}` : a.symbol) : a.key;
    ctx.openTicket(key, js.meta.tf);
  };
  updateCountdown();
  if (!noAlert && alertsOn() && ['buy', 'sell', 'close'].includes(dec.code)) fireAlert(dec, js);
  return dec;
}
