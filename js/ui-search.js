// ═════════════════════════════════════════════════════════════════════════════
// Caja de búsqueda universal de activos (autocompletado en tiempo real, estilo TradingView).
// Sustituye al antiguo campo de «ticker personalizado». Mantiene ocultos #asset y #customTicker
// para que el resto de la aplicación (CSV, escáner, ejecutor) siga funcionando igual.
// ═════════════════════════════════════════════════════════════════════════════
import { ASSETS, ASSETS_BY_KEY, customAsset } from './config.js';
import { proxyList } from './data.js';
import { binanceSymbols, mergeResults, rankRemote, resultToAsset, searchBinanceList, searchLocal, searchYahoo } from './symbols.js';

const META_KEY = 'cae-custom-meta-v1';
let ctx = null;
const st = { items: [], active: -1, seq: 0, timer: null, open: false, via: null };

function metaStore() {
  try { return JSON.parse(localStorage.getItem(META_KEY) || '{}'); } catch { return {}; }
}
function saveMeta(ticker, asset) {
  const m = metaStore();
  m[ticker.toUpperCase()] = { name: asset.name, cls: asset.cls, market: asset.market, tfs: asset.tfs, yahoo: asset.yahoo || null, twelve: asset.twelve || null };
  const keys = Object.keys(m);
  if (keys.length > 200) delete m[keys[0]];
  try { localStorage.setItem(META_KEY, JSON.stringify(m)); } catch { /* lleno */ }
}

/** Activo personalizado a partir del ticker guardado + los datos que dio el buscador. */
export function customFromTicker(ticker) {
  const a = customAsset(ticker);
  const meta = metaStore()[String(ticker).trim().toUpperCase()];
  if (!meta) return a;
  return { ...a, name: meta.name || a.name, cls: meta.cls || a.cls, market: meta.market, tfs: meta.tfs, yahoo: a.yahoo || meta.yahoo, twelve: meta.twelve || a.twelve };
}

/** Activo seleccionado ahora mismo (catálogo, personalizado o CSV). */
export function currentPick() {
  const key = ctx.$('#asset').value;
  if (key === 'CUSTOM') return customFromTicker(ctx.$('#customTicker').value || 'X');
  if (key === 'CSV') return ctx.state.csv ? ctx.state.csv.asset : null;
  return ASSETS_BY_KEY[key];
}

/** Selecciona por clave del catálogo o por ticker ("BBVA.MC", "binance:SOLUSDT"). */
export function setPickFromKey(key) {
  if (ASSETS_BY_KEY[key]) ctx.$('#asset').value = key;
  else { ctx.$('#asset').value = 'CUSTOM'; ctx.$('#customTicker').value = key; }
  refreshDisplay();
}

const MARKET_ICON = (m = '') => (m.startsWith('CRYPTO') ? '₿' : m === 'FOREX' ? '€$' : m === 'INDEX' ? '∑' : m === 'FUTUROS' ? '⛏' : '▤');

export function refreshDisplay() {
  if (!ctx) return;
  const { $ } = ctx;
  let a = null;
  try { a = currentPick(); } catch { a = null; }
  const inp = $('#symSearch');
  if (document.activeElement !== inp) inp.value = a ? a.name : '';
  const market = a ? (a.market || ({ crypto: 'CRYPTO', forex: 'FOREX', index: 'INDEX', commodity: 'FUTUROS', stock: 'ACCIÓN/ETF' })[a.cls] || '') : '';
  $('#symBadge').textContent = a ? `${market} · ${a.source === 'binance' ? a.symbol : a.symbol || ''}` : '';
}

function render() {
  const { $, escapeHtml } = ctx;
  const box = $('#symList');
  if (!st.open) { box.classList.add('hidden'); return; }
  const q = $('#symSearch').value.trim();
  let html = '';
  if (!q) {
    html = '<div class="sym-head">Catálogo · o escribe cualquier nombre o ticker</div>';
  } else if (!st.items.length) {
    html = `<div class="sym-empty">${st.loading ? 'Buscando…' : 'Sin resultados. Prueba con el ticker de Yahoo (p. ej. <b>SAN.MC</b>, <b>^GDAXI</b>) o <b>binance:PAR</b>.'}</div>`;
  }
  html += st.items.map((r, i) => `
    <div class="sym-item${i === st.active ? ' active' : ''}" data-i="${i}" role="option">
      <span class="sym-ico">${MARKET_ICON(r.market)}</span>
      <span class="sym-name">${escapeHtml(r.name)}</span>
      <span class="sym-mkt">${escapeHtml(r.market || '')}</span>
      <span class="sym-tk">${escapeHtml(r.symbol)}${r.tfs && r.tfs.length === 1 ? ' <i class="sym-tf">solo 1D</i>' : ''}</span>
    </div>`).join('');
  if (q && st.loading) html += '<div class="sym-foot">buscando en Yahoo Finance y Binance…</div>';
  else if (q && st.via) html += `<div class="sym-foot">resultados de Yahoo Finance vía ${escapeHtml(st.via)} · pares de Binance</div>`;
  else if (q && st.remoteFailed) html += '<div class="sym-foot warnc">Yahoo no respondió (sin proxy o Worker sin /search): solo resultados locales y de Binance.</div>';
  box.innerHTML = html;
  box.classList.remove('hidden');
  const act = box.querySelector('.sym-item.active');
  if (act) act.scrollIntoView({ block: 'nearest' });
}

function catalogItems() {
  return ASSETS.filter((a) => a.key !== 'DEMO').map((a) => ({
    symbol: a.source === 'binance' ? a.symbol : a.symbol, name: a.name, source: a.source, cls: a.cls, score: 0,
    market: ({ crypto: 'CRYPTO · Binance', forex: 'FOREX', index: 'INDEX', commodity: 'FUTUROS', stock: a.key === 'SPY' ? 'NYSE ARCA · ETF' : 'NASDAQ' })[a.cls],
  })).concat([{ symbol: 'DEMO', name: 'Demo · datos simulados (sin Internet)', source: 'demo', cls: 'crypto', market: 'PRUEBAS', score: 0 }]);
}

async function query(q) {
  const seq = ++st.seq;
  const local = searchLocal(q, 8);
  st.items = local; st.active = local.length ? 0 : -1; st.via = null; st.remoteFailed = false;
  st.loading = q.length >= 2;
  render();
  if (q.length < 2) return;
  const ds = ctx.getDataSettings();
  const [yh, bl] = await Promise.all([
    searchYahoo(q, { proxyUrl: ds.proxyUrl, proxies: proxyList(ds) }).catch(() => ({ results: [] })),
    binanceSymbols().then((l) => searchBinanceList(l, q)).catch(() => []),
  ]);
  if (seq !== st.seq) return;   // llegó una búsqueda más reciente
  st.items = mergeResults(local, rankRemote(yh.results, q), bl).slice(0, 14);
  st.active = st.items.length ? 0 : -1;
  st.via = yh.via; st.remoteFailed = !yh.via; st.loading = false;
  render();
}

function choose(r) {
  if (!r) return;
  const { $ } = ctx;
  st.open = false;
  render();
  if (r.source === 'demo') { $('#asset').value = 'DEMO'; }
  else {
    const a = resultToAsset(r);
    if (a.key !== 'CUSTOM') $('#asset').value = a.key;
    else { $('#asset').value = 'CUSTOM'; $('#customTicker').value = a.ticker; saveMeta(a.ticker, a); }
  }
  $('#symSearch').blur();
  refreshDisplay();
  ctx.onPick(currentPick());
}

export function initSearch(c) {
  ctx = c;
  const { $ } = ctx;
  const inp = $('#symSearch');
  inp.addEventListener('focus', () => {
    inp.select();
    st.open = true;
    if (!inp.value.trim() || inp.value === (currentPick() || {}).name) { inp.value = ''; st.items = catalogItems(); st.active = -1; }
    render();
  });
  inp.addEventListener('input', () => {
    const q = inp.value.trim();
    st.open = true;
    clearTimeout(st.timer);
    if (!q) { st.items = catalogItems(); st.active = -1; render(); return; }
    st.items = searchLocal(q, 8); st.active = st.items.length ? 0 : -1; render();   // instantáneo
    st.timer = setTimeout(() => query(q), 220);                                     // remoto con debounce
  });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); st.active = Math.min(st.items.length - 1, st.active + 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); st.active = Math.max(0, st.active - 1); render(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (st.items[st.active]) choose(st.items[st.active]);
      else if (inp.value.trim()) {
        const raw = inp.value.trim();
        try { customAsset(raw); $('#asset').value = 'CUSTOM'; $('#customTicker').value = raw.toUpperCase().startsWith('BINANCE:') ? raw : raw.toUpperCase(); st.open = false; render(); inp.blur(); refreshDisplay(); ctx.onPick(currentPick()); } catch { /* nada */ }
      }
    } else if (e.key === 'Escape') { st.open = false; render(); inp.blur(); }
  });
  inp.addEventListener('blur', () => setTimeout(() => { st.open = false; render(); refreshDisplay(); }, 160));
  $('#symList').addEventListener('mousedown', (e) => {
    const it = e.target.closest('.sym-item');
    if (!it) return;
    e.preventDefault();
    choose(st.items[Number(it.dataset.i)]);
  });
  // Atajo como en TradingView: escribir con el gráfico enfocado abre el buscador
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || !/[a-z0-9^]/i.test(e.key)) return;
    const t = document.activeElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (!document.querySelector('#tab-chart.active') || !document.querySelector('#drawer:not(.open)')) return;
    inp.focus();
  });
  refreshDisplay();
}
