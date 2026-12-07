// ═════════════════════════════════════════════════════════════════════════════
// Interfaz de la pestaña «Ejecución T212»: conexión (simulación / Demo / Real), caja fuerte
// cifrada de claves, modos manual / semi / piloto, límites, kill switch, cuenta, ticket de
// orden, posiciones, órdenes y registro.
//
// Seguridad: las claves NUNCA se escriben en el código ni en el repositorio. O viven como
// secretos del Cloudflare Worker (recomendado) o cifradas con tu frase de paso en este
// navegador (vault.js). Descifradas solo existen en memoria mientras la pestaña está abierta.
// ═════════════════════════════════════════════════════════════════════════════
import { Executor } from './executor.js';
import { T212Client, PaperBroker, suggestTickers } from './t212.js';
import { vaultExists, vaultSave, vaultOpen, vaultClear } from './vault.js';
import { scanOne, resolveAsset } from './scanner.js';
import { ACCOUNT_MODES } from './engine.js';

const CONN_KEY = 'cae-exec-conn-v1';      // solo datos NO secretos: entorno, URL del Worker, modo de credenciales
const TICK_MS = 30e3;
let ctx = null;
let ex = null;
let creds = null;                          // { demo:{key,secret}, live:{key,secret}, token } SOLO en memoria
let conn = { env: 'paper', workerUrl: '', credMode: 'worker' };
let acct = { cash: null, positions: [], orders: [], history: [], at: 0, histAt: 0, err: '' };
let ticket = null;                         // { asset, tf, res, signal, manual, plan }
let timer = null;
let renderQueued = false;
let refreshing = false;

const esc = (s) => ctx.escapeHtml(String(s ?? ''));

export function initExec(c) {
  ctx = c;
  const { $ } = ctx;
  try { conn = { ...conn, ...JSON.parse(localStorage.getItem(CONN_KEY) || '{}') }; } catch { /* nada */ }
  if (!conn.workerUrl) conn.workerUrl = ctx.getDataSettings().proxyUrl || '';
  ex = new Executor({ onChange: queueRender, notify: (t, b) => ctx.notify(t, b) });

  // Conexión
  document.querySelectorAll('#envSeg button').forEach((b) => (b.onclick = () => { if (ex.client) { ctx.alertBar('Desconecta antes de cambiar de entorno.', 'warn'); return; } conn.env = b.dataset.env; saveConn(); renderConn(); }));
  $('#t212Worker').value = conn.workerUrl;
  $('#t212Worker').onchange = () => { conn.workerUrl = $('#t212Worker').value.trim(); saveConn(); };
  $('#credMode').value = conn.credMode;
  $('#credMode').onchange = () => { conn.credMode = $('#credMode').value; saveConn(); renderConn(); };
  $('#vSave').onclick = () => guard(saveVault);
  $('#vUnlock').onclick = () => guard(unlockVault);
  $('#vLock').onclick = () => { creds = null; if (ex.client && ex.client.kind !== 'paper') disconnect(); renderConn(); };
  $('#vClear').onclick = () => { if (confirm('¿Borrar las credenciales cifradas de este navegador?')) { vaultClear(); creds = null; renderConn(); } };
  $('#tConnect').onclick = () => guard(connect);
  $('#tDisconnect').onclick = disconnect;
  $('#paperReset').onclick = () => {
    if (!confirm('¿Reiniciar la simulación local con 10 000 de efectivo? Se borran sus posiciones y órdenes.')) return;
    new PaperBroker().reset(10000);
    if (ex.client && ex.client.kind === 'paper') ex.client.s = new PaperBroker().s;
    ex.s.managed = ex.s.managed.filter((m) => m.env !== 'paper');
    ex.log('info', 'Simulación local reiniciada con 10 000');
    refresh(true);
  };

  // Modo, lista y límites
  document.querySelectorAll('#modeSeg button').forEach((b) => (b.onclick = () => guard(() => setMode(b.dataset.mode))));
  $('#exWatch').value = ex.s.watch;
  $('#exTf').value = ex.s.tf;
  $('#exWatch').onchange = () => { ex.s.watch = $('#exWatch').value; ex.save(); };
  $('#exTf').onchange = () => { ex.s.tf = $('#exTf').value; ex.save(); };
  $('#exArm').onclick = () => guard(() => {
    const txt = prompt('Vas a permitir que CAE envíe órdenes con DINERO REAL sin pedirte confirmación.\nEscribe exactamente: OPERAR EN REAL');
    if (txt === null) return;
    ex.armLive(txt.trim());
  });
  const G = { gRisk: 'riskPct', gMaxPos: 'maxPosPct', gMaxDay: 'maxOrdersDay', gMaxOpen: 'maxOpen', gFx: 'fxManual' };
  Object.entries(G).forEach(([id, k]) => {
    $(`#${id}`).value = ex.s.guards[k];
    $(`#${id}`).onchange = () => {
      const v = $(`#${id}`).value.trim();
      ex.s.guards[k] = k === 'fxManual' ? v : Math.max(0, Number(v) || 0);
      if (k === 'riskPct' && ex.s.guards[k] > 5) ex.s.guards[k] = 5;
      ex.log('info', `Límite cambiado · ${k} = ${ex.s.guards[k]}`);
    };
  });

  // Kill switch
  $('#killBtn').onclick = () => guard(async () => {
    const r = await ex.killSwitch({ closePositions: false });
    ctx.alertBar(`KILL SWITCH activado · ${r.cancelled} orden(es) cancelada(s). La ejecución automática está detenida.`, 'error');
    syncModeButtons();
    refresh(true);
  });
  $('#killCloseBtn').onclick = () => guard(async () => {
    if (!confirm('Kill switch + VENDER A MERCADO todas las posiciones abiertas por CAE. ¿Continuar?')) return;
    const r = await ex.killSwitch({ closePositions: true });
    ctx.alertBar(`KILL SWITCH activado · ${r.cancelled} orden(es) cancelada(s) · ${r.closed} posición(es) cerrada(s).`, 'error');
    syncModeButtons();
    refresh(true);
  });
  $('#resumeBtn').onclick = () => { ex.resume(); syncModeButtons(); };

  // Cuenta, señales y ticket
  $('#exRefresh').onclick = () => guard(() => refresh(true));
  $('#exCycle').onclick = () => guard(async () => { await cycle(true); });
  $('#tkFromChart').onclick = () => {
    const raw = ctx.state.raw;
    if (!raw) { ctx.alertBar('Ejecuta primero un análisis en el gráfico.', 'warn'); return; }
    if (raw.asset.key === 'CSV') { ctx.alertBar('Un archivo CSV no se puede operar: elige un activo del catálogo o un ticker.', 'warn'); return; }
    openTicket(raw.asset.key !== 'CUSTOM' ? raw.asset.key : raw.asset.source === 'binance' ? `binance:${raw.asset.symbol}` : raw.asset.symbol, raw.tf);
  };
  $('#logFilter').onchange = queueRender;
  $('#logClear').onclick = () => { ex.logs = []; ex.save(); };

  window.addEventListener('beforeunload', (e) => {
    if (ex.client && ex.s.mode !== 'manual' && !ex.s.halted) { e.preventDefault(); e.returnValue = ''; }
  });
  renderConn();
  renderAll();
}

/** Para pruebas y para otras pestañas. */
export function execInstance() { return ex; }

function saveConn() { localStorage.setItem(CONN_KEY, JSON.stringify(conn)); }

async function guard(fn) {
  try { await fn(); } catch (e) {
    console.error(e);
    ctx.alertBar(esc(e.message || e), 'error');
  } finally { queueRender(); }
}

function execParams() {
  return { ...ctx.getParams(), account_mode: ACCOUNT_MODES[1] };
}

// ─────────────────────────────── Caja fuerte de claves ───────────────────────────────
function readCredFields() {
  const { $ } = ctx;
  const v = (id) => $(id).value.trim();
  const base = creds ? JSON.parse(JSON.stringify(creds)) : { demo: {}, live: {}, token: '' };
  if (v('#kDemo')) base.demo.key = v('#kDemo');
  if (v('#sDemo')) base.demo.secret = v('#sDemo');
  if (v('#kLive')) base.live.key = v('#kLive');
  if (v('#sLive')) base.live.secret = v('#sLive');
  if (v('#wToken')) base.token = v('#wToken');
  return base;
}
function clearCredFields() {
  ['#kDemo', '#sDemo', '#kLive', '#sLive', '#wToken', '#vPass'].forEach((id) => { ctx.$(id).value = ''; });
}
async function saveVault() {
  const pass = ctx.$('#vPass').value;
  const obj = readCredFields();
  await vaultSave(obj, pass);
  creds = obj;
  clearCredFields();
  ctx.$('#vStatus').textContent = 'Guardado cifrado (AES-GCM 256 · PBKDF2 600 000) y desbloqueado en memoria.';
  ex.log('info', 'Credenciales guardadas cifradas en este navegador');
  renderConn();
}
async function unlockVault() {
  const pass = ctx.$('#vPass').value;
  ctx.$('#vStatus').textContent = 'Descifrando…';
  creds = await vaultOpen(pass);
  ctx.$('#vPass').value = '';
  renderConn();
}

// ─────────────────────────────── Conexión ───────────────────────────────
async function connect() {
  const { $ } = ctx;
  if (ex.client) disconnect();
  let client;
  if (conn.env === 'paper') client = new PaperBroker();
  else {
    conn.workerUrl = $('#t212Worker').value.trim();
    saveConn();
    const c = readCredFields();
    const auth = conn.credMode === 'browser' ? c[conn.env] : null;
    if (conn.credMode === 'browser' && !(auth && auth.key)) throw new Error(`Faltan la API key y el secreto de la cuenta ${conn.env === 'live' ? 'REAL' : 'Demo'}: escríbelos o desbloquea los guardados.`);
    if (conn.env === 'live' && !confirm('Vas a conectar CAE con tu cuenta REAL de Trading 212 (dinero real).\n\n· La API real solo acepta órdenes a mercado: los stops son VIRTUALES y solo funcionan con esta pestaña abierta.\n· Pon siempre también un stop manual en la app de Trading 212.\n\n¿Continuar?')) return;
    client = new T212Client({ workerUrl: conn.workerUrl, env: conn.env, auth, token: c.token || '' });
  }
  $('#connState').textContent = 'Conectando…';
  try {
    await client.cash();
  } catch (e) {
    $('#connState').textContent = 'Error de conexión';
    ex.log('error', `Conexión ${conn.env}: ${e.message}`);
    throw e;
  }
  ex.setClient(client);
  clearInterval(timer);
  timer = setInterval(() => cycle(false), TICK_MS);
  await refresh(true);
  cycle(false);
}

function disconnect() {
  clearInterval(timer);
  timer = null;
  if (ex.s.mode !== 'manual') { ex.s.mode = 'manual'; }
  ex.setClient(null);
  acct = { cash: null, positions: [], orders: [], history: [], at: 0, histAt: 0, err: '' };
  syncModeButtons();
  renderConn();
}

async function setMode(mode) {
  if (mode !== 'manual' && !ex.client) throw new Error('Conecta primero (puedes empezar con «Simulación local»).');
  if (mode === 'auto' && !confirm(`PILOTO AUTOMÁTICO: CAE enviará órdenes de compra sin pedirte confirmación (${ex.client.env === 'live' ? 'DINERO REAL' : ex.client.kind === 'paper' ? 'simulación local' : 'cuenta Demo'}), dentro de los límites de seguridad.\n\nSolo funciona mientras esta pestaña esté abierta. ¿Activar?`)) return;
  ex.setMode(mode);
  if (mode !== 'manual' && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  syncModeButtons();
  if (mode !== 'manual') cycle(false);
}
function syncModeButtons() {
  document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.mode === ex.s.mode));
}

// ─────────────────────────────── Ciclo y datos de la cuenta ───────────────────────────────
async function cycle(force) {
  if (!ex.client) return;
  await ex.cycle({ dataSettings: ctx.getDataSettings(), params: execParams(), force });
  await refresh(false);
}

async function refresh(withHistory) {
  if (!ex.client || refreshing) { queueRender(); return; }
  refreshing = true;
  const c = ex.client;
  try {
    acct.cash = await c.cash();
    acct.positions = await c.positions();
    acct.orders = await c.orders();
    if (withHistory || Date.now() - acct.histAt > 120e3) {
      try { acct.history = await c.history(15); acct.histAt = Date.now(); } catch (e) { acct.history = []; ex.log('warn', `Historial de órdenes: ${e.message}`); }
    }
    acct.at = Date.now();
    acct.err = '';
  } catch (e) {
    acct.err = e.message;
    ex.log('error', `Lectura de la cuenta: ${e.message}`);
  } finally {
    refreshing = false;
    queueRender();
  }
}

// ─────────────────────────────── Ticket de orden ───────────────────────────────
export async function openTicket(key, tf) {
  ctx.switchTab('exec');
  const asset = resolveAsset(key);
  ticket = { asset, tf, loading: true };
  renderTicket();
  try {
    const res = await scanOne(asset, tf, execParams(), ctx.getDataSettings());
    const i = res.data.c.length - 1;
    let signal = res.row.signal && res.row.signal.dir === 1 ? res.row.signal : null;
    let manual = false;
    if (!signal) {
      // Entrada manual con la distancia de stop del propio modelo en la última vela
      const p = res.p;
      let dist = res.S.dist_l[i];
      if (!(dist > 0)) dist = res.S.atr[i] * p.sl_atr;
      const price = res.row.close;
      signal = { dir: 1, price, sl: price - dist, tp1: price + dist * p.tp1_r, tp2: price + dist * p.tp2_r, tp3: price + dist * p.tp3_r, score: Math.round(res.row.score_long), setup: 'Manual' };
      manual = true;
    }
    ticket = { asset, tf, res, signal, manual, plan: null };
    if (ex.client) {
      try { await ex.ensureMeta(); } catch (e) { ticket.metaErr = e.message; }
    }
  } catch (e) {
    ticket = { asset, tf, error: e.message };
  }
  renderTicket();
}

async function calcTicket() {
  if (!ticket || !ticket.res) return;
  if (!ex.client) throw new Error('Conecta primero (Simulación local, Demo o Real).');
  await ex.ensureMeta();
  const sel = ctx.$('#tkTicker');
  const man = ctx.$('#tkTickerManual').value.trim().toUpperCase();
  const chosen = man || (sel && sel.value);
  if (chosen) ex.s.map[ticket.asset.key] = chosen;
  ticket.plan = await ex.buildPlan(ticket.asset, ticket.tf, ticket.res, { manualSignal: ticket.manual ? ticket.signal : null });
  ex.client.hintPrice(ticket.plan.ticker, ticket.signal.price);
  ex.save();
  renderTicket();
}

async function sendTicket() {
  const plan = ticket && ticket.plan;
  if (!plan) return;
  const live = ex.client && ex.client.env === 'live';
  const msg = `Enviar COMPRA A MERCADO\n\n${plan.ticker} × ${plan.qty}\nValor aprox.: ${plan.sizing.valueAcc.toFixed(2)} ${plan.accountCcy}\nStop: ${plan.sl.toFixed(4)} (${live ? 'VIRTUAL, vigilado por CAE' : 'orden stop en el bróker'})\nRiesgo: ${plan.sizing.riskAcc.toFixed(2)} ${plan.accountCcy} (${plan.sizing.riskPctReal.toFixed(2)} %)\n\n${live ? '⚠ CUENTA REAL · DINERO REAL' : ex.client.kind === 'paper' ? 'Simulación local' : 'Cuenta Demo'}`;
  if (live) {
    const t = prompt(`${msg}\n\nEscribe COMPRAR para confirmar:`);
    if ((t || '').trim().toUpperCase() !== 'COMPRAR') { renderTicket(); return; }
  } else if (!confirm(msg)) { renderTicket(); return; }
  // El plan se consume ANTES de enviar: un segundo clic no puede duplicar la orden (la API no es idempotente)
  ticket.plan = null;
  renderTicket();
  await ex.execute(plan, { manual: true, confirmed: true });   // confirmación explícita de esta orden concreta
  ctx.alertBar(`Orden enviada: ${esc(plan.ticker)} × ${plan.qty}. Revisa el registro.`, 'warn');
  await refresh(true);
}

// ─────────────────────────────── Render ───────────────────────────────
function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderAll(); });
}

function renderAll() {
  renderBanner();
  renderConnState();
  renderCards();
  renderPending();
  renderManaged();
  renderPositions();
  renderOrders();
  renderHistory();
  renderLog();
  ctx.$('#armRow').classList.toggle('hidden', !(ex.client && ex.client.env === 'live'));
  ctx.$('#armState').textContent = ex.liveArmed ? 'LIVE armado (hasta recargar la página)' : '';
}

function renderConn() {
  const { $ } = ctx;
  document.querySelectorAll('#envSeg button').forEach((b) => b.classList.toggle('active', b.dataset.env === conn.env));
  const real = conn.env !== 'paper';
  $('#connReal').classList.toggle('hidden', !real);
  $('#connPaper').classList.toggle('hidden', real);
  $('#credBrowser').classList.toggle('hidden', conn.credMode !== 'browser');
  const has = vaultExists();
  const parts = [];
  parts.push(has ? 'Hay credenciales cifradas en este navegador.' : 'No hay credenciales guardadas en este navegador.');
  if (creds) {
    const k = (o) => (o && o.key ? '✓' : '—');
    parts.push(`Desbloqueadas en memoria · Demo ${k(creds.demo)} · Real ${k(creds.live)} · token ${creds.token ? '✓' : '—'}`);
  }
  if (conn.credMode === 'worker') parts.push('Modo recomendado: las claves de Trading 212 viven como secretos en tu Worker; aquí solo guardas (opcional) el token de acceso.');
  $('#vStatus').textContent = parts.join(' ');
  syncModeButtons();
  queueRender();
}

function renderConnState() {
  const { $ } = ctx;
  const c = ex.client;
  const dot = $('#execDot');
  dot.className = 'exec-dot' + (ex.s.halted ? ' halt' : c ? (c.env === 'live' ? ' live' : ' on') : '');
  $('#connState').textContent = c ? `Conectado · ${c.kind === 'paper' ? 'simulación local' : c.env === 'live' ? 'CUENTA REAL' : 'Demo'}${acct.at ? ` · actualizado ${new Date(acct.at).toLocaleTimeString('es-ES')}` : ''}` : 'Desconectado';
}

function renderBanner() {
  const { $ } = ctx;
  const b = $('#exBanner');
  const c = ex.client;
  const mode = { manual: 'Manual', semi: 'Semi-automático (confirmación con un clic)', auto: 'PILOTO AUTOMÁTICO' }[ex.s.mode];
  b.className = 'ex-banner' + (ex.s.halted ? ' halted' : c && c.env === 'live' ? ' live' : '');
  if (ex.s.halted) {
    b.innerHTML = '<b>⏻ KILL SWITCH ACTIVO</b> · No se envía ninguna orden automática. Pulsa «Reanudar» para volver a modo manual.';
    return;
  }
  if (!c) {
    b.innerHTML = 'Sin conexión. Empieza por <b>Simulación local</b> (sin claves ni riesgo), después <b>Demo</b> y solo al final <b>Real</b>. Guía paso a paso en el README.';
    return;
  }
  const where = c.kind === 'paper' ? 'Simulación local' : c.env === 'live' ? '⚠ CUENTA REAL · DINERO REAL' : 'Demo (dinero ficticio)';
  b.innerHTML = `<b>${where}</b> · Modo: <b>${mode}</b> · Vigilando ${esc(ex.s.watch || '—')} en ${ex.s.tf} · comprobación cada ${TICK_MS / 1000} s` +
    (ex.s.mode !== 'manual' || ex.s.managed.some((m) => m.status !== 'cerrada') ? ' · <b>Mantén esta pestaña abierta y el ordenador encendido</b>: la automatización y los stops virtuales se ejecutan aquí.' : '') +
    (c.env === 'live' ? ' · La API real solo acepta órdenes a mercado: pon también un stop manual en la app.' : '') +
    (acct.err ? ` · <span class="neg">Error: ${esc(acct.err)}</span>` : '');
}

function money(x, ccy = '') {
  return x == null || !isFinite(x) ? '—' : Number(x).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (ccy ? ` ${ccy}` : '');
}

function renderCards() {
  const { $ } = ctx;
  const c = acct.cash;
  const ccy = ex.accountCcy || '';
  const card = (l, v, s = '', k = '') => `<div class="card"><div class="lbl">${l}</div><div class="val ${k}">${v}</div>${s ? `<div class="sub">${s}</div>` : ''}</div>`;
  if (!ex.client || !c) { $('#acctCards').innerHTML = card('Cuenta', '—', 'sin conexión'); return; }
  const open = ex.s.managed.filter((m) => m.status !== 'cerrada' && m.env === ex.client.env).length;
  const today = new Date().toISOString().slice(0, 10);
  $('#acctCards').innerHTML = [
    card('Valor total', money(c.total, ccy)),
    card('Efectivo libre', money(c.free, ccy)),
    card('Invertido', money(c.invested, ccy)),
    card('P&L latente', money(c.ppl, ccy), '', c.ppl > 0 ? 'pos' : c.ppl < 0 ? 'neg' : ''),
    card('Posiciones CAE', `${open} / ${ex.s.guards.maxOpen}`, 'abiertas / máximo'),
    card('Entradas hoy', `${ex.s.day === today ? ex.s.ordersToday : 0} / ${ex.s.guards.maxOrdersDay}`, 'UTC'),
  ].join('');
}

function renderPending() {
  const { $ } = ctx;
  const list = ex.s.pending;
  if (!list.length) { $('#pendingList').innerHTML = `<div class="muted small">Ninguna.${ex.s.mode === 'semi' ? ' CAE comprueba la lista vigilada en cada vela nueva.' : ex.s.mode === 'manual' ? ' (En modo manual no se buscan señales.)' : ''}</div>`; return; }
  $('#pendingList').innerHTML = list.map((p) => {
    const mins = Math.max(0, Math.round((p.expiresAt - Date.now()) / 60e3));
    return `<div class="pend"><div><b>${esc(p.name)}</b> → ${esc(p.ticker)} × <b>${p.qty}</b> · ${esc(p.setup)} ${p.score} pts · entrada ≈ ${p.price.toFixed(4)} · stop ${p.sl.toFixed(4)} · riesgo ${p.sizing.riskAcc.toFixed(2)} ${esc(p.accountCcy)} <span class="muted">· caduca en ${mins} min</span></div>
      <div class="btn-row"><button class="btn-primary small" data-ok="${esc(p.id)}">✓ Confirmar compra</button><button class="btn-ghost small" data-no="${esc(p.id)}">Descartar</button></div></div>`;
  }).join('');
  $('#pendingList').onclick = (ev) => {
    const ok = ev.target.closest('[data-ok]');
    const no = ev.target.closest('[data-no]');
    if (ok) guard(async () => {
      const plan = ex.s.pending.find((x) => x.id === ok.dataset.ok);
      if (plan && ex.client.env === 'live') {
        const t = prompt(`CUENTA REAL: compra a mercado de ${plan.ticker} × ${plan.qty}. Escribe COMPRAR para confirmar:`);
        if ((t || '').trim().toUpperCase() !== 'COMPRAR') return;
      }
      await ex.confirmPending(ok.dataset.ok, { confirmed: true });
      await refresh(true);
    });
    if (no) { ex.discardPending(no.dataset.no); }
  };
}

function renderTicket() {
  const { $, fmt } = ctx;
  const box = $('#ticket');
  if (!ticket) return;
  if (ticket.loading) { box.innerHTML = `<div class="muted small">Analizando ${esc(ticket.asset.name)} en ${ticket.tf}…</div>`; return; }
  if (ticket.error) { box.innerHTML = `<div class="alert error">${esc(ticket.error)}</div>`; return; }
  const { asset, tf, res, signal, manual, plan } = ticket;
  const r = res.row;
  const sugg = ex.instruments ? suggestTickers(asset, ex.instruments) : [];
  const mapped = ex.s.map[asset.key];
  const opts = sugg.map((x) => `<option value="${esc(x.ticker)}" ${x.ticker === mapped ? 'selected' : ''}>${esc(x.ticker)} · ${esc(x.name || x.shortName || '')} (${esc(x.currencyCode || '?')})</option>`).join('');
  const row = (k, v) => `<div><span class="muted">${k}</span><span>${v}</span></div>`;
  const dec = signal.price >= 100 ? 2 : signal.price >= 1 ? 4 : 6;
  const px = (x) => (x == null || !isFinite(x) ? '—' : Number(x).toFixed(dec));
  box.innerHTML = `
    <div class="btn-row"><b>${esc(asset.name)}</b><span class="muted">${esc(asset.symbol || '')} · ${tf} · vela ${fmt.date(r.time)} UTC · ${esc(r.source || '')}</span><span class="st ${r.rank === 4 ? 'sig-l' : 'neutral'}">${r.status}</span></div>
    ${manual ? `<div class="ticket-warn">No hay señal de compra del modelo en la última vela cerrada. Esto sería una entrada <b>MANUAL</b> con la distancia de stop del modelo: CAE colocará el stop pero <b>no</b> la gestionará como el backtest (sin TP parciales automáticos).</div>` : '<div class="ticket-warn" style="background:rgba(38,166,154,.08);color:#80cbc4">Señal de COMPRA del modelo en la última vela cerrada: CAE gestionará la posición con las mismas reglas que el backtest.</div>'}
    ${ticket.metaErr ? `<div class="alert error">${esc(ticket.metaErr)}</div>` : ''}
    <div class="ticket-grid">
      ${row('Entrada (cierre)', px(signal.price))}${row('Stop', `<span class="neg">${px(signal.sl)}</span>`)}
      ${row('TP1 · TP2 · TP3', `${px(signal.tp1)} · ${px(signal.tp2)} · ${px(signal.tp3)}`)}
      ${row('Setup · puntuación', `${esc(signal.setup)} · ${signal.score}`)}
      ${row('Umbral efectivo ▲', Math.round(r.thr_long))}${row('Régimen', esc(r.regime_text))}
    </div>
    <label class="fs-row"><span>Instrumento en Trading 212</span>${ex.client ? (sugg.length ? `<select id="tkTicker">${opts}</select>` : '<span class="muted small">sin coincidencias automáticas: escríbelo abajo</span>') : '<span class="muted small">conecta para buscarlo</span>'}</label>
    <label class="fs-row"><span>…o ticker exacto de T212 (p. ej. AAPL_US_EQ)</span><input id="tkTickerManual" type="text" spellcheck="false" value="${mapped && !sugg.some((x) => x.ticker === mapped) ? esc(mapped) : ''}"></label>
    <div class="btn-row"><button id="tkCalc" class="btn-ghost">Calcular tamaño</button>
      <button id="tkSend" class="btn-primary" ${plan && plan.qty > 0 ? '' : 'disabled'}>Enviar COMPRA a mercado</button></div>
    ${plan && !(plan.qty > 0) ? `<div class="ticket-warn">No se puede enviar: ${esc(plan.sizing.reason || 'cantidad 0')}. Con el riesgo por operación actual (${ex.s.guards.riskPct} %) y este stop, la cantidad queda por debajo del mínimo del instrumento: sube el riesgo en «Límites» solo si de verdad lo aceptas.</div>` : ''}
    ${plan && plan.qty > 0 ? `<div class="ticket-grid">
      ${row('Ticker', esc(plan.ticker))}${row('Cantidad', `<b>${plan.qty}</b>`)}
      ${row('Valor aprox.', money(plan.sizing.valueAcc, plan.accountCcy))}${row('Riesgo hasta el stop', `${money(plan.sizing.riskAcc, plan.accountCcy)} (${plan.sizing.riskPctReal.toFixed(2)} %)`)}
      ${row('Límite que manda', esc(plan.sizing.limit))}${row('Cambio', `${plan.fx.toFixed(4)} ${esc(plan.accountCcy)}/${esc(plan.instrCcy)}`)}
    </div>` : ''}`;
  $('#tkCalc').onclick = () => guard(calcTicket);
  $('#tkSend').onclick = (ev) => { ev.currentTarget.disabled = true; guard(sendTicket); };
}

function renderManaged() {
  const { $, fmt } = ctx;
  const env = ex.client ? ex.client.env : null;
  const list = ex.s.managed.filter((m) => !env || m.env === env).slice(-30).reverse();
  const head = '<thead><tr><th>Instrumento</th><th>Estado</th><th>Cantidad</th><th>Entrada</th><th>Stop</th><th>Sincronía</th><th>TF</th><th>Abierta</th><th></th></tr></thead>';
  if (!list.length) { $('#managedTable').innerHTML = head + '<tbody><tr><td colspan="9" class="muted" style="text-align:center">Ninguna.</td></tr></tbody>'; return; }
  $('#managedTable').innerHTML = head + '<tbody>' + list.map((m) => `<tr>
    <td class="txt"><b>${esc(m.ticker)}</b> <span class="muted small">${esc(m.name)} · ${esc(m.env)}</span></td>
    <td class="txt">${m.status}${m.closedReason ? ` <span class="muted small">(${esc(m.closedReason)})</span>` : ''}</td>
    <td>${m.qty} / ${m.qty0}</td><td>${m.fill ?? m.price}</td>
    <td class="neg">${m.sl}${m.virtualStop ? ' <span class="warnc small" title="Vigilado por CAE cada 30 s">virtual</span>' : m.stopOrderId ? ` <span class="muted small">#${m.stopOrderId}</span>` : ''}</td>
    <td class="txt">${m.manual ? 'manual (solo stop)' : m.sync || '—'}</td><td>${m.tf}</td><td>${fmt.date(m.openedAt / 1000)}</td>
    <td>${m.status !== 'cerrada' && ex.client && m.env === ex.client.env ? `<button class="mini-btn danger" data-close="${esc(m.id)}">Cerrar</button>` : ''}</td></tr>`).join('') + '</tbody>';
  $('#managedTable').onclick = (ev) => {
    const b = ev.target.closest('[data-close]');
    if (!b) return;
    guard(async () => {
      const m = ex.s.managed.find((x) => x.id === b.dataset.close);
      if (!m || !confirm(`Vender a mercado ${m.ticker} × ${m.qty} y cancelar su stop?`)) return;
      const pos = (await ex.client.positions()).find((p) => p.ticker === m.ticker);
      await ex.closeManaged(m, 'cierre manual', pos ? pos.quantity : 0);
      await refresh(true);
    });
  };
}

function renderPositions() {
  const { $ } = ctx;
  const head = '<thead><tr><th>Ticker</th><th>Cantidad</th><th>Precio medio</th><th>Actual</th><th>P&L</th><th>CAE</th></tr></thead>';
  const list = acct.positions || [];
  if (!list.length) { $('#posTable').innerHTML = head + `<tbody><tr><td colspan="6" class="muted" style="text-align:center">${ex.client ? 'Sin posiciones.' : '—'}</td></tr></tbody>`; return; }
  const mine = new Set(ex.s.managed.filter((m) => m.status !== 'cerrada').map((m) => m.ticker));
  $('#posTable').innerHTML = head + '<tbody>' + list.map((p) => `<tr><td class="txt">${esc(p.ticker)}</td><td>${p.quantity}</td><td>${p.averagePrice}</td><td>${p.currentPrice}</td>
    <td class="${p.ppl > 0 ? 'pos' : p.ppl < 0 ? 'neg' : ''}">${money(p.ppl)}</td><td>${mine.has(p.ticker) ? '✓' : '<span class="muted">—</span>'}</td></tr>`).join('') + '</tbody>';
}

function renderOrders() {
  const { $ } = ctx;
  const head = '<thead><tr><th>#</th><th>Ticker</th><th>Tipo</th><th>Cantidad</th><th>Stop / límite</th><th>Estado</th><th></th></tr></thead>';
  const list = acct.orders || [];
  if (!list.length) { $('#ordersTable').innerHTML = head + `<tbody><tr><td colspan="7" class="muted" style="text-align:center">${ex.client ? 'Ninguna.' : '—'}</td></tr></tbody>`; return; }
  $('#ordersTable').innerHTML = head + '<tbody>' + list.map((o) => `<tr><td>${esc(o.id)}</td><td class="txt">${esc(o.ticker)}</td><td class="txt">${esc(o.type)}</td><td>${o.quantity}</td>
    <td>${o.stopPrice ?? o.limitPrice ?? '—'}</td><td class="txt">${esc(o.status)}</td><td><button class="mini-btn danger" data-cancel="${esc(o.id)}">Cancelar</button></td></tr>`).join('') + '</tbody>';
  $('#ordersTable').onclick = (ev) => {
    const b = ev.target.closest('[data-cancel]');
    if (!b) return;
    guard(async () => {
      await ex.client.cancelOrder(b.dataset.cancel);
      ex.log('order', `Orden #${b.dataset.cancel} cancelada a mano`);
      const m = ex.s.managed.find((x) => String(x.stopOrderId) === String(b.dataset.cancel));
      if (m) { m.stopOrderId = null; m.virtualStop = true; ex.log('warn', `${m.ticker}: has cancelado su stop; CAE pasa a vigilarlo como stop VIRTUAL.`); }
      await refresh(false);
    });
  };
}

function renderHistory() {
  const { $ } = ctx;
  const head = '<thead><tr><th>#</th><th>Ticker</th><th>Tipo</th><th>Cantidad</th><th>Precio</th><th>Estado</th><th>Fecha</th></tr></thead>';
  const list = acct.history || [];
  if (!list.length) { $('#histTable').innerHTML = head + `<tbody><tr><td colspan="7" class="muted" style="text-align:center">${ex.client ? 'Sin órdenes recientes.' : '—'}</td></tr></tbody>`; return; }
  $('#histTable').innerHTML = head + '<tbody>' + list.map((o) => `<tr><td>${esc(o.id)}</td><td class="txt">${esc(o.ticker)}</td><td class="txt">${esc(o.type)}</td>
    <td class="${o.quantity > 0 ? 'pos' : 'neg'}">${o.quantity}</td><td>${o.fillPrice ?? o.stopPrice ?? '—'}</td><td class="txt">${esc(o.status)}</td><td>${o.creationTime ? esc(String(o.creationTime).replace('T', ' ').slice(0, 19)) : '—'}</td></tr>`).join('') + '</tbody>';
}

function renderLog() {
  const { $ } = ctx;
  const f = $('#logFilter').value;
  const list = ex.logs.filter((l) => !f || l.level === f).slice(-150).reverse();
  $('#logList').innerHTML = list.length ? list.map((l) => `<div class="${l.level}"><span class="t">${new Date(l.t).toLocaleString('es-ES')} · ${esc(l.env)}</span>${esc(l.msg)}</div>`).join('') : '<div class="muted">Vacío.</div>';
}
