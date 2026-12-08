// ═════════════════════════════════════════════════════════════════════════════
// Escáner multi-activo: aplica el motor CAE (mismo código, sin repintado) a una lista de
// seguimiento y resume el estado de la ÚLTIMA VELA CERRADA de cada activo.
// Lo usan la pestaña «Escáner» y el ejecutor de Trading 212 (mismo análisis = mismas señales).
// ═════════════════════════════════════════════════════════════════════════════
import { ASSETS_BY_KEY, COST_PROFILES, TIMEFRAMES, customAsset } from './config.js';
import { computeSignals, simulate, makeParams, isInvest, REGIME_TEXT } from './engine.js';
import { getOhlcv } from './data.js';
import { committeeSnapshot, decide, isCommittee } from './strategies.js';

export const DEFAULT_WATCHLIST = 'BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT, XRPUSDT, EURUSD, GBPUSD, USDJPY, GOLD, SPX, NDX, SPY, QQQ, AAPL, MSFT, NVDA, AMZN, GOOGL, META, TSLA';

// Historia suficiente para los indicadores (≥ 300 velas, percentil de ATR de 144, EMA HTF de 21)
export const SCAN_YEARS = { '1H': 0.4, '4H': 1.5, '1D': 4 };

/** "AAPL" · "BTCUSDT" · "binance:SOLUSDT" · "SAN.MC" → activo del catálogo o personalizado */
export function resolveAsset(token) {
  const t = String(token || '').trim();
  if (!t) return null;
  const up = t.toUpperCase();
  if (ASSETS_BY_KEY[up] && up !== 'DEMO') return ASSETS_BY_KEY[up];
  if (up === 'DEMO') return ASSETS_BY_KEY.DEMO;
  const a = customAsset(t);
  return { ...a, key: a.source === 'binance' ? `binance:${a.symbol}` : a.symbol };
}

export function parseWatchlist(text) {
  const seen = new Set();
  const out = [];
  for (const tok of String(text || '').split(/[\s,;]+/)) {
    if (!tok) continue;
    try {
      const a = resolveAsset(tok);
      if (a && !seen.has(a.key)) { seen.add(a.key); out.push(a); }
    } catch { /* token no válido: se ignora */ }
  }
  return out;
}

export function costsFor(asset, p) {
  const prof0 = COST_PROFILES[asset.cls] || COST_PROFILES.stock;
  const prof = isInvest(p) ? { ...prof0, commission_pct: COST_PROFILES.t212_invest.commission_pct } : prof0;
  return {
    comm: p.commission_pct === null ? prof.commission_pct : p.commission_pct,
    slip: p.slippage_pct === null ? prof.slippage_pct : p.slippage_pct,
  };
}

/** Analiza unas velas ya cargadas y resume la última vela cerrada. */
export function analyzeLight(data, asset, tf, params) {
  const p = makeParams(params);
  const htf = TIMEFRAMES[tf].htf;
  const S0 = computeSignals(data, p, htf);
  const { E, Sd: S } = decide(data, S0, p, params);
  const { comm, slip } = costsFor(asset, p);
  const sim = simulate(data, S, p, comm, slip);
  const n = data.c.length;
  const i = n - 1;
  const lastT = data.t[i];
  const entryEv = sim.events.length && sim.events[sim.events.length - 1];
  const entryNow = sim.open_trade && sim.open_trade.entry_bar === i ? sim.open_trade : null;
  const reg = S.regime[i];
  const sl = S.score_long[i], ss = S.score_short[i];
  const tl = S.thr_long[i], ts = S.thr_short[i];
  const hs = S.htf_state[i];
  const htfOn = S.htf_active && p.htf_mode !== 'Solo puntuación';
  const gateL = !htfOn || (p.htf_mode === 'Obligatoria (alineada)' ? hs === 1 : hs !== -1);
  const gateS = !htfOn || (p.htf_mode === 'Obligatoria (alineada)' ? hs === -1 : hs !== 1);
  const canL = p.direction !== 'Solo cortos';
  const canS = p.direction !== 'Solo largos' && !isInvest(p);
  const tradeable = reg === 1 || reg === -1 || reg === 0;
  const armedL = canL && tradeable && reg !== -1 && gateL && sl >= tl - 10;
  const armedS = canS && tradeable && reg !== 1 && gateS && ss >= ts - 10;
  const snap = committeeSnapshot(E, S0, i);
  const comMode = isCommittee(E.e);
  const watchL = comMode && canL && tradeable && snap.n_long >= 1 && snap.n_short === 0;
  const watchS = comMode && canS && tradeable && snap.n_short >= 1 && snap.n_long === 0;
  let status, rank;
  if (entryNow) { status = entryNow.dir === 1 ? 'SEÑAL COMPRA' : 'SEÑAL VENTA'; rank = 4; }
  else if (sim.open_trade) { status = sim.open_trade.dir === 1 ? 'EN LARGO' : 'EN CORTO'; rank = 3; }
  else if (watchL || watchS) { status = watchL ? 'OBSERVACIÓN ▲' : 'OBSERVACIÓN ▼'; rank = 2; }
  else if (armedL || armedS) { status = armedL && (!armedS || sl - tl >= ss - ts) ? 'ARMADO ▲' : 'ARMADO ▼'; rank = 2; }
  else if (reg >= 2) { status = reg === 3 ? 'BLOQUEADO · vol.' : 'BLOQUEADO · trans.'; rank = 0; }
  else { status = 'NEUTRAL'; rank = 1; }
  return {
    p, S, S0, E, snap, sim, comm, slip,
    row: {
      key: asset.key, name: asset.name, cls: asset.cls, symbol: asset.symbol, tf,
      time: lastT, close: data.c[i], bars: n,
      regime: reg, regime_text: REGIME_TEXT[reg], htf_state: hs,
      score_long: sl, score_short: ss, thr_long: tl, thr_short: ts,
      best: Math.max(sl, ss), best_dir: sl - tl >= ss - ts ? 1 : -1,
      gap: Math.max(sl - tl, ss - ts),
      status, rank,
      signal: entryNow ? { dir: entryNow.dir, price: entryNow.signal_price, sl: entryNow.sl, tp1: entryNow.tp1, tp2: entryNow.tp2, tp3: entryNow.tp3, score: entryNow.score, setup: entryNow.setup } : null,
      open_trade: sim.open_trade ? { dir: sim.open_trade.dir, entry_time: sim.open_trade.entry_time, sl: sim.open_trade.current_sl, bars: sim.open_trade.bars } : null,
      last_event: entryEv ? entryEv.type : null,
      atr_pct: S.atr_pct[i],
      committee: comMode ? { n_long: snap.n_long, n_short: snap.n_short, blocked: snap.blocked,
        votes: snap.rows.map((r) => ({ name: r.name, vote: r.vote, conf: r.conf })) } : null,
    },
  };
}

/** Descarga (con caché) y analiza un activo. */
export async function scanOne(asset, tf, params, dataSettings) {
  const years = SCAN_YEARS[tf];
  const r = await getOhlcv(asset, tf, { ...dataSettings, years });
  const res = analyzeLight(r.data, asset, tf, params);
  res.row.source = r.source;
  res.data = r.data;
  return res;
}

/**
 * Escanea la lista con concurrencia limitada. onRow(row|{key,error}) se llama al terminar cada activo.
 * `abort.aborted = true` detiene el escaneo entre activos.
 */
export async function scanAll(assets, tf, params, dataSettings, { concurrency = 3, onRow = () => {}, abort = {} } = {}) {
  const rows = [];
  let next = 0;
  async function worker() {
    while (next < assets.length && !abort.aborted) {
      const a = assets[next++];
      try {
        const { row } = await scanOne(a, tf, params, dataSettings);
        rows.push(row);
        onRow(row);
      } catch (e) {
        const row = { key: a.key, name: a.name, cls: a.cls, error: String(e.message || e).split('\n')[0], rank: -1, best: -1 };
        rows.push(row);
        onRow(row);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return sortRows(rows);
}

export function sortRows(rows, by = 'best') {
  const val = (r) => (by === 'gap' ? r.gap : r.best);
  return rows.slice().sort((a, b) => (b.rank === 4) - (a.rank === 4) || (val(b) ?? -999) - (val(a) ?? -999) || b.rank - a.rank);
}
