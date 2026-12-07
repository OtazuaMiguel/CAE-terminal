// Utilidades de velas sin red: estructura columnar, datos demo, remuestreo y lectura de CSV.
// Formato interno: { t, o, h, l, c, v } con Float64Array; t = segundos Unix UTC del INICIO de la vela.

export function emptyCandles(n = 0) {
  return { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) };
}

/** Construye velas columnares desde filas [t,o,h,l,c,v]: ordena, elimina duplicados (gana la última). */
export function fromRows(rows) {
  rows.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const r of rows) {
    if (out.length && out[out.length - 1][0] === r[0]) out[out.length - 1] = r;
    else out.push(r);
  }
  const d = emptyCandles(out.length);
  out.forEach((r, i) => { d.t[i] = r[0]; d.o[i] = r[1]; d.h[i] = r[2]; d.l[i] = r[3]; d.c[i] = r[4]; d.v[i] = r[5]; });
  return d;
}

export function toRows(d) {
  const rows = new Array(d.t.length);
  for (let i = 0; i < d.t.length; i++) rows[i] = [d.t[i], d.o[i], d.h[i], d.l[i], d.c[i], d.v[i]];
  return rows;
}

export function sliceCandles(d, from, to = d.t.length) {
  const o = {};
  for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) o[k] = d[k].slice(from, to);
  return o;
}

/** Une dos conjuntos de velas (las de `b` sustituyen a las de `a` en la misma hora). */
export function mergeCandles(a, b) {
  if (!a || !a.t.length) return b;
  if (!b || !b.t.length) return a;
  return fromRows(toRows(a).concat(toRows(b)));
}

/** Decodifica js/demo-data.js (enteros base 36, precios en centésimas). */
export function decodeDemo(raw) {
  const dec = (s) => s.split(',').map((x) => parseInt(x, 36));
  const dc = dec(raw.c), dO = dec(raw.o), dH = dec(raw.h), dL = dec(raw.l), V = dec(raw.v);
  const n = raw.n;
  const d = emptyCandles(n);
  let C = 0;
  for (let i = 0; i < n; i++) {
    C += dc[i];
    d.t[i] = raw.t0 + raw.step * i;
    d.c[i] = C / 100;
    d.o[i] = (C + dO[i]) / 100;
    d.h[i] = (C + dH[i]) / 100;
    d.l[i] = (C + dL[i]) / 100;
    d.v[i] = V[i];
  }
  return d;
}

/** Mediana de los saltos entre velas (segundos). */
export function medianStep(t) {
  if (t.length < 3) return NaN;
  const diffs = [];
  for (let i = 1; i < t.length; i++) diffs.push(t[i] - t[i - 1]);
  diffs.sort((a, b) => a - b);
  return diffs[diffs.length >> 1];
}

/**
 * Agrupa en velas de `sec` segundos alineadas a la época Unix UTC (como pandas
 * resample(origin='epoch')): apertura = primera, máximo, mínimo, cierre = último, volumen = suma.
 * Con dropPartialLast, descarta el último grupo si aún no está completo (vela abierta).
 */
export function resample(d, sec, { srcStep = null, dropPartialLast = false } = {}) {
  const n = d.t.length;
  const out = [];
  let cur = null;
  for (let i = 0; i < n; i++) {
    const key = d.t[i] - (((d.t[i] % sec) + sec) % sec);
    if (!cur || cur[0] !== key) {
      cur = [key, d.o[i], d.h[i], d.l[i], d.c[i], d.v[i], d.t[i]];
      out.push(cur);
    } else {
      if (d.h[i] > cur[2]) cur[2] = d.h[i];
      if (d.l[i] < cur[3]) cur[3] = d.l[i];
      cur[4] = d.c[i];
      cur[5] += d.v[i];
      cur[6] = d.t[i];
    }
  }
  if (dropPartialLast && out.length && srcStep) {
    const last = out[out.length - 1];
    if (last[6] + srcStep < last[0] + sec) out.pop();
  }
  return fromRows(out.map((r) => r.slice(0, 6)));
}

// ── CSV ──────────────────────────────────────────────────────────────────────

const ALIASES = {
  time: ['time', 'timestamp', 'datetime', 'date', 'fecha', 'fecha/hora', 'fechahora', 'open time', 'opentime', 'unix', 'gmt time', 'local time', '<date>', 'data', 'datum'],
  clock: ['hora', 'clock', '<time>', 'hour', 'time_of_day'],
  open: ['open', 'apertura', 'abrir', '<open>', 'o', 'ouverture', 'eröffnung'],
  high: ['high', 'máximo', 'maximo', 'max', 'máx', 'máx.', 'alto', '<high>', 'h', 'haut', 'hoch'],
  low: ['low', 'mínimo', 'minimo', 'min', 'mín', 'mín.', 'bajo', '<low>', 'l', 'bas', 'tief'],
  close: ['close', 'cierre', 'último', 'ultimo', 'price', 'precio', 'last', '<close>', 'c', 'clôture', 'schluss'],
  adj: ['adj close', 'adj_close', 'adjclose', 'cierre ajustado'],
  volume: ['volume', 'volumen', 'vol', 'vol.', '<vol>', '<tickvol>', 'tickvol', 'tick volume', 'v', '<volume>', 'volumen (k)'],
};

function detectDelimiter(lines) {
  const cands = [',', ';', '\t', '|'];
  let best = ',', bestScore = -1;
  for (const c of cands) {
    const counts = lines.slice(0, 20).map((l) => l.split(c).length - 1);
    const min = Math.min(...counts);
    if (min > 0 && min >= bestScore) {
      const consistent = counts.every((x) => x === counts[0]);
      const score = min + (consistent ? 100 : 0);
      if (score > bestScore) { bestScore = score; best = c; }
    }
  }
  return best;
}

function parseNumber(s, decimalComma) {
  if (s === undefined || s === null) return NaN;
  let x = String(s).trim().replace(/^"|"$/g, '').replace(/\s/g, '');
  if (!x || x === '-' || x.toLowerCase() === 'null' || x.toLowerCase() === 'nan') return NaN;
  let mult = 1;
  const suf = x.slice(-1).toUpperCase();
  if (suf === 'K' || suf === 'M' || suf === 'B') { mult = suf === 'K' ? 1e3 : suf === 'M' ? 1e6 : 1e9; x = x.slice(0, -1); }
  if (decimalComma) x = x.replace(/\./g, '').replace(',', '.');
  else x = x.replace(/,/g, '');
  const v = Number(x);
  return Number.isFinite(v) ? v * mult : NaN;
}

/**
 * Interpreta una fecha/hora como UTC. Admite: segundos o milisegundos Unix, ISO 8601
 * (con o sin zona), "AAAA-MM-DD HH:MM[:SS]", "AAAA.MM.DD" (MetaTrader), "DD/MM/AAAA [HH:MM]"
 * y "MM/DD/AAAA" (si el día es > 12 se detecta solo; si es ambiguo, se usa `dayFirst`).
 */
export function parseTime(s, dayFirst = true) {
  let x = String(s).trim().replace(/^"|"$/g, '');
  if (!x) return NaN;
  if (/^\d{9,13}(\.\d+)?$/.test(x)) {
    const v = Number(x);
    return v > 1e11 ? Math.floor(v / 1000) : Math.floor(v);   // ms → s
  }
  // AAAA-MM-DD / AAAA.MM.DD / AAAA/MM/DD [T| ]HH:MM[:SS][.mmm][Z|±HH:MM]
  let m = x.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})?$/i);
  if (m) {
    let t = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) / 1000;
    if (m[7] && /^[+-]/.test(m[7])) {
      const sign = m[7][0] === '-' ? -1 : 1;
      const hh = +m[7].slice(1, 3), mm = +m[7].replace(':', '').slice(3, 5);
      t -= sign * (hh * 3600 + mm * 60);
    }
    return t;
  }
  // DD/MM/AAAA o MM/DD/AAAA [HH:MM[:SS]]
  m = x.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{2,4})(?:[T\s,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    let a = +m[1], b = +m[2], y = +m[3];
    if (y < 100) y += 2000;
    let day, mon;
    if (a > 12) { day = a; mon = b; } else if (b > 12) { day = b; mon = a; } else if (dayFirst) { day = a; mon = b; } else { day = b; mon = a; }
    return Date.UTC(y, mon - 1, day, +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) / 1000;
  }
  const v = Date.parse(x);
  return Number.isFinite(v) ? Math.floor(v / 1000) : NaN;
}

/** Busca la columna por alias; devuelve -1 si no está. */
function findCol(header, names) {
  for (const nm of names) {
    const i = header.indexOf(nm);
    if (i >= 0) return i;
  }
  return -1;
}

/**
 * Lee un CSV OHLCV estándar (Yahoo, Binance, TradingView, MetaTrader, investing.com…).
 * Devuelve { data, warnings, step } con las velas ordenadas, sin duplicados.
 */
export function parseCSV(text) {
  const warnings = [];
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim().length);
  if (lines.length < 3) throw new Error('El CSV está vacío o tiene menos de 3 filas.');
  const delim = detectDelimiter(lines);
  const split = (l) => l.split(delim).map((s) => s.trim().replace(/^"|"$/g, ''));
  let header = split(lines[0]).map((s) => s.toLowerCase());
  let start = 1;
  const firstIsData = header.filter((s) => /^[-+]?\d+([.,]\d+)?$/.test(s)).length >= 3;
  if (firstIsData) {
    // Sin cabecera: [fecha, (hora), apertura, máximo, mínimo, cierre, (volumen)]
    const n = header.length;
    const hasClock = /^\d{1,2}:\d{2}/.test(header[1] || '');
    header = hasClock ? ['time', 'hora', 'open', 'high', 'low', 'close', 'volume'].slice(0, n) : ['time', 'open', 'high', 'low', 'close', 'volume'].slice(0, n);
    start = 0;
    warnings.push('El CSV no tiene cabecera: se asume el orden fecha, apertura, máximo, mínimo, cierre, volumen.');
  }
  const iT = findCol(header, ALIASES.time);
  const iClock = findCol(header, ALIASES.clock);
  const iO = findCol(header, ALIASES.open), iH = findCol(header, ALIASES.high), iL = findCol(header, ALIASES.low);
  let iC = findCol(header, ALIASES.close);
  if (iC < 0) iC = findCol(header, ALIASES.adj);
  const iV = findCol(header, ALIASES.volume);
  const missing = [['fecha', iT], ['apertura', iO], ['máximo', iH], ['mínimo', iL], ['cierre', iC]].filter(([, i]) => i < 0).map(([k]) => k);
  if (missing.length) throw new Error(`No encuentro las columnas: ${missing.join(', ')}. Cabecera leída: ${header.join(' | ')}`);
  if (iV < 0) warnings.push('El CSV no tiene volumen: el pilar de Volumen se excluirá y la puntuación se renormaliza.');

  // ¿Coma decimal? (típico de Excel en español con separador ';')
  const sample = lines.slice(start, start + 50).map(split);
  const decimalComma = delim !== ',' && sample.some((r) => /^-?[\d.]*\d,\d+$/.test(r[iC] || ''));
  // ¿Día primero? Si algún primer componente > 12 → DD/MM; si algún segundo > 12 → MM/DD
  let dayFirst = true;
  for (const r of sample) {
    const m = String(r[iT] || '').match(/^(\d{1,2})[-./](\d{1,2})[-./]\d{2,4}/);
    if (m && +m[2] > 12) { dayFirst = false; break; }
    if (m && +m[1] > 12) { dayFirst = true; break; }
  }

  const rows = [];
  let bad = 0, fixed = 0;
  for (let k = start; k < lines.length; k++) {
    const r = split(lines[k]);
    const ts = parseTime(iClock >= 0 ? `${r[iT]} ${r[iClock]}` : r[iT], dayFirst);
    let o = parseNumber(r[iO], decimalComma), h = parseNumber(r[iH], decimalComma);
    let l = parseNumber(r[iL], decimalComma);
    const c = parseNumber(r[iC], decimalComma);
    const v = iV >= 0 ? parseNumber(r[iV], decimalComma) : 0;
    if (!Number.isFinite(ts) || !Number.isFinite(c) || c <= 0) { bad++; continue; }
    if (!Number.isFinite(o)) o = c;
    if (!Number.isFinite(h)) h = Math.max(o, c);
    if (!Number.isFinite(l)) l = Math.min(o, c);
    const hh = Math.max(h, o, c), ll = Math.min(l, o, c);
    if (hh !== h || ll !== l) fixed++;
    rows.push([ts, o, hh, ll, c, Number.isFinite(v) && v > 0 ? v : 0]);
  }
  if (bad) warnings.push(`${bad} filas ignoradas por fecha o precio no válidos.`);
  if (fixed) warnings.push(`${fixed} velas con máximo/mínimo incoherentes se han corregido.`);
  if (rows.length < 50) throw new Error(`Solo se han leído ${rows.length} velas válidas.`);
  const data = fromRows(rows);
  if (data.t.length < rows.length) warnings.push(`${rows.length - data.t.length} velas duplicadas eliminadas.`);
  return { data, warnings, step: medianStep(data.t) };
}

/** Adapta velas de cualquier intervalo a la temporalidad pedida (solo hacia arriba). */
export function adaptToTimeframe(data, step, tfSec, tfLabel) {
  const warnings = [];
  if (!Number.isFinite(step)) throw new Error('No se pudo deducir el intervalo de las velas.');
  if (step > tfSec * 1.01) {
    throw new Error(`Las velas del archivo son de ${fmtStep(step)} y has elegido ${tfLabel}. Elige una temporalidad igual o mayor que la del archivo.`);
  }
  if (step < tfSec * 0.99) {
    warnings.push(`Velas de ${fmtStep(step)} agrupadas en ${tfLabel} (UTC).`);
    return { data: resample(data, tfSec, { srcStep: step, dropPartialLast: true }), warnings };
  }
  // Alinea las diarias a medianoche UTC (algunas fuentes ponen 23:00 o 22:00 UTC)
  if (tfSec === 86400 && data.t.some((t) => t % 86400 !== 0)) {
    const shifted = { ...data, t: data.t.map((t) => Math.floor((t + 4 * 3600) / 86400) * 86400) };
    return { data: fromRows(toRows(shifted)), warnings };
  }
  return { data, warnings };
}

export function fmtStep(s) {
  if (s % 86400 === 0) return s === 86400 ? '1 día' : `${s / 86400} días`;
  if (s % 3600 === 0) return s === 3600 ? '1 hora' : `${s / 3600} horas`;
  if (s % 60 === 0) return `${s / 60} minutos`;
  return `${s} s`;
}
