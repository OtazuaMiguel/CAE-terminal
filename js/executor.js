// ═════════════════════════════════════════════════════════════════════════════
// Ejecutor de Trading 212 · «copy-trading» del propio modelo CAE.
//
// Idea central (ESPEJO DEL MODELO): en cada vela cerrada se vuelve a ejecutar exactamente el
// mismo motor y la misma simulación que el backtest. La operación abierta del modelo dice qué
// debería tener la cuenta (fracción viva tras TP1/TP2, stop actual, salida por trailing,
// invalidación o stop temporal) y el ejecutor ajusta la cuenta real a eso. Así la ejecución sigue
// las MISMAS reglas que el backtest, con una diferencia honesta: lo que el backtest llena
// dentro de la vela (TP a su precio) aquí se ejecuta a mercado al cierre, con deslizamiento.
//
// Protección dentro de la vela:
//   · Demo / simulación: orden STOP real en Trading 212 por la cantidad viva.
//   · Real (Live): la API solo acepta órdenes a mercado → «stop virtual»: CAE consulta el precio
//     de la posición cada ~30 s y vende a mercado si cruza el stop. SOLO funciona con la pestaña
//     abierta y el ordenador encendido. Pon además un stop manual en la app de Trading 212.
//
// Seguridad: modo semi-automático (confirmación con un clic) o piloto automático; límites de
// órdenes por día, posiciones abiertas, riesgo y tamaño; cada señal se envía UNA sola vez
// (la API no es idempotente); kill switch que cancela órdenes y detiene todo al instante.
// ═════════════════════════════════════════════════════════════════════════════
import { TIMEFRAMES } from './config.js';
import { scanOne, resolveAsset } from './scanner.js';
import { getOhlcv } from './data.js';
import { customAsset } from './config.js';
import { sizeOrder, roundStop, suggestTickers, qtyDecimals, getInstruments } from './t212.js';

const KEY = 'cae-exec-v1';
const LOG_KEY = 'cae-exec-log-v1';
const MAX_LOG = 400;
const RESCAN_MS = { '1H': 4 * 60e3, '4H': 8 * 60e3, '1D': 20 * 60e3 };

export const DEFAULT_GUARDS = {
  riskPct: 0.5,          // riesgo por operación (% del valor de la cuenta)
  maxPosPct: 20,         // tamaño máximo de una posición (% de la cuenta)
  maxOrdersDay: 4,       // nuevas entradas por día (UTC)
  maxOpen: 3,            // posiciones gestionadas por CAE abiertas a la vez
  fxManual: '',          // tipo de cambio manual (divisa cuenta por 1 de la del instrumento); vacío = automático
};

const floorTo = (x, d) => Math.floor(x * 10 ** d + 1e-9) / 10 ** d;
const dayUTC = (ms) => new Date(ms).toISOString().slice(0, 10);

export class Executor {
  constructor({ storage = globalThis.localStorage, now = () => Date.now(), scan = scanOne, onChange = () => {}, notify = () => {}, fx = null } = {}) {
    this.storage = storage;
    this.now = now;
    this.scan = scan;
    this.onChange = onChange;
    this.notify = notify;
    this.fxImpl = fx;
    this.client = null;
    this.liveArmed = false;
    this.busy = false;
    this.lastScanAt = {};
    this.fxCache = {};
    this.instruments = null;
    this.accountCcy = null;
    this.prices = {};
    const saved = storage && storage.getItem(KEY);
    this.s = {
      mode: 'manual', halted: false, watch: 'AAPL, MSFT, NVDA', tf: '1D', guards: { ...DEFAULT_GUARDS },
      managed: [], pending: [], sent: {}, lastBar: {}, map: {}, day: '', ordersToday: 0,
      ...(saved ? JSON.parse(saved) : {}),
    };
    this.s.guards = { ...DEFAULT_GUARDS, ...this.s.guards };
    const lg = storage && storage.getItem(LOG_KEY);
    this.logs = lg ? JSON.parse(lg) : [];
  }

  save() {
    if (this.storage) { this.storage.setItem(KEY, JSON.stringify(this.s)); this.storage.setItem(LOG_KEY, JSON.stringify(this.logs)); }
    this.onChange(this);
  }

  log(level, msg, extra = null) {
    const env = this.client ? this.client.env : '—';
    this.logs.push({ t: this.now(), level, env, msg, ...(extra ? { extra } : {}) });
    if (this.logs.length > MAX_LOG) this.logs.splice(0, this.logs.length - MAX_LOG);
    this.save();
  }

  setClient(client) {
    this.client = client;
    this.instruments = null;
    this.accountCcy = null;
    if (!client || client.env !== 'live') this.liveArmed = false;
    this.log('info', client ? `Conectado: ${client.kind === 'paper' ? 'simulación local' : client.env === 'live' ? 'CUENTA REAL' : 'Demo (práctica)'}` : 'Desconectado');
  }

  setMode(mode) {
    if (!['manual', 'semi', 'auto'].includes(mode)) return;
    if (mode !== 'manual' && this.s.halted) throw new Error('El kill switch está activado: pulsa «Reanudar» antes de activar la ejecución automática.');
    if (mode === 'auto' && this.client && this.client.env === 'live' && !this.liveArmed) throw new Error('Para el piloto automático en la cuenta real primero tienes que «Armar LIVE».');
    this.s.mode = mode;
    this.log('info', `Modo de ejecución: ${{ manual: 'manual', semi: 'semi-automático (confirmación)', auto: 'PILOTO AUTOMÁTICO' }[mode]}`);
  }

  armLive(confirmText) {
    if (confirmText !== 'OPERAR EN REAL') throw new Error('Escribe exactamente: OPERAR EN REAL');
    this.liveArmed = true;
    this.log('warn', 'LIVE armado para esta sesión de la pestaña (se desarma al recargar).');
  }

  // ── Datos auxiliares ────────────────────────────────────────────────────────
  async ensureMeta() {
    if (!this.client) throw new Error('Sin conexión con Trading 212.');
    if (!this.accountCcy) {
      const info = await this.client.accountInfo();
      this.accountCcy = (info && info.currencyCode) || 'EUR';
    }
    if (!this.instruments) this.instruments = await getInstruments(this.client);
  }

  tickerFor(asset) {
    const manual = this.s.map[asset.key];
    const list = this.instruments || [];
    if (manual) return list.find((x) => x.ticker === manual) || { ticker: manual, currencyCode: null, minTradeQuantity: 0.01 };
    return suggestTickers(asset, list)[0] || null;
  }

  async fxRate(acct, instr) {
    const ccy = instr === 'GBX' ? 'GBP' : instr;
    if (!ccy || ccy === acct) return 1;
    const manual = Number(String(this.s.guards.fxManual).replace(',', '.'));
    if (manual > 0) return manual;
    const k = `${ccy}${acct}`;
    const c = this.fxCache[k];
    if (c && this.now() - c.at < 3600e3) return c.v;
    let v = null;
    if (this.fxImpl) v = await this.fxImpl(acct, ccy);
    else {
      try {
        const r = await getOhlcv(customAsset(`${ccy}${acct}=X`), '1D', { ...(this.dataSettings || {}), years: 0.1 });
        v = r.data.c[r.data.c.length - 1];
      } catch {
        if (ccy === 'USD' && acct === 'EUR') {
          const r = await getOhlcv({ key: 'EURUSDT', source: 'binance', symbol: 'EURUSDT', cls: 'crypto' }, '1D', { years: 0.1 });
          v = 1 / r.data.c[r.data.c.length - 1];
        }
      }
    }
    if (!(v > 0)) throw new Error(`No se pudo obtener el cambio ${ccy}→${acct}. Escríbelo a mano en Límites → Tipo de cambio.`);
    this.fxCache[k] = { v, at: this.now() };
    return v;
  }

  // ── Plan de orden a partir de una señal del modelo ───────────────────────────
  async buildPlan(asset, tf, res, { manualSignal = null } = {}) {
    await this.ensureMeta();
    const sig = manualSignal || res.row.signal;
    if (!sig) throw new Error('No hay señal en la última vela cerrada.');
    if (sig.dir !== 1) throw new Error('Señal de VENTA en corto: Trading 212 Invest no permite cortos por API. Usa el modo de cuenta «Invest» en el backtest para ver solo lo que puedes operar.');
    const ins = this.tickerFor(asset);
    if (!ins) throw new Error(`No encuentro ${asset.symbol || asset.name} entre los instrumentos de Trading 212. Elige el ticker a mano en el ticket (forex, índices y materias primas no se pueden operar en Invest).`);
    const cash = await this.client.cash();
    const g = this.s.guards;
    const instrCcy = ins.currencyCode || this.accountCcy;
    const fx = await this.fxRate(this.accountCcy, instrCcy);
    const sizing = sizeOrder({
      entry: sig.price, stop: sig.sl, fx, instrCcy, equity: cash.total || cash.free, free: cash.free,
      riskPct: g.riskPct, maxPosPct: g.maxPosPct, minQty: ins.minTradeQuantity || 0, maxQty: ins.maxOpenQuantity || 0,
      decimals: qtyDecimals(ins.minTradeQuantity),
    });
    const tfSec = TIMEFRAMES[tf].seconds;
    return {
      id: `${this.client.env}|${asset.key}|${tf}|${res.row.time}${manualSignal ? `|manual-${this.now()}` : ''}`,
      env: this.client.env, assetKey: asset.key, name: asset.name, symbol: asset.symbol, cls: asset.cls, tf,
      signalTime: res.row.time, expiresAt: (res.row.time + 2 * tfSec) * 1000,
      dir: 1, price: sig.price, sl: sig.sl, tp1: sig.tp1, tp2: sig.tp2, tp3: sig.tp3, score: sig.score, setup: sig.setup,
      ticker: ins.ticker, instrCcy, minQty: ins.minTradeQuantity || 0, decimals: qtyDecimals(ins.minTradeQuantity),
      accountCcy: this.accountCcy, fx, qty: sizing.qty, sizing,
      params: res.p, createdAt: this.now(), manual: !!manualSignal,
    };
  }

  // ── Envío de una entrada (con todos los controles) ───────────────────────────
  /**
   * manual    = orden lanzada desde el ticket (no caduca).
   * confirmed = el usuario ha confirmado ESTA orden concreta (permite la cuenta real sin «Armar LIVE»,
   *             que solo hace falta para el piloto automático).
   */
  async execute(plan, { manual = false, confirmed = false } = {}) {
    const c = this.client;
    const g = this.s.guards;
    const fail = (msg) => { this.log('error', `Entrada NO enviada (${plan.name}): ${msg}`); throw new Error(msg); };
    if (!c) fail('sin conexión');
    if (this.s.halted) fail('kill switch activado');
    if (c.env !== plan.env) fail('el plan es de otro entorno');
    if (c.env === 'live' && !this.liveArmed && !confirmed) fail('cuenta real no armada (el piloto automático necesita «Armar LIVE»)');
    if (this.s.sent[plan.id] && !plan.manual) fail('esta señal ya se envió (protección contra duplicados)');
    if (!manual && this.now() > plan.expiresAt) fail('señal caducada (ha pasado más de una vela)');
    const today = dayUTC(this.now());
    if (this.s.day !== today) { this.s.day = today; this.s.ordersToday = 0; }
    if (this.s.ordersToday >= g.maxOrdersDay) fail(`límite de ${g.maxOrdersDay} entradas por día alcanzado`);
    const open = this.s.managed.filter((m) => m.status !== 'cerrada');
    if (open.length >= g.maxOpen) fail(`límite de ${g.maxOpen} posiciones abiertas alcanzado`);
    if (open.some((m) => m.ticker === plan.ticker && m.env === plan.env)) fail(`ya hay una posición CAE abierta en ${plan.ticker}`);
    if (!(plan.qty > 0)) fail(plan.sizing.reason || 'cantidad 0');

    // Se marca ANTES de enviar: si la respuesta se pierde, no se reenvía (la API no es idempotente)
    this.s.sent[plan.id] = this.now();
    this.s.ordersToday += 1;
    this.s.pending = this.s.pending.filter((p) => p.id !== plan.id);
    this.save();
    c.hintPrice(plan.ticker, plan.price);
    let order;
    try {
      order = await c.marketOrder(plan.ticker, plan.qty);
    } catch (e) {
      this.log('error', `Orden de COMPRA rechazada · ${plan.ticker} × ${plan.qty}: ${e.message}`);
      throw e;
    }
    this.log('order', `COMPRA a mercado enviada · ${plan.ticker} × ${plan.qty} · señal ${plan.setup} ${plan.score} pts · stop ${plan.sl.toFixed(4)} · orden #${order.id} (${order.status})`);
    const m = {
      id: plan.id, env: plan.env, assetKey: plan.assetKey, name: plan.name, symbol: plan.symbol, cls: plan.cls, tf: plan.tf,
      ticker: plan.ticker, decimals: plan.decimals, minQty: plan.minQty, signalTime: plan.signalTime, entryOrderId: order.id,
      qty0: plan.qty, qty: 0, sl: roundStop(plan.sl, 1), initSl: plan.sl, tp1: plan.tp1, tp2: plan.tp2, tp3: plan.tp3, price: plan.price,
      params: plan.params, status: 'pendiente', stopOrderId: null, virtualStop: c.env === 'live', openedAt: this.now(), history: [],
      manual: !!plan.manual,
    };
    this.s.managed.push(m);
    this.save();
    await this.confirmEntry(m);
    return m;
  }

  /** Comprueba si la compra se llenó (el mercado puede estar cerrado) y coloca el stop de protección. */
  async confirmEntry(m, positions = null) {
    const c = this.client;
    const pos = (positions || await c.positions()).find((p) => p.ticker === m.ticker);
    const held = pos ? pos.quantity : 0;
    if (held + 1e-9 < m.qty0 * 0.999) {
      if (this.now() - m.openedAt > 10 * 60e3) this.log('warn', `${m.ticker}: la compra sigue sin ejecutarse (¿mercado cerrado?). Se comprobará de nuevo.`);
      return false;
    }
    m.qty = floorTo(Math.min(held, m.qty0), m.decimals);
    m.status = 'abierta';
    m.fill = pos.averagePrice || m.price;
    this.log('order', `Compra ejecutada · ${m.ticker} × ${m.qty} a ${m.fill}`);
    await this.placeStop(m);
    this.save();
    return true;
  }

  async placeStop(m) {
    const c = this.client;
    if (m.virtualStop) { this.log('warn', `${m.ticker}: stop VIRTUAL en ${m.sl} (la cuenta real no acepta stops por API). Pon también un stop manual en la app de Trading 212.`); return; }
    try {
      const o = await c.stopOrder(m.ticker, -m.qty, m.sl);
      m.stopOrderId = o.id;
      this.log('order', `Stop de protección colocado · ${m.ticker} × ${m.qty} a ${m.sl} · orden #${o.id}`);
    } catch (e) {
      m.virtualStop = true;
      this.log('error', `No se pudo colocar el stop de ${m.ticker} (${e.message}). Pasa a stop VIRTUAL vigilado por CAE.`);
    }
  }

  async cancelStop(m) {
    if (!m.stopOrderId) return;
    try { await this.client.cancelOrder(m.stopOrderId); this.log('order', `Stop #${m.stopOrderId} cancelado (${m.ticker})`); }
    catch (e) { this.log('warn', `Cancelar stop #${m.stopOrderId}: ${e.message}`); }
    m.stopOrderId = null;
  }

  async sell(m, qty, why) {
    qty = floorTo(qty, m.decimals);
    if (!(qty > 0)) return;
    this.client.hintPrice(m.ticker, this.prices[m.ticker] || m.price);
    const o = await this.client.marketOrder(m.ticker, -qty);
    m.qty = floorTo(m.qty - qty, m.decimals);
    m.history.push({ t: this.now(), what: why, qty });
    this.log('order', `VENTA a mercado · ${m.ticker} × ${qty} · ${why} · orden #${o.id}`);
  }

  async closeManaged(m, why, held = m.qty) {
    await this.cancelStop(m);
    try {
      if (held > 0) await this.sell(m, held, why);
    } catch (e) {
      this.log('error', `No se pudo cerrar ${m.ticker}: ${e.message}`);
      return;
    }
    m.status = 'cerrada';
    m.closedReason = why;
    m.closedAt = this.now();
    this.save();
  }

  /** Ajusta la posición real a la operación abierta del modelo (mismas reglas que el backtest). */
  async mirror(m, res, held) {
    const ot = res.sim.open_trade;
    let want = null;
    if (ot && ot.entry_time === m.signalTime) want = { open: true, frac: ot.units_open / ot.units, sl: ot.current_sl };
    else {
      const ct = res.sim.trades.find((t) => t.entry_time === m.signalTime);
      if (ct) want = { open: false, reason: ct.reason };
    }
    if (!want) {
      if (m.sync !== 'desincronizada') this.log('warn', `${m.ticker}: el modelo ya no reconoce esta operación (¿datos revisados o parámetros distintos?). Gestiónala a mano.`);
      m.sync = 'desincronizada';
      return;
    }
    m.sync = 'ok';
    if (!want.open) { await this.closeManaged(m, `modelo: ${want.reason}`, held); return; }
    const target = floorTo(m.qty0 * want.frac, m.decimals);
    const newSl = roundStop(want.sl, 1);
    const needSell = held - target > Math.max(m.minQty * 0.5, 10 ** -m.decimals * 0.5);
    const needStop = Math.abs(newSl - m.sl) > 1e-9;
    if (!needSell && !needStop) return;
    await this.cancelStop(m);
    m.qty = held;
    if (needSell) await this.sell(m, held - target, want.frac < 0.5 ? 'TP2 del modelo' : 'TP1 del modelo');
    if (needStop) { this.log('info', `${m.ticker}: stop ${m.sl} → ${newSl} (${newSl >= m.price ? 'breakeven/trailing' : 'ajuste'})`); m.sl = newSl; }
    await this.placeStop(m);
  }

  // ── Ciclo periódico (lo llama la app cada ~30 s) ───────────────────────────
  async cycle({ dataSettings = {}, params = {}, force = false } = {}) {
    if (this.busy || !this.client) return;
    this.busy = true;
    this.dataSettings = dataSettings;
    try {
      const nowMs = this.now();
      const mine = this.s.managed.filter((m) => m.status !== 'cerrada' && m.env === this.client.env);
      if (this.s.halted) return;
      let positions = [];
      if (mine.length) {
        positions = await this.client.positions();
        for (const p of positions) if (p.currentPrice > 0) this.prices[p.ticker] = p.currentPrice;
      }
      // 1) Entradas pendientes de ejecución y posiciones cerradas fuera de CAE
      for (const m of mine) {
        if (m.status === 'pendiente') { await this.confirmEntry(m, positions); continue; }
        const pos = positions.find((p) => p.ticker === m.ticker);
        const held = pos ? pos.quantity : 0;
        if (held <= 1e-9) {
          m.stopOrderId = null;
          m.status = 'cerrada'; m.closedReason = 'cerrada en el bróker (stop ejecutado o cierre manual)'; m.closedAt = nowMs;
          this.log('order', `${m.ticker}: la posición ya no está en la cuenta → ${m.closedReason}`);
          continue;
        }
        // Stop virtual (cuenta real o si el stop no se pudo colocar)
        if (m.virtualStop && pos.currentPrice > 0 && pos.currentPrice <= m.sl) {
          await this.closeManaged(m, `stop virtual (precio ${pos.currentPrice} ≤ ${m.sl})`, held);
        }
      }
      // 2) Vela nueva: espejo del modelo para lo abierto y búsqueda de señales en la lista
      const jobs = new Map();
      for (const m of mine.filter((x) => x.status === 'abierta' && !x.manual)) jobs.set(`${m.assetKey}|${m.tf}|pos|${m.id}`, { assetKey: m.assetKey, symbol: m.symbol, tf: m.tf, params: m.params, managed: m });
      if (this.s.mode !== 'manual') {
        for (const tok of String(this.s.watch).split(/[\s,;]+/).filter(Boolean)) {
          let a; try { a = resolveAsset(tok); } catch { continue; }
          if (a) jobs.set(`${a.key}|${this.s.tf}|sig`, { asset: a, tf: this.s.tf, params });
        }
      }
      for (const [jk, job] of jobs) {
        const asset = job.asset || resolveAsset(job.symbol || job.assetKey);
        const tfSec = TIMEFRAMES[job.tf].seconds;
        const lb = this.s.lastBar[`${asset.key}|${job.tf}|${job.managed ? 'm' : 's'}`] || 0;
        const due = force || (nowMs / 1000 >= lb + 2 * tfSec && nowMs - (this.lastScanAt[jk] || 0) >= RESCAN_MS[job.tf]);
        if (!due) continue;
        this.lastScanAt[jk] = nowMs;
        let res;
        try { res = await this.scan(asset, job.tf, job.params, dataSettings); }
        catch (e) { this.log('error', `Datos de ${asset.name}: ${String(e.message).split('\n')[0]}`); continue; }
        const t = res.row.time;
        const key = `${asset.key}|${job.tf}|${job.managed ? 'm' : 's'}`;
        if (t <= lb && !force) continue;
        this.s.lastBar[key] = t;
        if (job.managed) {
          this.prices[job.managed.ticker] = res.row.close;
          this.client.hintPrice(job.managed.ticker, res.row.close);
          const pos = (await this.client.positions()).find((p) => p.ticker === job.managed.ticker);
          if (!pos) continue;
          await this.mirror(job.managed, res, pos.quantity);
          continue;
        }
        if (!res.row.signal) continue;
        if (res.row.signal.dir !== 1) { this.log('info', `${asset.name}: señal de VENTA ignorada (Invest = solo largos)`); continue; }
        let plan;
        try {
          if (!this.instruments) await this.ensureMeta();
          plan = await this.buildPlan(asset, job.tf, res);
        } catch (e) { this.log('warn', `${asset.name}: señal de compra no ejecutable · ${e.message}`); continue; }
        if (this.s.sent[plan.id] || this.s.pending.some((p) => p.id === plan.id)) continue;
        this.notify(`CAE · señal de COMPRA en ${asset.name}`, `${plan.setup} · ${plan.score} pts · ${plan.ticker} × ${plan.qty} · stop ${plan.sl.toFixed(4)}`);
        if (this.s.mode === 'semi') {
          this.s.pending.push(plan);
          this.log('info', `Señal pendiente de tu confirmación · ${plan.name} → ${plan.ticker} × ${plan.qty}`);
        } else if (this.s.mode === 'auto') {
          try { await this.execute(plan); } catch { /* ya registrado */ }
        }
      }
      // Señales caducadas
      const before = this.s.pending.length;
      this.s.pending = this.s.pending.filter((p) => this.now() <= p.expiresAt);
      if (this.s.pending.length !== before) this.log('info', `${before - this.s.pending.length} señal(es) pendiente(s) caducada(s) sin confirmar`);
    } catch (e) {
      this.log('error', `Ciclo de ejecución: ${e.message}`);
    } finally {
      this.busy = false;
      this.save();
    }
  }

  async confirmPending(id, { confirmed = true } = {}) {
    const plan = this.s.pending.find((p) => p.id === id);
    if (!plan) throw new Error('La señal ya no está pendiente.');
    return this.execute(plan, { confirmed });
  }
  discardPending(id) {
    this.s.pending = this.s.pending.filter((p) => p.id !== id);
    this.log('info', 'Señal pendiente descartada por el usuario');
  }

  /** KILL SWITCH: detiene todo y cancela TODAS las órdenes pendientes de la cuenta. */
  async killSwitch({ closePositions = false } = {}) {
    this.s.halted = true;
    this.s.mode = 'manual';
    this.s.pending = [];
    this.liveArmed = false;
    this.save();
    this.log('warn', `KILL SWITCH activado${closePositions ? ' (con cierre de posiciones CAE)' : ''}: ejecución automática detenida.`);
    if (!this.client) return { cancelled: 0, closed: 0 };
    let cancelled = 0, closed = 0;
    try {
      const orders = await this.client.orders();
      for (const o of orders) {
        try { await this.client.cancelOrder(o.id); cancelled++; this.log('order', `Kill switch · orden #${o.id} ${o.type} ${o.ticker} cancelada`); }
        catch (e) { this.log('error', `Kill switch · no se pudo cancelar #${o.id}: ${e.message}`); }
      }
    } catch (e) { this.log('error', `Kill switch · no se pudieron leer las órdenes: ${e.message}`); }
    for (const m of this.s.managed) if (m.status !== 'cerrada') m.stopOrderId = null;
    if (closePositions) {
      let positions = [];
      try { positions = await this.client.positions(); } catch (e) { this.log('error', `Kill switch · posiciones: ${e.message}`); }
      for (const m of this.s.managed.filter((x) => x.status !== 'cerrada' && x.env === this.client.env)) {
        const pos = positions.find((p) => p.ticker === m.ticker);
        await this.closeManaged(m, 'kill switch', pos ? pos.quantity : 0);
        if (m.status === 'cerrada') closed++;
      }
    } else if (this.s.managed.some((m) => m.status !== 'cerrada')) {
      this.log('warn', 'Las posiciones abiertas siguen en la cuenta SIN órdenes de stop. Gestiónalas en la app de Trading 212.');
    }
    this.save();
    return { cancelled, closed };
  }

  resume() {
    this.s.halted = false;
    this.log('info', 'Kill switch desactivado. El modo vuelve a «manual»: actívalo de nuevo si quieres.');
  }
}
