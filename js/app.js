/* ════════════════════════════════════════════════════════════════════════
   CAE Terminal · interfaz (versión 100 % estática para GitHub Pages)
   Todo se calcula en el navegador: datos → motor CAE → backtest → validación.
   Gráficos: TradingView Lightweight Charts™ v4 (Apache 2.0)
   ════════════════════════════════════════════════════════════════════════ */
import { ASSETS, ASSETS_BY_KEY, COST_PROFILES, TIMEFRAMES, YEARS_DEFAULT, customAsset, DEFAULT_PROXY_URL } from './config.js';
import { DEFAULT_PARAMS, ACCOUNT_MODES, EXIT_MODES } from './engine.js';
import { DECISION_MODES, ENS_DEFAULTS } from './strategies.js';
import { initSearch, customFromTicker, refreshDisplay as refreshSearchDisplay } from './ui-search.js';
import { initDecision, renderDecision } from './ui-decision.js';
import { renderCommittee } from './ui-committee.js';
import { runAnalysis } from './analysis.js';
import { getOhlcv, cacheGet, cachePut, cacheClear, cacheInfo } from './data.js';
import { parseCSV, adaptToTimeframe, fmtStep, medianStep } from './candles.js';
import { initValidation, renderValidation } from './ui-validation.js';
import { initScanner } from './ui-scanner.js';
import { initExec, openTicket } from './ui-exec.js';

const $ = (sel) => document.querySelector(sel);
const LC = window.LightweightCharts;
const APP_VERSION = '3.1.0';

const COLORS = {
  up: '#26a69a', down: '#ef5350', blue: '#3d7bfd', accent: '#f0b429', gray: '#787b86',
  regime: { '1': '#26a69a', '-1': '#ef5350', '0': '#42a5f5', '2': '#9e9e9e', '3': '#ff9800' },
};
const PILLAR_NAMES = { reg: 'Régimen', htf: 'HTF', str: 'Estructura', mom: 'Momentum', vol: 'Volumen', vlt: 'Volatilidad' };
const PILLAR_MAX = { reg: 20, htf: 15, str: 20, mom: 15, vol: 15, vlt: 15 };
const REASON_SHORT = { 'Stop Loss': 'SL', 'Breakeven': 'BE', 'Stop dinámico': 'Trail', 'TP3': 'TP3', 'Stop temporal': 'Tiempo', 'Invalidación': 'Inval', 'Trailing ATR': 'TrailATR' };
const STORAGE_KEY = 'cae-terminal-settings-v1';

// Parámetros editables (claves = backend/engine.py · Params). scope 'run' = opciones del análisis.
const PARAM_SCHEMA = [
  { group: 'General', fields: [
    { k: 'direction', label: 'Dirección', type: 'select', options: ['Ambas', 'Solo largos', 'Solo cortos'] },
    { k: 'mode', label: 'Familia de setups', type: 'select', options: ['Adaptativo', 'Solo tendencia', 'Solo reversión'] },
    { k: 'min_score', label: 'Puntuación mínima', type: 'number', step: 5, min: 50, max: 100 },
  ] },
  { group: 'Comité de decisión (4 estrategias)', fields: [
    { k: 'decision', label: 'Quién decide', type: 'select', options: DECISION_MODES, hint: 'Comité = CAE + Trend (Donchian/KAMA) + MeanRev (Z-score) + Squeeze votan y un meta-decisor pondera según el régimen. Solo CAE = el motor original.' },
    { k: 'ens_min_votes', label: 'Estrategias a favor (mín.)', type: 'number', step: 1, min: 1, max: 4 },
    { k: 'ens_min_weight', label: 'Peso a favor mínimo', type: 'number', step: 0.25, min: 0, hint: 'Suma de pesos de las estrategias a favor. En TENDENCIA pesan CAE 1 · Trend 1 · Squeeze 0,75 · MeanRev 0,25; en RANGO MeanRev 1 · CAE 0,75 · Squeeze 0,75 · Trend 0,25.' },
    { k: 'ens_min_conf', label: 'Confianza ponderada mín. (%)', type: 'number', step: 5, min: 0, max: 100 },
    { k: 'ens_strong_opp', label: 'Veto: voto contrario ≥ (%)', type: 'number', step: 5, min: 0, max: 100, hint: 'Si una estrategia vota en contra con esta confianza o más, no se entra.' },
    { k: 'ens_window', label: 'Vida de un voto (velas)', type: 'number', step: 1, min: 1, hint: 'Velas que un gatillo sigue contando como voto. La entrada exige además un gatillo NUEVO en la vela actual.' },
    { k: 'don_len', label: 'Trend: canal Donchian (velas)', type: 'number', step: 1, min: 5 },
    { k: 'don_exit', label: 'Trend: canal del stop (velas)', type: 'number', step: 1, min: 3 },
    { k: 'mr_z', label: 'MeanRev: Z-score mínimo', type: 'number', step: 0.1, min: 0.5 },
    { k: 'mr_div_look', label: 'MeanRev: ventana divergencia', type: 'number', step: 1, min: 9 },
    { k: 'sqz_bars', label: 'Squeeze: velas en compresión', type: 'number', step: 1, min: 1 },
    { k: 'sqz_rvol', label: 'Squeeze: volumen relativo mín.', type: 'number', step: 0.1, min: 0 },
  ] },
  { group: 'Modo de cuenta y salidas', fields: [
    { k: 'account_mode', label: 'Modo de cuenta', type: 'select', options: ACCOUNT_MODES, hint: 'Invest = Trading 212 Invest/ISA (lo único que se opera por API): solo largos, sin apalancamiento, 0 % de comisión + 0,15 % de cambio de divisa.' },
    { k: 'exit_mode', label: 'Gestión de la salida', type: 'select', options: EXIT_MODES, hint: 'Clásico = el indicador original. Híbrido: TP1 parcial y el resto con trailing ATR. Trailing: sin TP.' },
    { k: 'trail_act_r', label: 'Trailing: se activa a (R)', type: 'number', step: 0.25, min: 0 },
    { k: 'trail_atr', label: 'Trailing: distancia (× ATR)', type: 'number', step: 0.25, min: 0.25, hint: 'Chandelier: máximo desde la entrada − N × ATR, calculado con velas cerradas. Solo se mueve a favor.' },
  ] },
  { group: 'Microestructura y umbral adaptativo', fields: [
    { k: 'sess_skip_open', label: 'Saltar velas tras la apertura', type: 'number', step: 1, min: 0, hint: 'Velas a ignorar después de cada hueco de sesión (aperturas de bolsa y lunes). 0 = no.' },
    { k: 'sess_block', label: 'Horas UTC sin operar', type: 'text', placeholder: 'p. ej. 21-23, 0-1', hint: 'Horas muertas (solo 1H/4H). Rangos inclusivos separados por comas.' },
    { k: 'wick_max', label: 'Mecha en contra máx. (× ATR)', type: 'number', step: 0.1, min: 0, hint: '0 = desactivado. Orientativo: 0,6. Si la vela de la señal tiene una mecha de rechazo mayor, se penaliza.' },
    { k: 'spread_max', label: 'Spread implícito máx. (× ATR)', type: 'number', step: 0.05, min: 0, hint: '0 = desactivado. Estimador de Corwin-Schultz (sesgado al alza por la volatilidad): orientativo 0,35.' },
    { k: 'pen_pts', label: 'Penalización (pts de umbral)', type: 'number', step: 1, min: 0, hint: 'Puntos que se suman al umbral por cada filtro (mecha o spread) que salta.' },
    { k: 'thr_adapt', label: 'Umbral adaptativo', type: 'checkbox', hint: 'Sube el umbral con volatilidad alta y lo ajusta según la fuerza de la tendencia superior (HTF).' },
    { k: 'thr_vol_rank', label: 'Percentil ATR para subirlo', type: 'number', step: 5, min: 0, max: 100 },
    { k: 'thr_vol_add', label: 'Puntos extra con vol. alta', type: 'number', step: 1, min: 0 },
    { k: 'thr_htf_adj', label: 'Ajuste por HTF (± pts)', type: 'number', step: 1, min: 0, hint: 'A favor de la HTF el umbral baja; en contra sube.' },
  ] },
  { group: 'Régimen y temporalidad superior', fields: [
    { k: 'adx_trend', label: 'ADX mínimo tendencia', type: 'number', step: 1 },
    { k: 'adx_range', label: 'ADX máximo rango', type: 'number', step: 1 },
    { k: 'slope_min', label: 'Pendiente KAMA mín. (ATR)', type: 'number', step: 0.1 },
    { k: 'vol_block', label: 'Bloquear volatilidad extrema', type: 'checkbox' },
    { k: 'vol_pmax', label: 'Percentil ATR% máximo', type: 'number', step: 1 },
    { k: 'htf_mode', label: 'Filtro HTF', type: 'select', options: ['Bloquear solo contraria', 'Obligatoria (alineada)', 'Solo puntuación', 'Desactivado'] },
  ] },
  { group: 'Gatillos', fields: [
    { k: 'use_bos', label: 'Ruptura de estructura (BOS)', type: 'checkbox' },
    { k: 'use_sweep', label: 'Barrido de liquidez', type: 'checkbox' },
    { k: 'piv_len', label: 'Longitud de pivotes', type: 'number', step: 1, min: 2 },
    { k: 'range_len', label: 'Rango de reversión (velas)', type: 'number', step: 1, min: 5 },
  ] },
  { group: 'Gestión de la operación', fields: [
    { k: 'sl_mode', label: 'Método de stop', type: 'select', options: ['Híbrido', 'ATR', 'Estructura'] },
    { k: 'sl_atr', label: 'Stop ATR (múltiplo)', type: 'number', step: 0.25 },
    { k: 'sl_min', label: 'Stop mínimo (ATR)', type: 'number', step: 0.25 },
    { k: 'sl_max', label: 'Stop máximo (ATR)', type: 'number', step: 0.25 },
    { k: 'tp1_r', label: 'TP1 (R)', type: 'number', step: 0.5 },
    { k: 'tp2_r', label: 'TP2 (R)', type: 'number', step: 0.5 },
    { k: 'tp3_r', label: 'TP3 (R)', type: 'number', step: 0.5 },
    { k: 'tp1_pct', label: '% cerrado en TP1', type: 'number', step: 1, min: 0, max: 60 },
    { k: 'tp2_pct', label: '% cerrado en TP2', type: 'number', step: 1, min: 0, max: 40 },
    { k: 'be', label: 'Breakeven tras TP1', type: 'checkbox' },
    { k: 'trail', label: 'Stop a TP1 tras TP2', type: 'checkbox' },
    { k: 'time_stop', label: 'Stop temporal (velas, 0 = off)', type: 'number', step: 1, min: 0 },
    { k: 'inval', label: 'Salir por invalidación', type: 'checkbox' },
  ] },
  { group: 'Capital y costes', fields: [
    { k: 'equity', label: 'Capital inicial', type: 'number', step: 1000, min: 100 },
    { k: 'risk_pct', label: 'Riesgo por operación (%)', type: 'number', step: 0.1, min: 0.05, max: 5 },
    { k: 'max_lev', label: 'Apalancamiento máx. (x)', type: 'number', step: 0.5, min: 0.1 },
    { k: 'commission_pct', label: 'Comisión % por lado', type: 'number', step: 0.005, placeholder: 'auto', hint: 'Vacío = perfil automático según el tipo de activo.' },
    { k: 'slippage_pct', label: 'Deslizamiento % por lado', type: 'number', step: 0.005, placeholder: 'auto' },
  ] },
  { group: 'Fuentes de datos', fields: [
    { k: 'proxyUrl', label: 'Proxy CORS personal', type: 'text', scope: 'data', placeholder: 'https://cae-proxy.TU-USUARIO.workers.dev', hint: 'Imprescindible para acciones, índices, forex y el buscador (gratis en Cloudflare, ver README). Vacío = el Worker por defecto de la web, si lo hay.' },
    { k: 'twelveKey', label: 'Clave de Twelve Data', type: 'password', scope: 'data', placeholder: 'opcional', hint: 'Gratis en twelvedata.com (800 peticiones/día). Se guarda solo en este navegador.' },
    { k: 'usePublicProxies', label: 'Usar proxies públicos de respaldo', type: 'checkbox', scope: 'data', hint: 'allorigins · codetabs. Gratuitos y poco fiables: fallan a menudo. Tu Worker es lo único fiable.' },
  ] },
  { group: 'Validación', fields: [
    { k: 'years', label: 'Años de historia', type: 'number', step: 1, min: 0.5, scope: 'run', placeholder: 'auto', hint: 'Por defecto: 1H = 3 años, 4H = 8, 1D = 15. Yahoo limita el intradía a ~2 años.' },
    { k: 'oos_pct', label: '% final out-of-sample', type: 'number', step: 5, min: 0, max: 80, scope: 'run' },
    { k: 'mc_sims', label: 'Simulaciones Monte Carlo', type: 'number', step: 1000, min: 500, max: 20000, scope: 'run' },
  ] },
];
const RUN_DEFAULTS = { years: '', oos_pct: 30, mc_sims: 5000, proxyUrl: '', twelveKey: '', usePublicProxies: true };

const state = {
  config: { assets: ASSETS, default_params: DEFAULT_PARAMS, cost_profiles: COST_PROFILES }, tf: '4H', data: null, csv: null, settings: {}, timeIndex: new Map(),
  charts: {}, series: {}, priceLines: [], btCharts: null, btRendered: false,
};

// ═════════════════════════ Utilidades ═════════════════════════
const fmt = {
  num(x, d = 2) { return x == null || !isFinite(x) ? '—' : Number(x).toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d }); },
  pct(x, d = 2, sign = true) { return x == null || !isFinite(x) ? '—' : (sign && x > 0 ? '+' : '') + fmt.num(x, d) + '%'; },
  r(x, d = 2) { return x == null || !isFinite(x) ? '—' : (x > 0 ? '+' : '') + fmt.num(x, d) + 'R'; },
  money(x) { return x == null || !isFinite(x) ? '—' : (x < 0 ? '-' : '') + Math.abs(x).toLocaleString('es-ES', { maximumFractionDigits: 0 }); },
  price(x) { const d = state.data ? state.data.meta.price_decimals : 2; return x == null ? '—' : Number(x).toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d }); },
  date(ts, withTime = true) {
    if (ts == null) return '—';
    const s = new Date(ts * 1000).toISOString();
    return withTime ? s.slice(0, 10) + ' ' + s.slice(11, 16) : s.slice(0, 10);
  },
  units(u) { return u >= 100 ? fmt.num(u, 0) : u >= 1 ? fmt.num(u, 2) : fmt.num(u, 5); },
};
const cls = (x) => (x > 0 ? 'pos' : x < 0 ? 'neg' : '');
function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function el(tag, attrs = {}, html = '') {
  const e = document.createElement(tag);
  Object.entries(attrs).forEach(([k, v]) => (k === 'class' ? (e.className = v) : e.setAttribute(k, v)));
  if (html) e.innerHTML = html;
  return e;
}
function setStatus(txt) { $('#status').textContent = txt; }
function alertBar(msg, kind = 'warn') {
  const a = el('div', { class: `alert ${kind}` }, `<span>${kind === 'error' ? '⛔' : '⚠'}</span><span>${msg}</span><span class="close">✕</span>`);
  a.querySelector('.close').onclick = () => a.remove();
  $('#alerts').appendChild(a);
}
function clearAlerts() { $('#alerts').innerHTML = ''; }

// ═════════════════════════ Ajustes ═════════════════════════
function defaultSettings() { return { ...state.config.default_params, ...ENS_DEFAULTS, ...RUN_DEFAULTS }; }
function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch (e) { saved = {}; }
  state.settings = { ...defaultSettings(), ...saved };
}
function saveSettings() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.settings)); }

function buildSettingsForm() {
  const form = $('#settingsForm');
  form.innerHTML = '';
  PARAM_SCHEMA.forEach((g) => {
    const box = el('div', { class: 'fs-group' }, `<h5>${g.group}</h5>`);
    g.fields.forEach((f) => {
      const row = el('label', { class: 'fs-row' }, `<span>${f.label}</span>`);
      let input;
      if (f.type === 'select') {
        input = el('select', { name: f.k });
        f.options.forEach((o) => input.appendChild(el('option', { value: o }, o)));
      } else if (f.type === 'checkbox') {
        input = el('input', { type: 'checkbox', name: f.k });
      } else if (f.type === 'text' || f.type === 'password') {
        input = el('input', { type: f.type, name: f.k, spellcheck: 'false', autocomplete: 'off' });
        if (f.placeholder) input.placeholder = f.placeholder;
      } else {
        input = el('input', { type: 'number', name: f.k, step: f.step ?? 'any' });
        if (f.min != null) input.min = f.min;
        if (f.max != null) input.max = f.max;
        if (f.placeholder) input.placeholder = f.placeholder;
      }
      row.appendChild(input);
      if (f.hint) row.appendChild(el('span', { class: 'hint' }, f.hint));
      box.appendChild(row);
    });
    form.appendChild(box);
  });
  fillSettingsForm();
}
function fillSettingsForm() {
  const form = $('#settingsForm');
  PARAM_SCHEMA.forEach((g) => g.fields.forEach((f) => {
    const inp = form.elements[f.k];
    const v = state.settings[f.k];
    if (f.type === 'checkbox') inp.checked = !!v;
    else inp.value = v == null ? '' : v;
  }));
  updateCostPlaceholders();
}
function readSettingsForm() {
  const form = $('#settingsForm');
  PARAM_SCHEMA.forEach((g) => g.fields.forEach((f) => {
    const inp = form.elements[f.k];
    if (f.type === 'checkbox') state.settings[f.k] = inp.checked;
    else if (f.type === 'select' || f.type === 'text' || f.type === 'password') state.settings[f.k] = inp.value.trim();
    else state.settings[f.k] = inp.value === '' ? null : Number(inp.value);
  }));
  saveSettings();
}
function updateCostPlaceholders() {
  const a = currentAssetMeta();
  if (!a) return;
  const prof = state.config.cost_profiles[a.cls] || COST_PROFILES.stock;
  const form = $('#settingsForm');
  form.elements.commission_pct.placeholder = `auto (${prof.commission_pct})`;
  form.elements.slippage_pct.placeholder = `auto (${prof.slippage_pct})`;
}
function openDrawer(open) {
  $('#drawer').classList.toggle('open', open);
  $('#drawerBackdrop').classList.toggle('hidden', !open);
}

// ═════════════════════════ Selector de activos ═════════════════════════
function buildAssetSelect() {
  const sel = $('#asset');
  const groups = {};
  state.config.assets.forEach((a) => { (groups[a.group] = groups[a.group] || []).push(a); });
  Object.entries(groups).forEach(([g, list]) => {
    const og = el('optgroup', { label: g });
    list.forEach((a) => og.appendChild(el('option', { value: a.key }, a.name)));
    sel.appendChild(og);
  });
  const og = el('optgroup', { label: 'Personalizado' });
  og.appendChild(el('option', { value: 'CUSTOM' }, 'Otro ticker…'));
  og.appendChild(el('option', { value: 'CSV', id: 'csvOption', disabled: '' }, 'Archivo CSV (súbelo con 📂)'));
  sel.appendChild(og);
  sel.value = localStorage.getItem('cae-asset') || 'DEMO';
  if (!sel.value || sel.value === 'CSV') sel.value = 'DEMO';
  state.tf = localStorage.getItem('cae-tf') || '4H';
  $('#customTicker').value = localStorage.getItem('cae-custom') || '';
  document.querySelectorAll('#tfSeg button').forEach((b) => b.classList.toggle('active', b.dataset.tf === state.tf));
  toggleCustom();
}
function currentAssetMeta() {
  const key = $('#asset').value;
  if (key === 'CUSTOM') {
    try { return customFromTicker($('#customTicker').value || 'X'); } catch { return { key, cls: 'stock' }; }
  }
  if (key === 'CSV') return state.csv ? state.csv.asset : null;
  return ASSETS_BY_KEY[key];
}
function toggleCustom() { refreshSearchDisplay(); }

// ═════════════════════════ Gráficos ═════════════════════════
function chartOptions(extra = {}) {
  return {
    autoSize: true,
    layout: { background: { type: 'solid', color: '#0a0d13' }, textColor: '#7d8699', fontSize: 11, fontFamily: 'Inter, Segoe UI, system-ui, sans-serif', attributionLogo: false },
    grid: { vertLines: { color: 'rgba(42,50,69,0.35)' }, horzLines: { color: 'rgba(42,50,69,0.35)' } },
    rightPriceScale: { borderColor: '#1f2635', minimumWidth: 78 },
    timeScale: { borderColor: '#1f2635', timeVisible: true, secondsVisible: false, rightOffset: 6, minBarSpacing: 0.05 },
    crosshair: { mode: LC.CrosshairMode.Normal },
    localization: { locale: 'es-ES' },
    ...extra,
  };
}

function createMainCharts() {
  const main = LC.createChart($('#mainChart'), chartOptions({ layout: { ...chartOptions().layout, attributionLogo: true } }));
  const score = LC.createChart($('#scoreChart'), chartOptions({ timeScale: { ...chartOptions().timeScale, visible: false } }));
  state.charts = { main, score };

  const s = {};
  // Fondo de régimen: histograma a toda altura en una escala oculta
  s.regime = main.addHistogramSeries({ priceScaleId: 'regime', priceLineVisible: false, lastValueVisible: false, base: 0 });
  main.priceScale('regime').applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
  s.volume = main.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false });
  main.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 }, visible: false });
  s.candles = main.addCandlestickSeries({ upColor: COLORS.up, downColor: COLORS.down, borderVisible: false, wickUpColor: COLORS.up, wickDownColor: COLORS.down });
  s.kama = main.addLineSeries({ lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  const lvl = (color, width, style) => main.addLineSeries({
    color, lineWidth: width, lineStyle: style, lineType: LC.LineType.WithSteps,
    priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
  });
  s.entry = lvl('#9aa0ad', 1, LC.LineStyle.Dashed);
  s.sl = lvl(COLORS.down, 2, LC.LineStyle.Solid);
  s.tp1 = lvl(hexA(COLORS.up, 0.55), 1, LC.LineStyle.Dotted);
  s.tp2 = lvl(hexA(COLORS.up, 0.8), 1, LC.LineStyle.Dashed);
  s.tp3 = lvl(COLORS.up, 2, LC.LineStyle.Solid);

  s.scoreLong = score.addLineSeries({ color: COLORS.up, lineWidth: 1, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false });
  s.scoreShort = score.addLineSeries({ color: COLORS.down, lineWidth: 1, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false });
  score.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: 0.05 } });
  const fixed0to100 = () => ({ priceRange: { minValue: 0, maxValue: 100 } });
  s.scoreLong.applyOptions({ autoscaleInfoProvider: fixed0to100 });
  s.scoreShort.applyOptions({ autoscaleInfoProvider: fixed0to100 });
  const thrLine = (color) => score.addLineSeries({ color, lineWidth: 1, lineStyle: LC.LineStyle.Dashed, lineType: LC.LineType.WithSteps, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false, autoscaleInfoProvider: fixed0to100 });
  s.thrLong = thrLine(hexA(COLORS.up, 0.75));
  s.thrShort = thrLine(hexA(COLORS.down, 0.75));
  state.series = s;

  syncTimeScales(main, score);
  main.subscribeCrosshairMove((param) => {
    renderLegend(param && param.time != null ? state.timeIndex.get(param.time) : null);
    if (score.setCrosshairPosition) {
      if (param && param.time != null) {
        const i = state.timeIndex.get(param.time);
        const v = state.data && i != null ? state.data.series.score_long[i] : null;
        if (v != null) score.setCrosshairPosition(v, param.time, s.scoreLong);
      } else if (score.clearCrosshairPosition) score.clearCrosshairPosition();
    }
  });
}

function syncTimeScales(a, b) {
  let lock = false;
  const link = (src, dst) => src.timeScale().subscribeVisibleLogicalRangeChange((r) => {
    if (lock || !r) return;
    lock = true;
    dst.timeScale().setVisibleLogicalRange(r);
    lock = false;
  });
  link(a, b);
  link(b, a);
}

function lineData(times, values, colorFn) {
  const out = new Array(times.length);
  for (let i = 0; i < times.length; i++) {
    const v = values[i];
    if (v == null) out[i] = { time: times[i] };
    else out[i] = colorFn ? { time: times[i], value: v, color: colorFn(i) } : { time: times[i], value: v };
  }
  return out;
}

// Niveles de operación: Lightweight Charts une los tramos a través de los huecos sin valor,
// así que los huecos se rellenan con el valor del tramo siguiente y color transparente
// (cada segmento toma el color de su punto final → el salto queda invisible).
function levelData(times, values, color) {
  const n = times.length;
  const out = new Array(n);
  let next = null;
  const fill = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    if (values[i] != null) next = values[i];
    fill[i] = next;
  }
  let prev = null;
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (v != null) {
      prev = v;
      out[i] = { time: times[i], value: v, color };
    } else {
      const g = fill[i] != null ? fill[i] : prev;
      out[i] = g == null ? { time: times[i] } : { time: times[i], value: g, color: 'rgba(0,0,0,0)' };
    }
  }
  return out;
}

function renderChart(d) {
  const s = state.series;
  const t = d.candles.t;
  const { o, h, l, c, v } = d.candles;
  const dec = d.meta.price_decimals;
  const pf = { type: 'price', precision: dec, minMove: Math.pow(10, -dec) };
  state.timeIndex = new Map(t.map((ti, i) => [ti, i]));

  const candles = new Array(t.length);
  const vols = new Array(t.length);
  const reg = new Array(t.length);
  for (let i = 0; i < t.length; i++) {
    candles[i] = { time: t[i], open: o[i], high: h[i], low: l[i], close: c[i] };
    vols[i] = { time: t[i], value: v[i] || 0, color: c[i] >= o[i] ? 'rgba(38,166,154,0.28)' : 'rgba(239,83,80,0.28)' };
    reg[i] = { time: t[i], value: 1, color: hexA(COLORS.regime[String(d.series.regime[i])], 0.07) };
  }
  s.candles.applyOptions({ priceFormat: pf });
  ['kama', 'entry', 'sl', 'tp1', 'tp2', 'tp3'].forEach((k) => s[k].applyOptions({ priceFormat: pf }));
  s.regime.setData(reg);
  s.volume.setData(vols);
  s.candles.setData(candles);
  s.kama.setData(lineData(t, d.series.kama, (i) => COLORS.regime[String(d.series.regime[i])]));
  const lvColors = { entry: '#9aa0ad', sl: COLORS.down, tp1: hexA(COLORS.up, 0.55), tp2: hexA(COLORS.up, 0.8), tp3: COLORS.up };
  ['entry', 'sl', 'tp1', 'tp2', 'tp3'].forEach((k) => s[k].setData(levelData(t, d.series[k], lvColors[k])));
  s.scoreLong.setData(lineData(t, d.series.score_long));
  s.scoreShort.setData(lineData(t, d.series.score_short));
  s.thrLong.setData(lineData(t, d.series.thr_long));
  s.thrShort.setData(lineData(t, d.series.thr_short));

  // Marcadores de entradas, tomas parciales y salidas
  const markers = [];
  d.events.forEach((e) => {
    const long = e.dir === 1;
    if (e.type === 'entry') {
      markers.push({ time: e.t, position: long ? 'belowBar' : 'aboveBar', color: long ? COLORS.up : COLORS.down, shape: long ? 'arrowUp' : 'arrowDown', text: `${long ? 'L' : 'S'} ${e.score}` });
    } else if (e.type === 'trail_on') {
      markers.push({ time: e.t, position: long ? 'belowBar' : 'aboveBar', color: COLORS.accent, shape: 'circle', text: 'Trail' });
    } else if (e.type === 'tp1' || e.type === 'tp2') {
      markers.push({ time: e.t, position: long ? 'aboveBar' : 'belowBar', color: hexA(COLORS.up, 0.9), shape: 'circle', text: e.type.toUpperCase() });
    } else if (e.type === 'exit') {
      markers.push({ time: e.t, position: long ? 'aboveBar' : 'belowBar', color: e.r > 0 ? COLORS.up : COLORS.down, shape: 'square', text: `${REASON_SHORT[e.reason] || e.reason} ${fmt.r(e.r)}` });
    }
  });
  markers.sort((a, b) => a.time - b.time);
  s.candles.setMarkers(markers);

  // Líneas de precio de la operación abierta
  state.priceLines.forEach((pl) => s.candles.removePriceLine(pl));
  state.priceLines = [];
  const ot = d.hud.open_trade;
  if (ot) {
    const add = (price, color, title, style = LC.LineStyle.Solid) => state.priceLines.push(s.candles.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title }));
    const ok = (x) => x != null && isFinite(x);
    add(ot.signal_price, '#9aa0ad', 'Entrada', LC.LineStyle.Dashed);
    add(ot.current_sl, ot.trail_on ? COLORS.accent : COLORS.down, ot.trail_on ? 'Trailing' : 'SL');
    if (!ot.tp1_hit && ok(ot.tp1)) add(ot.tp1, hexA(COLORS.up, 0.7), 'TP1', LC.LineStyle.Dotted);
    if (!ot.tp2_hit && ok(ot.tp2)) add(ot.tp2, hexA(COLORS.up, 0.85), 'TP2', LC.LineStyle.Dashed);
    if (ok(ot.tp3)) add(ot.tp3, COLORS.up, 'TP3');
  }

  fitMainChart();
  // Si el análisis se lanzó con otra pestaña visible, el gráfico mide 0 px: se reencuadra al mostrarlo
  state.chartNeedsFit = !$('#tab-chart').classList.contains('active');
  $('#scoreKind').textContent = `· la puntuación mostrada es la del setup que permite el régimen en cada vela${d.params.thr_adapt || d.params.wick_max > 0 || d.params.spread_max > 0 ? ' · el umbral varía (adaptativo / penalizaciones)' : ''}`;
  renderLegend(null);
}

function renderLegend(i) {
  const d = state.data;
  if (!d) return;
  if (i == null) i = d.candles.t.length - 1;
  const c = d.candles;
  const chg = i > 0 ? (c.c[i] / c.c[i - 1] - 1) * 100 : 0;
  const reg = d.series.regime[i];
  const regTxt = d.regime_names[String(reg)];
  $('#legend').innerHTML = `
    <div class="l1">${d.meta.asset} · ${d.meta.tf} <span class="muted" style="font-weight:400">· ${d.meta.source} · UTC</span></div>
    <div>${fmt.date(c.t[i])} &nbsp;O <span class="v">${fmt.price(c.o[i])}</span> H <span class="v">${fmt.price(c.h[i])}</span> L <span class="v">${fmt.price(c.l[i])}</span> C <span class="v">${fmt.price(c.c[i])}</span> <span class="${chg >= 0 ? 'up' : 'dn'}">${fmt.pct(chg)}</span></div>
    <div>Régimen <span style="color:${COLORS.regime[String(reg)]}">${regTxt}</span> · Score L <span class="up">${d.series.score_long[i] ?? '—'}</span>/${d.series.thr_long[i] ?? '—'} · S <span class="dn">${d.series.score_short[i] ?? '—'}</span>/${d.series.thr_short[i] ?? '—'} · ADX <span class="v">${fmt.num(d.series.adx[i], 1)}</span></div>`;
}

// ═════════════════════════ HUD ═════════════════════════
function pillarBars(p, maxPts) {
  return Object.keys(PILLAR_NAMES).map((k) => {
    const v = p[k] || 0;
    const w = Math.min(100, (v / PILLAR_MAX[k]) * 100);
    const col = w >= 66 ? COLORS.up : w >= 33 ? COLORS.accent : '#4c5568';
    return `<div class="pillar"><span>${PILLAR_NAMES[k]}</span><span class="bar"><i style="width:${w}%;background:${col}"></i></span><span class="pv">${Math.round(v)}</span></div>`;
  }).join('') + (maxPts < 100 ? `<div class="pillar"><span class="muted" style="grid-column:1/-1">Renormalizado sobre ${maxPts} pts</span></div>` : '');
}

function renderHUD(d) {
  const h = d.hud;
  const regCol = COLORS.regime[String(h.regime)];
  const scoreCol = (s, thr) => (s >= thr ? COLORS.up : s >= thr - 15 ? COLORS.accent : '#7d8699');
  const thrL = h.thr_long == null ? h.min_score : h.thr_long, thrS = h.thr_short == null ? h.min_score : h.thr_short;
  const htfCol = h.htf_text === 'ALCISTA' ? COLORS.up : h.htf_text === 'BAJISTA' ? COLORS.down : '#9e9e9e';
  const ot = h.open_trade;
  const statusCol = ot ? (ot.dir === 1 ? COLORS.up : COLORS.down) : (h.regime >= 2 ? COLORS.orange || '#ff9800' : '#9e9e9e');
  let posHtml = '<div class="muted small">Sin posición abierta.</div>';
  if (ot) {
    posHtml = `<table class="kv">
      <tr><td>Dirección · setup</td><td style="color:${ot.dir === 1 ? COLORS.up : COLORS.down}">${ot.dir === 1 ? 'LARGO' : 'CORTO'} · ${ot.setup}</td></tr>
      <tr><td>Entrada (${fmt.date(ot.entry_time)})</td><td>${fmt.price(ot.signal_price)}</td></tr>
      <tr><td>Stop actual</td><td class="neg">${fmt.price(ot.current_sl)}</td></tr>
      <tr><td>${ot.trail_on ? 'Trailing ATR' : 'TP1 · TP2 · TP3'}</td><td>${ot.trail_on ? '<span class="warnc">activo</span>' : `${ot.tp1_hit ? '✓' : fmt.price(ot.tp1)} · ${ot.tp2_hit ? '✓' : fmt.price(ot.tp2)} · ${fmt.price(ot.tp3)}`}</td></tr>
      <tr><td>MFE · MAE hasta ahora</td><td><span class="pos">${fmt.r(ot.mfe_r)}</span> · <span class="neg">${fmt.num(-ot.mae_r, 2)}R</span></td></tr>
      <tr><td>Tamaño (abierto)</td><td>${fmt.units(ot.units_open)} uds · ${fmt.num(ot.leverage, 2)}x</td></tr>
      <tr><td>Riesgo inicial</td><td>${fmt.money(ot.risk_cash)}</td></tr>
      <tr><td>P&L latente</td><td class="${cls(ot.unrealized)}">${fmt.money(ot.unrealized)}</td></tr>
      <tr><td>Velas en curso</td><td>${ot.bars}</td></tr></table>`;
  }
  const ls = h.last_signal;
  const st = d.stats;
  $('#hud').innerHTML = `
    <div class="hud-title"><span class="sym">${d.meta.asset}</span><span class="tf">${d.meta.tf} · HTF ${h.htf}</span></div>
    <div class="regime-badge" style="color:${regCol};background:${hexA(regCol, 0.08)}">● ${h.regime_text}<small>ADX ${fmt.num(h.adx, 1)}</small></div>
    <div class="scores">
      <div class="score-box"><div class="lbl">Score largo · ${h.score_kind}</div><div class="num" style="color:${scoreCol(h.score_long, thrL)}">${h.score_long}<small>/100</small></div><div class="thr">umbral efectivo ${fmt.num(thrL, 0)}</div><div class="pillars">${pillarBars(h.pillars_long, h.max_pts)}</div></div>
      <div class="score-box"><div class="lbl">Score corto · ${h.score_kind}</div><div class="num" style="color:${scoreCol(h.score_short, thrS)}">${h.score_short}<small>/100</small></div><div class="thr">${d.params.account_mode.startsWith('Invest') ? 'modo Invest: sin cortos' : `umbral efectivo ${fmt.num(thrS, 0)}`}</div><div class="pillars">${pillarBars(h.pillars_short, h.max_pts)}</div></div>
    </div>
    <div class="status-pill" style="color:${statusCol}">${h.status}</div>
    <div class="hud-section"><h4>Contexto · última vela cerrada (${fmt.date(h.time)} UTC)</h4>
      <table class="kv">
        <tr><td>Tendencia HTF (${h.htf})</td><td style="color:${htfCol}">${h.htf_text}</td></tr>
        <tr><td>Pendiente KAMA</td><td>${h.kama_slope >= 0 ? '+' : ''}${fmt.num(h.kama_slope, 2)} ATR</td></tr>
        <tr><td>Volatilidad ATR%</td><td class="${h.vol_extrem ? 'warnc' : ''}">${fmt.num(h.atr_pct, 2)}% · P${h.atr_rank == null ? '—' : Math.round(h.atr_rank)}${h.squeeze ? ' · SQUEEZE' : ''}</td></tr>
        <tr><td>Volumen relativo</td><td>${h.rvol == null ? 'N/D' : fmt.num(h.rvol, 2) + 'x'}</td></tr>
        <tr><td>Momentum normalizado</td><td class="${cls(h.momentum_z)}">${fmt.num(h.momentum_z, 2)}σ</td></tr>
        <tr><td>Último cierre</td><td>${fmt.price(h.close)}</td></tr>
        <tr><td>Sesión / horario</td><td class="${h.sess_ok ? '' : 'warnc'}">${h.sess_ok ? 'operable' : 'filtrada (apertura u hora muerta)'}</td></tr>
        <tr><td>Cuenta · salida</td><td>${d.params.account_mode.split(' ')[0]} · ${d.params.exit_mode.split(' ')[0]}</td></tr>
      </table></div>
    <div class="hud-section"><h4>Posición</h4>${posHtml}</div>
    <div class="hud-section"><h4>Última señal</h4>${ls ? `<div class="small"><span style="color:${ls.dir === 1 ? COLORS.up : COLORS.down}">${ls.dir === 1 ? '▲ COMPRA' : '▼ VENTA'}</span> · ${ls.setup} · score ${ls.score} · ${fmt.date(ls.t)} a ${fmt.price(ls.price)}</div>` : '<div class="muted small">Ninguna en el histórico.</div>'}</div>
    <div class="hud-section"><h4>Backtest (resumen)</h4>
      <table class="kv">
        <tr><td>Operaciones · acierto</td><td>${st.n || 0} · ${fmt.num(st.win_rate, 1)}%</td></tr>
        <tr><td>Expectativa · PF</td><td class="${cls(st.expectancy_r)}">${fmt.r(st.expectancy_r)} · ${fmt.num(st.profit_factor, 2)}</td></tr>
        <tr><td>Rentabilidad · máx. DD</td><td><span class="${cls(d.equity_stats.total_return_pct)}">${fmt.pct(d.equity_stats.total_return_pct, 1)}</span> · <span class="neg">${fmt.pct(d.equity_stats.max_dd_pct, 1, false)}</span></td></tr>
      </table></div>`;
}

// ═════════════════════════ Backtest ═════════════════════════
function ensureBtCharts() {
  if (state.btCharts) return state.btCharts;
  // Escala logarítmica: compara rentabilidades relativas aunque la estrategia y el B&H difieran mucho
  const btTime = { ...chartOptions().timeScale, minBarSpacing: 0.001, rightOffset: 2 };
  const eq = LC.createChart($('#eqChart'), chartOptions({ timeScale: btTime, rightPriceScale: { borderColor: '#1f2635', minimumWidth: 78, mode: LC.PriceScaleMode.Logarithmic } }));
  const dd = LC.createChart($('#ddChart'), chartOptions({ timeScale: btTime }));
  const eqS = eq.addAreaSeries({ lineColor: COLORS.blue, topColor: 'rgba(61,123,253,0.25)', bottomColor: 'rgba(61,123,253,0.0)', lineWidth: 2, priceLineVisible: false });
  const bhS = eq.addLineSeries({ color: COLORS.gray, lineWidth: 1, priceLineVisible: false, lastValueVisible: true });
  const ddS = dd.addAreaSeries({ lineColor: COLORS.down, topColor: 'rgba(239,83,80,0.05)', bottomColor: 'rgba(239,83,80,0.35)', lineWidth: 1, priceLineVisible: false, invertFilledArea: false });
  syncTimeScales(eq, dd);
  state.btCharts = { eq, dd, eqS, bhS, ddS };
  return state.btCharts;
}

function card(label, value, sub = '', klass = '') {
  return `<div class="card"><div class="lbl">${label}</div><div class="val ${klass}">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
}

function renderBacktest(d) {
  $('#btEmpty').classList.add('hidden');
  $('#btContent').classList.remove('hidden');
  const st = d.stats;
  const es = d.equity_stats;
  const m = d.meta;
  $('#btHeader').innerHTML = `<h2>${m.asset} · ${m.tf}</h2>
    <span class="muted">${fmt.date(m.start, false)} → ${fmt.date(m.end, false)} · ${m.bars.toLocaleString('es-ES')} velas · ${m.source}</span>
    <span class="muted">Costes por lado: comisión ${m.commission_pct}% · deslizamiento ${m.slippage_pct}% · riesgo ${d.params.risk_pct}% por operación</span>`;

  $('#cards').innerHTML = [
    card('Rentabilidad total', fmt.pct(es.total_return_pct, 1), `B&H ${fmt.pct(es.bh_return_pct, 1)}`, cls(es.total_return_pct)),
    card('CAGR', fmt.pct(es.cagr_pct, 1), `${fmt.num(es.years, 1)} años`, cls(es.cagr_pct)),
    card('Máx. drawdown', fmt.pct(es.max_dd_pct, 1, false), `B&H ${fmt.pct(es.bh_max_dd_pct, 1, false)}`, 'neg'),
    card('Sharpe (anual)', fmt.num(es.sharpe, 2), `Sortino ${fmt.num(es.sortino, 2)}`, es.sharpe >= 1 ? 'pos' : es.sharpe < 0 ? 'neg' : ''),
    card('Profit Factor', fmt.num(st.profit_factor, 2), 'con costes', st.profit_factor >= 1.3 ? 'pos' : st.profit_factor < 1 ? 'neg' : 'warnc'),
    card('Expectativa', fmt.r(st.expectancy_r), `total ${fmt.r(st.total_r, 1)}`, cls(st.expectancy_r)),
    card('Operaciones', st.n || 0, `media ${fmt.num(st.avg_bars, 0)} velas`),
    card('% de acierto', fmt.num(st.win_rate, 1) + '%', `G ${fmt.r(st.avg_win_r)} · P ${fmt.r(st.avg_loss_r)}`),
    card('p-valor', st.p_value == null ? '—' : st.p_value < 0.0001 ? '< 0,0001' : fmt.num(st.p_value, 4), `t = ${fmt.num(st.t_stat, 2)}`, st.p_value != null && st.p_value < 0.05 ? 'pos' : 'warnc'),
    card('SQN', fmt.num(st.sqn, 2), 'Van Tharp (n ≤ 100)'),
    card('Exposición', fmt.num(es.exposure_pct, 1) + '%', 'tiempo en mercado'),
    card('Peor racha', st.max_loss_streak ?? '—', 'pérdidas seguidas'),
  ].join('');

  // Curvas
  const bc = ensureBtCharts();
  const t = d.equity.t;
  bc.eqS.setData(lineData(t, d.equity.eq));
  bc.bhS.setData(lineData(t, d.equity.bh));
  bc.ddS.setData(lineData(t, d.equity.dd));
  fitBtCharts();

  // Veredicto
  const allOk = d.verdict.every((v) => v.ok);
  $('#verdict').innerHTML = d.verdict.map((v) => `<li><span class="ic ${v.ok ? 'pos' : 'neg'}">${v.ok ? '✓' : '✗'}</span><span>${v.text}</span></li>`).join('') +
    `<li class="verdict-summary ${allOk ? 'ok' : 'ko'}">${allOk ? 'Supera los filtros mínimos. Siguiente paso: forward test en demo antes de arriesgar dinero.' : 'NO supera los filtros mínimos con esta configuración. No lo operes con dinero real.'}</li>`;

  renderMonteCarlo(d.monte_carlo);
  renderSplit(d.split);
  renderBreakdown(d.breakdown);
  renderTrades(d.trades);
}

function renderMonteCarlo(mc) {
  if (!mc) {
    $('#mcInfo').textContent = '';
    $('#mcStats').innerHTML = '<div class="muted">Se necesitan al menos 10 operaciones.</div>';
    $('#mcHist').innerHTML = '';
    $('#mcFan').innerHTML = '';
    return;
  }
  $('#mcInfo').textContent = `${mc.sims.toLocaleString('es-ES')} remuestreos de ${mc.trades} operaciones`;
  const row = (k, v, c = '') => `<div><span>${k}</span><span class="${c}">${v}</span></div>`;
  $('#mcStats').innerHTML = [
    row('Drawdown máx. P50', fmt.pct(-mc.dd_pct.p50, 1, false), 'neg'),
    row('Drawdown máx. P95', fmt.pct(-mc.dd_pct.p95, 1, false), 'neg'),
    row('Drawdown máx. P99', fmt.pct(-mc.dd_pct.p99, 1, false), 'neg'),
    row('Drawdown en R (P95)', fmt.num(mc.dd_r.p95, 1) + 'R'),
    row('Racha de pérdidas P50 · P95', `${Math.round(mc.loss_streak.p50)} · ${Math.round(mc.loss_streak.p95)}`),
    row('Prob. de terminar en pérdidas', fmt.num(mc.prob_loss, 1) + '%', mc.prob_loss > 10 ? 'neg' : ''),
    row('Resultado final P5', fmt.pct(mc.final_pct.p5, 1), cls(mc.final_pct.p5)),
    row('Resultado final P50 · P95', `${fmt.pct(mc.final_pct.p50, 0)} · ${fmt.pct(mc.final_pct.p95, 0)}`),
  ].join('');
  $('#mcHist').innerHTML = svgHistogram(mc.hist, [['P50', mc.dd_pct.p50], ['P95', mc.dd_pct.p95], ['P99', mc.dd_pct.p99]]);
  $('#mcFan').innerHTML = svgFan(mc.fan);
}

function svgHistogram(hist, marks) {
  const W = 420, H = 170, pad = { l: 34, r: 8, t: 10, b: 22 };
  const counts = hist.counts, edges = hist.edges;
  const maxC = Math.max(...counts, 1);
  const x0 = edges[0], x1 = edges[edges.length - 1];
  const sx = (x) => pad.l + ((x - x0) / (x1 - x0 || 1)) * (W - pad.l - pad.r);
  const sy = (c) => H - pad.b - (c / maxC) * (H - pad.t - pad.b);
  let bars = '';
  counts.forEach((c, i) => {
    const xa = sx(edges[i]), xb = sx(edges[i + 1]);
    bars += `<rect x="${xa + 0.5}" y="${sy(c)}" width="${Math.max(0, xb - xa - 1)}" height="${H - pad.b - sy(c)}" fill="rgba(239,83,80,0.55)"/>`;
  });
  let lines = '';
  marks.forEach(([lbl, v], k) => {
    const x = sx(v);
    lines += `<line x1="${x}" x2="${x}" y1="${pad.t}" y2="${H - pad.b}" stroke="#f0b429" stroke-dasharray="3,3"/><text x="${x + 3}" y="${pad.t + 10 + k * 11}" fill="#f0b429" font-size="10">${lbl}</text>`;
  });
  const ticks = [x0, (x0 + x1) / 2, x1].map((v) => `<text x="${sx(v)}" y="${H - 6}" fill="#7d8699" font-size="10" text-anchor="middle">${fmt.num(v, 1)}%</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><line x1="${pad.l}" x2="${W - pad.r}" y1="${H - pad.b}" y2="${H - pad.b}" stroke="#2a3245"/>${bars}${lines}${ticks}</svg>`;
}

function svgFan(f) {
  const W = 420, H = 170, pad = { l: 40, r: 8, t: 10, b: 22 };
  const all = [...f.p5, ...f.p95, ...f.real];
  let lo = Math.min(...all, 0), hi = Math.max(...all, 0);
  if (hi === lo) hi = lo + 1;
  const xmax = f.x[f.x.length - 1];
  const sx = (x) => pad.l + ((x - 1) / Math.max(1, xmax - 1)) * (W - pad.l - pad.r);
  const sy = (y) => pad.t + (1 - (y - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const path = (arr) => arr.map((y, i) => `${i ? 'L' : 'M'}${sx(f.x[i]).toFixed(1)},${sy(y).toFixed(1)}`).join('');
  const band = path(f.p95) + f.p5.slice().reverse().map((y, i) => `L${sx(f.x[f.x.length - 1 - i]).toFixed(1)},${sy(y).toFixed(1)}`).join('') + 'Z';
  const yt = [lo, 0, hi].map((v) => `<text x="${pad.l - 4}" y="${sy(v) + 3}" fill="#7d8699" font-size="10" text-anchor="end">${fmt.num(v, 0)}%</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <line x1="${pad.l}" x2="${W - pad.r}" y1="${sy(0)}" y2="${sy(0)}" stroke="#2a3245"/>
    <path d="${band}" fill="rgba(61,123,253,0.16)"/>
    <path d="${path(f.p50)}" fill="none" stroke="#3d7bfd" stroke-width="1.5"/>
    <path d="${path(f.real)}" fill="none" stroke="#f0b429" stroke-width="1.5"/>
    ${yt}<text x="${W - pad.r}" y="${H - 6}" fill="#7d8699" font-size="10" text-anchor="end">nº de operación →</text>
    <text x="${pad.l + 4}" y="${pad.t + 10}" fill="#f0b429" font-size="10">real</text><text x="${pad.l + 34}" y="${pad.t + 10}" fill="#3d7bfd" font-size="10">mediana · banda P5-P95</text></svg>`;
}

function statsRow(name, s) {
  if (!s || !s.n) return `<tr><td class="txt">${name}</td><td colspan="6" class="muted" style="text-align:center">sin operaciones</td></tr>`;
  return `<tr><td class="txt">${name}</td><td>${s.n}</td><td>${fmt.num(s.win_rate, 1)}%</td><td>${fmt.num(s.profit_factor, 2)}</td><td class="${cls(s.expectancy_r)}">${fmt.r(s.expectancy_r)}</td><td class="${cls(s.total_r)}">${fmt.r(s.total_r, 1)}</td><td>${s.p_value == null ? '—' : fmt.num(s.p_value, 3)}</td></tr>`;
}
const STATS_HEAD = '<thead><tr><th></th><th>Ops</th><th>Acierto</th><th>PF</th><th>Expect.</th><th>Total</th><th>p-valor</th></tr></thead>';

function renderSplit(sp) {
  $('#splitInfo').textContent = `corte: ${fmt.date(sp.cut_time, false)} · últimos ${sp.oos_pct}% del histórico = validación`;
  const is = sp.in_sample, oos = sp.out_of_sample;
  let deg = '';
  if (is.n && oos.n && is.expectancy_r > 0) {
    const ratio = (oos.expectancy_r / is.expectancy_r) * 100;
    deg = `<tr><td class="txt" colspan="7" style="padding-top:10px">Expectativa OOS / IS: <b class="${ratio >= 50 ? 'pos' : 'neg'}">${fmt.num(ratio, 0)}%</b> <span class="muted">(≥ 50% sugiere que no hay sobreajuste grave)</span></td></tr>`;
  }
  $('#splitTable').innerHTML = STATS_HEAD + '<tbody>' + statsRow('In-sample (diseño)', is) + statsRow('Out-of-sample (validación)', oos) + deg + '</tbody>';
}

function renderBreakdown(b) {
  $('#breakTable').innerHTML = STATS_HEAD + '<tbody>' + ['Largos', 'Cortos', 'Tendencia', 'Reversión'].map((k) => statsRow(k, b[k])).join('') + '</tbody>';
  $('#reasons').innerHTML = Object.entries(b.exit_reasons || {}).sort((a, c) => c[1] - a[1]).map(([k, v]) => `<span class="chip">${k}: <b>${v}</b></span>`).join('');
}

function renderTrades(trades) {
  const head = '<thead><tr><th>#</th><th>Dir.</th><th>Setup</th><th>Score</th><th>Entrada (UTC)</th><th>Precio</th><th>Stop</th><th>TP3</th><th>Salida (UTC)</th><th>Motivo</th><th>Velas</th><th>MAE</th><th>MFE</th><th>R neto</th><th>P&L</th><th>% cuenta</th></tr></thead>';
  const rows = trades.slice().reverse().map((t) => `<tr data-id="${t.id}">
    <td>${t.id}</td><td class="txt" style="color:${t.dir === 1 ? COLORS.up : COLORS.down}">${t.dir === 1 ? 'Largo' : 'Corto'}</td>
    <td class="txt">${t.setup}</td><td>${t.score}</td><td>${fmt.date(t.entry_time)}</td><td>${fmt.price(t.entry_price)}</td>
    <td>${fmt.price(t.sl)}</td><td>${t.tp3 == null ? '—' : fmt.price(t.tp3)}</td><td>${fmt.date(t.exit_time)}</td>
    <td class="txt">${t.reason}${t.tp2_hit ? ' · TP2✓' : t.tp1_hit ? ' · TP1✓' : ''}</td><td>${t.bars}</td>
    <td class="neg">${t.mae_r == null ? '—' : fmt.num(-t.mae_r, 2)}</td><td class="pos">${t.mfe_r == null ? '—' : fmt.num(t.mfe_r, 2)}</td>
    <td class="${cls(t.r_net)}">${fmt.r(t.r_net)}</td><td class="${cls(t.pnl)}">${fmt.money(t.pnl)}</td><td class="${cls(t.ret_pct)}">${fmt.pct(t.ret_pct)}</td></tr>`).join('');
  $('#tradesTable').innerHTML = head + '<tbody>' + (rows || '<tr><td colspan="16" class="muted" style="text-align:center">Sin operaciones cerradas</td></tr>') + '</tbody>';
  $('#tradesTable tbody').onclick = (ev) => {
    const tr = ev.target.closest('tr[data-id]');
    if (!tr) return;
    const t = trades.find((x) => x.id === Number(tr.dataset.id));
    if (t) focusTrade(t);
  };
}

function focusTrade(t) {
  switchTab('chart');
  const i0 = state.timeIndex.get(t.entry_time), i1 = state.timeIndex.get(t.exit_time);
  if (i0 == null || i1 == null) return;
  const pad = Math.max(30, Math.round((i1 - i0) * 0.8));
  requestAnimationFrame(() => state.charts.main.timeScale().setVisibleLogicalRange({ from: i0 - pad, to: i1 + pad }));
}

// ═════════════════════════ Pestañas y ejecución ═════════════════════════
function switchTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${name}`));
  if (name === 'bt') fitBtCharts();
  if (name === 'chart' && state.chartNeedsFit) {
    state.chartNeedsFit = false;
    [0, 120].forEach((ms) => setTimeout(fitMainChart, ms));
  }
}

function fitMainChart() {
  if (!state.data || !state.charts.main) return;
  const n = state.data.candles.t.length;
  state.charts.main.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 260), to: n + 6 });
}

// ═════════════════════════ Contexto compartido con escáner, validación y ejecución ═════════════════════════
function getParams() {
  const params = {};
  PARAM_SCHEMA.forEach((g) => g.fields.forEach((f) => { if (!f.scope) params[f.k] = state.settings[f.k]; }));
  return params;
}
function getDataSettings() {
  const st = state.settings;
  return { proxyUrl: (st.proxyUrl || '').trim() || DEFAULT_PROXY_URL, twelveKey: st.twelveKey, usePublicProxies: st.usePublicProxies !== false };
}
function openAsset(key, tf) {
  if (ASSETS_BY_KEY[key]) $('#asset').value = key;
  else { $('#asset').value = 'CUSTOM'; $('#customTicker').value = key; }
  toggleCustom();
  updateCostPlaceholders();
  setTf(tf);
  switchTab('chart');
  run();
}
function notify(title, body) {
  try {
    if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body });
  } catch { /* sin notificaciones */ }
  alertBar(`${escapeHtml(title)} · ${escapeHtml(body)}`, 'warn');
}
const uiCtx = { $, el, fmt, cls, escapeHtml, alertBar, setStatus, state, COLORS, getParams, getDataSettings, openAsset, switchTab, notify, openTicket: (key, tf) => openTicket(key, tf) };

// Las curvas se crean con la pestaña oculta (tamaño 0): se reajustan cuando ya tienen tamaño real
function fitBtCharts() {
  if (!state.btCharts) return;
  [0, 120].forEach((ms) => setTimeout(() => {
    state.btCharts.eq.timeScale().fitContent();
    state.btCharts.dd.timeScale().fitContent();
  }, ms));
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
function setLoading(txt) { $('#loadingText').textContent = txt; setStatus(txt); }

async function run(opts) {
  const quiet = !!(opts && opts.quiet === true);   // refresco automático al cierre de vela (panel de decisión)
  if (state.running) return;
  const assetKey = $('#asset').value;
  const custom = $('#customTicker').value.trim();
  if (!quiet) clearAlerts();
  let asset;
  try {
    if (assetKey === 'CUSTOM') asset = customFromTicker(custom);
    else if (assetKey === 'CSV') {
      if (!state.csv) throw new Error('Primero sube un archivo CSV con el botón 📂 Subir CSV.');
      asset = state.csv.asset;
    } else asset = ASSETS_BY_KEY[assetKey];
  } catch (e) { alertBar(e.message, 'error'); return; }
  localStorage.setItem('cae-asset', assetKey);
  localStorage.setItem('cae-tf', state.tf);
  localStorage.setItem('cae-custom', custom);
  const params = getParams();
  const st = state.settings;
  const years = Number(st.years) || YEARS_DEFAULT[state.tf];

  if (!quiet) $('#loading').classList.remove('hidden');
  $('#runBtn').disabled = true;
  state.running = true;
  const t0 = performance.now();
  try {
    let data, source, warnings = [];
    if (assetKey === 'CSV') {
      setLoading('Preparando el CSV…');
      const tfs = TIMEFRAMES[state.tf];
      const r = adaptToTimeframe(state.csv.data, state.csv.step, tfs.seconds, tfs.label);
      data = r.data;
      source = `CSV · ${state.csv.fileName}`;
      warnings = [...state.csv.warnings, ...r.warnings];
    } else {
      setLoading('Cargando datos…');
      let r;
      try {
        r = await getOhlcv(asset, state.tf, { years, ...getDataSettings() }, setLoading);
      } catch (e) {
        // Sin velas intradía (fondos, algunos índices o mercados pequeños en Yahoo): se prueba en diario
        if (state.tf === '1D' || asset.source === 'binance' || asset.source === 'demo') throw e;
        setLoading(`Sin velas ${state.tf} para ${asset.name}: probando en 1D…`);
        r = await getOhlcv(asset, '1D', { years: YEARS_DEFAULT['1D'], ...getDataSettings() }, setLoading);
        const prev = state.tf;
        setTf('1D');
        r.warnings = [`${asset.name} (${asset.market || asset.symbol}) no tiene velas de ${prev} disponibles en las fuentes gratuitas (Yahoo Finance solo publica intradía de los últimos 730 días y no para fondos ni algunos mercados). Se muestra en 1D, la temporalidad que este mercado sí admite.`, ...r.warnings];
      }
      ({ data, source } = r);
      warnings = r.warnings;
    }
    setLoading(`Calculando ${data.t.length.toLocaleString('es-ES')} velas · motor, backtest y Monte Carlo…`);
    await nextFrame();
    const js = runAnalysis(data, asset, {
      tf: state.tf, params, oosPct: st.oos_pct ?? 30, mcSims: st.mc_sims ?? 5000, source, warnings, years: assetKey === 'CSV' ? null : years,
    });
    state.data = js;
    state.raw = { data, asset, tf: state.tf, params, comm: js.meta.commission_pct, slip: js.meta.slippage_pct, htf: js.meta.htf };
    renderChart(js);
    renderHUD(js);
    renderBacktest(js);
    renderValidation(js);
    renderCommittee(js, uiCtx);
    renderDecision(js, { quiet });
    if (!quiet) (js.meta.warnings || []).forEach((w) => alertBar(w, w.startsWith('DATOS SIMULADOS') ? 'error' : 'warn'));
    const m = js.meta;
    $('#srcInfo').textContent = `${m.source} · ${m.bars.toLocaleString('es-ES')} velas · ${fmt.date(m.start, false)} → ${fmt.date(m.end, false)}`;
    setStatus(`Listo · ${m.asset} ${m.tf} · motor ${m.elapsed_ms} ms · total ${Math.round(performance.now() - t0)} ms · todo calculado en tu navegador`);
  } catch (e) {
    console.error(e);
    if (!quiet) alertBar(escapeHtml(e.message || String(e)).replace(/\n/g, '<br>'), 'error');
    setStatus(quiet ? `Refresco automático fallido: ${String(e.message || e).split('\n')[0]}` : 'Error.');
  } finally {
    $('#loading').classList.add('hidden');
    $('#runBtn').disabled = false;
    state.running = false;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ═════════════════════════ CSV ═════════════════════════
const CLS_LABEL = { crypto: 'Cripto', forex: 'Forex', commodity: 'Materias primas', index: 'Índice', stock: 'Acción / ETF' };

function guessCls(name) {
  const n = name.toUpperCase();
  if (/USDT|BTC|ETH|SOL|XRP|BNB|CRYPTO/.test(n)) return 'crypto';
  if (/(EUR|USD|GBP|JPY|AUD|CHF|CAD|NZD){2}|=X|FOREX|FX/.test(n)) return 'forex';
  if (/XAU|GOLD|ORO|OIL|WTI|BRENT|=F/.test(n)) return 'commodity';
  if (/SPX|NDX|DAX|IBEX|US500|NAS|\^|INDEX|INDICE/.test(n)) return 'index';
  return 'stock';
}

async function handleCsvFile(file) {
  if (!file) return;
  clearAlerts();
  try {
    if (file.size > 80 * 1024 * 1024) throw new Error('El archivo supera 80 MB.');
    const text = await file.text();
    const r = parseCSV(text);
    const base = file.name.replace(/\.(csv|txt)$/i, '');
    state.csvPending = { ...r, fileName: file.name, name: base };
    const d = r.data;
    $('#csvSummary').innerHTML = `
      <div><b>${escapeHtml(file.name)}</b></div>
      <div>${d.t.length.toLocaleString('es-ES')} velas de <b>${fmtStep(r.step)}</b> · ${fmt.date(d.t[0])} → ${fmt.date(d.t[d.t.length - 1])} UTC</div>
      <div>Último cierre: ${d.c[d.c.length - 1]} · volumen ${d.v.some((x) => x > 0) ? 'sí' : '<b>no</b> (se excluye el pilar de Volumen)'}</div>
      ${r.warnings.map((w) => `<div class="muted">⚠ ${escapeHtml(w)}</div>`).join('')}`;
    $('#csvName').value = base.toUpperCase();
    $('#csvCls').value = guessCls(base);
    const tfOk = Object.entries(TIMEFRAMES).filter(([, v]) => v.seconds >= r.step * 0.99).map(([k]) => k);
    $('#csvTfInfo').textContent = tfOk.length ? `Temporalidades posibles con este archivo: ${tfOk.join(' · ')}` : 'Las velas son de más de 1 día: no se pueden analizar en 1H/4H/1D.';
    openCsvModal(true);
  } catch (e) {
    alertBar(`CSV: ${escapeHtml(e.message)}`, 'error');
  }
}

async function confirmCsv() {
  const p = state.csvPending;
  if (!p) return;
  const cls = $('#csvCls').value;
  const name = $('#csvName').value.trim() || p.name;
  state.csv = { data: p.data, step: p.step, warnings: p.warnings, fileName: p.fileName,
    asset: { key: 'CSV', name, symbol: name, cls, source: 'csv' } };
  const opt = $('#csvOption');
  opt.disabled = false;
  opt.textContent = `CSV · ${name}`;
  $('#asset').value = 'CSV';
  toggleCustom();
  updateCostPlaceholders();
  if (TIMEFRAMES[state.tf].seconds < p.step * 0.99) {
    const tf = Object.entries(TIMEFRAMES).find(([, v]) => v.seconds >= p.step * 0.99);
    if (tf) setTf(tf[0]);
  }
  openCsvModal(false);
  cachePut('csv:last', p.data, JSON.stringify({ fileName: p.fileName, name, cls, step: p.step, warnings: p.warnings })).catch(() => {});
  run();
}

async function restoreCsv() {
  try {
    const c = await cacheGet('csv:last');
    if (!c) return;
    const meta = JSON.parse(c.source);
    state.csv = { data: c.data, step: meta.step || medianStep(c.data.t), warnings: meta.warnings || [], fileName: meta.fileName,
      asset: { key: 'CSV', name: meta.name, symbol: meta.name, cls: meta.cls, source: 'csv' } };
    const opt = $('#csvOption');
    opt.disabled = false;
    opt.textContent = `CSV · ${meta.name}`;
  } catch { /* sin CSV guardado */ }
}

function openCsvModal(open) {
  $('#csvModal').classList.toggle('hidden', !open);
  $('#drawerBackdrop').classList.toggle('hidden', !open);
}

function setTf(tf) {
  state.tf = tf;
  document.querySelectorAll('#tfSeg button').forEach((x) => x.classList.toggle('active', x.dataset.tf === tf));
}

async function init() {
  if (!LC) {
    document.body.innerHTML = '<div style="padding:40px;color:#ff8a80">No se pudo cargar TradingView Lightweight Charts (ni desde el CDN ni la copia local en js/vendor/).</div>';
    return;
  }
  loadSettings();
  buildAssetSelect();
  await restoreCsv();
  if (state.csv && localStorage.getItem('cae-asset') === 'CSV') { $('#asset').value = 'CSV'; toggleCustom(); }
  buildSettingsForm();
  createMainCharts();
  initValidation(uiCtx);
  initScanner(uiCtx);
  initExec(uiCtx);

  initSearch({ ...uiCtx, onPick: (a) => {
    updateCostPlaceholders();
    if (a && a.tfs && !a.tfs.includes(state.tf)) {
      alertBar(escapeHtml(`${a.name} (${a.market || a.symbol}) solo tiene velas ${a.tfs.join(', ')} en Yahoo Finance: se cambia a ${a.tfs[a.tfs.length - 1]}.`), 'warn');
      setTf(a.tfs[a.tfs.length - 1]);
    }
    run();
  } });
  initDecision({ ...uiCtx, rerun: (opts) => run(opts) });
  document.querySelectorAll('#tfSeg button').forEach((b) => (b.onclick = () => setTf(b.dataset.tf)));
  document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));
  $('#runBtn').onclick = run;
  $('#settingsBtn').onclick = () => { fillSettingsForm(); openDrawer(true); };
  $('#drawerClose').onclick = () => openDrawer(false);
  $('#drawerBackdrop').onclick = () => { openDrawer(false); openCsvModal(false); };
  $('#csvBtn').onclick = () => $('#csvFile').click();
  $('#csvFile').onchange = (e) => { handleCsvFile(e.target.files[0]); e.target.value = ''; };
  $('#csvOk').onclick = confirmCsv;
  $('#csvCancel').onclick = () => openCsvModal(false);
  document.body.addEventListener('dragover', (e) => { e.preventDefault(); });
  document.body.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) handleCsvFile(e.dataTransfer.files[0]); });
  $('#clearCacheBtn').onclick = async () => { await cacheClear(); localStorage.removeItem('cae-asset'); alertBar('Caché de velas borrada. La próxima ejecución descargará de nuevo.', 'warn'); refreshCacheInfo(); };
  refreshCacheInfo();
  $('#resetBtn').onclick = () => { state.settings = defaultSettings(); saveSettings(); fillSettingsForm(); };
  $('#applyBtn').onclick = () => { readSettingsForm(); openDrawer(false); run(); };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { openDrawer(false); openCsvModal(false); } });

  run();
}

async function refreshCacheInfo() {
  try {
    const i = await cacheInfo();
    $('#cacheInfo').textContent = `Caché: ${i.entries} series guardadas (${i.backend}) · v${APP_VERSION}`;
  } catch { /* nada */ }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
