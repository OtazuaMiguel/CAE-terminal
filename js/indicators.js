// ═════════════════════════════════════════════════════════════════════════════
// Primitivas numéricas con la semántica EXACTA de Pine Script v5
// y con la misma aritmética en coma flotante que la referencia en Python.
//
// · Las series son Float64Array; un valor ausente (na de Pine) es NaN.
// · Las sumas móviles usan una suma EXACTAMENTE REDONDEADA (port del math.fsum de
//   CPython, algoritmo de Shewchuk): el resultado no depende del orden y coincide
//   bit a bit con la referencia Python (dev/referencia-python/engine.py).
// · La semilla de ta.rma / ta.ema es la media de los n primeros valores, sumados
//   con el mismo algoritmo por parejas que numpy (np.mean).
// Nada de esto mira hacia delante: el valor de la barra i solo usa datos ≤ i.
// ═════════════════════════════════════════════════════════════════════════════

export const isNum = (x) => x === x;              // falso solo para NaN

export function nan(n) {
  const a = new Float64Array(n);
  a.fill(NaN);
  return a;
}

/** nz(x, v): sustituye NaN por v. */
export function nz(x, v = 0) {
  const out = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = x[i] === x[i] ? x[i] : v;
  return out;
}

/** x[k] de Pine (valor de hace k barras). */
export function shift(x, k = 1) {
  const n = x.length;
  const out = nan(n);
  if (k === 0) { out.set(x); return out; }
  for (let i = k; i < n; i++) out[i] = x[i - k];
  return out;
}

// ── Sumas ────────────────────────────────────────────────────────────────────

/** Suma por parejas de numpy (pairwise_sum_DOUBLE, bloque 128, 8 acumuladores). */
export function pairwiseSum(a, start = 0, n = a.length - start) {
  if (n < 8) {
    let res = 0.0;
    for (let i = 0; i < n; i++) res += a[start + i];
    return res;
  } else if (n <= 128) {
    const r0 = [a[start], a[start + 1], a[start + 2], a[start + 3], a[start + 4], a[start + 5], a[start + 6], a[start + 7]];
    let i;
    const lim = n - (n % 8);
    for (i = 8; i < lim; i += 8) {
      r0[0] += a[start + i]; r0[1] += a[start + i + 1]; r0[2] += a[start + i + 2]; r0[3] += a[start + i + 3];
      r0[4] += a[start + i + 4]; r0[5] += a[start + i + 5]; r0[6] += a[start + i + 6]; r0[7] += a[start + i + 7];
    }
    let res = ((r0[0] + r0[1]) + (r0[2] + r0[3])) + ((r0[4] + r0[5]) + (r0[6] + r0[7]));
    for (; i < n; i++) res += a[start + i];
    return res;
  }
  let n2 = Math.floor(n / 2);
  n2 -= n2 % 8;
  return pairwiseSum(a, start, n2) + pairwiseSum(a, start + n2, n - n2);
}

/** np.mean de un tramo contiguo. */
export function npMean(a, start = 0, n = a.length - start) {
  return pairwiseSum(a, start, n) / n;
}

/**
 * math.fsum de CPython (Shewchuk + corrección de redondeo a par): suma exactamente
 * redondeada de a[start .. start+n-1]. Devuelve NaN si algún sumando es NaN.
 */
export function fsum(a, start = 0, n = a.length - start) {
  const p = [];
  let special = 0.0;
  let infSum = 0.0;
  for (let k = 0; k < n; k++) {
    let x = a[start + k];
    const xsave = x;
    let i = 0;
    for (let j = 0; j < p.length; j++) {
      let y = p[j];
      if (Math.abs(x) < Math.abs(y)) { const t = x; x = y; y = t; }
      const hi = x + y;
      const yr = hi - x;
      const lo = y - yr;
      if (lo !== 0.0) p[i++] = lo;
      x = hi;
    }
    p.length = i;
    if (x !== 0.0) {
      if (!Number.isFinite(x)) {
        if (Number.isFinite(xsave)) return xsave > 0 ? Infinity : -Infinity; // desbordamiento intermedio
        if (!Number.isNaN(xsave)) infSum += xsave;
        special += xsave;
        p.length = 0;
      } else {
        p.push(x);
      }
    }
  }
  if (special !== 0.0 || Number.isNaN(special)) {
    return Number.isNaN(infSum) ? NaN : special;
  }
  let hi = 0.0;
  let m = p.length;
  if (m > 0) {
    hi = p[--m];
    let lo = 0.0;
    while (m > 0) {
      const x = hi;
      const y = p[--m];
      hi = x + y;
      const yr = hi - x;
      lo = y - yr;
      if (lo !== 0.0) break;
    }
    if (m > 0 && ((lo < 0.0 && p[m - 1] < 0.0) || (lo > 0.0 && p[m - 1] > 0.0))) {
      const y = lo * 2.0;
      const x = hi + y;
      const yr = x - hi;
      if (y === yr) hi = x;
    }
  }
  return hi;
}

export function fsumArray(arr) { return fsum(arr, 0, arr.length); }

// ── Medias ───────────────────────────────────────────────────────────────────

/** Media recursiva sembrada con la SMA de los n primeros valores válidos (ta.rma / ta.ema). */
function recursiveMa(x, n, alpha) {
  const len = x.length;
  const out = nan(len);
  // Primer tramo de n valores consecutivos válidos
  let run = 0;
  let seedEnd = -1;
  let firstValid = -1;
  let validCount = 0;
  for (let i = 0; i < len; i++) if (isNum(x[i])) { validCount++; if (firstValid < 0) firstValid = i; }
  if (validCount < n) return out;
  // Si la ventana desde el primer válido no tiene huecos, la semilla está ahí
  let clean = true;
  for (let i = firstValid; i < firstValid + n; i++) if (!isNum(x[i])) { clean = false; break; }
  if (clean) {
    seedEnd = firstValid + n - 1;
  } else {
    for (let i = 0; i < len; i++) {
      run = isNum(x[i]) ? run + 1 : 0;
      if (run === n) { seedEnd = i; break; }
    }
    if (seedEnd < 0) return out;
  }
  let prev = npMean(x, seedEnd - n + 1, n);
  out[seedEnd] = prev;
  const b = 1.0 - alpha;
  for (let i = seedEnd + 1; i < len; i++) {
    const xi = x[i];
    if (xi === xi) prev = alpha * xi + b * prev;
    out[i] = prev;
  }
  return out;
}

export const rma = (x, n) => recursiveMa(x, n, 1.0 / n);
export const ema = (x, n) => recursiveMa(x, n, 2.0 / (n + 1));

/** Suma móvil exactamente redondeada. Ventanas con NaN → NaN. */
export function rollingSum(x, n) {
  const len = x.length;
  const out = nan(len);
  if (len < n) return out;
  let nanCount = 0;
  for (let i = 0; i < n - 1; i++) if (!isNum(x[i])) nanCount++;
  for (let i = n - 1; i < len; i++) {
    if (!isNum(x[i])) nanCount++;
    if (i - n >= 0 && !isNum(x[i - n])) nanCount--;
    out[i] = nanCount > 0 ? NaN : fsum(x, i - n + 1, n);
  }
  return out;
}

export function sma(x, n) {
  const s = rollingSum(x, n);
  for (let i = 0; i < s.length; i++) s[i] = s[i] / n;
  return s;
}

/** ta.stdev de Pine: desviación típica POBLACIONAL, en dos pasadas. */
export function stdev(x, n) {
  const len = x.length;
  const out = nan(len);
  if (len < n) return out;
  const sum = rollingSum(x, n);
  const dev2 = new Float64Array(n);
  for (let i = n - 1; i < len; i++) {
    const mean = sum[i] / n;
    if (!isNum(mean)) continue;
    for (let j = 0; j < n; j++) { const d = x[i - n + 1 + j] - mean; dev2[j] = d * d; }
    out[i] = Math.sqrt(fsum(dev2, 0, n) / n);
  }
  return out;
}

/** Mínimo / máximo móvil (ta.lowest / ta.highest). NaN en la ventana → NaN. */
function rollingExt(x, n, isMax) {
  const len = x.length;
  const out = nan(len);
  if (len < n) return out;
  // Cola monótona: O(n)
  const dq = new Int32Array(len);
  let head = 0, tail = 0;
  let lastNan = -1;
  for (let i = 0; i < len; i++) {
    const v = x[i];
    if (!isNum(v)) { lastNan = i; head = tail = 0; }
    else {
      while (tail > head && (isMax ? x[dq[tail - 1]] <= v : x[dq[tail - 1]] >= v)) tail--;
      dq[tail++] = i;
      while (dq[head] <= i - n) head++;
    }
    if (i >= n - 1) out[i] = lastNan > i - n ? NaN : x[dq[head]];
  }
  return out;
}
export const lowest = (x, n) => rollingExt(x, n, false);
export const highest = (x, n) => rollingExt(x, n, true);

// ── Volatilidad y tendencia ──────────────────────────────────────────────────

export function trueRange(h, l, c, handleNa = true) {
  const n = c.length;
  const tr = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const pc = c[i - 1];
    tr[i] = Math.max(h[i] - l[i], Math.max(Math.abs(h[i] - pc), Math.abs(l[i] - pc)));
  }
  if (n) tr[0] = handleNa ? h[0] - l[0] : NaN;
  return tr;
}

export const atr = (h, l, c, n) => rma(trueRange(h, l, c, true), n);

function ffill(x) {
  let last = NaN;
  for (let i = 0; i < x.length; i++) { if (isNum(x[i])) last = x[i]; else x[i] = last; }
  return x;
}

/** ta.dmi de Pine → { plus, minus, adx } */
export function dmi(h, l, c, diLen, adxSmooth) {
  const n = c.length;
  const plusDm = nan(n);
  const minusDm = nan(n);
  for (let i = 1; i < n; i++) {
    const up = h[i] - h[i - 1];
    const down = l[i - 1] - l[i];
    plusDm[i] = up > down && up > 0 ? up : 0.0;
    minusDm[i] = down > up && down > 0 ? down : 0.0;
  }
  const trur = rma(trueRange(h, l, c, false), diLen);
  const rp = rma(plusDm, diLen);
  const rm = rma(minusDm, diLen);
  const plus = new Float64Array(n);
  const minus = new Float64Array(n);
  for (let i = 0; i < n; i++) { plus[i] = 100 * rp[i] / trur[i]; minus[i] = 100 * rm[i] / trur[i]; }
  ffill(plus); ffill(minus);                         // fixnan
  const dx = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = plus[i] + minus[i];
    dx[i] = Math.abs(plus[i] - minus[i]) / (s === 0 ? 1.0 : s);
  }
  const r = rma(dx, adxSmooth);
  const adx = new Float64Array(n);
  for (let i = 0; i < n; i++) adx[i] = 100 * r[i];
  return { plus, minus, adx };
}

/** ta.percentrank: % de los n valores ANTERIORES que son ≤ que el actual. */
export function percentrank(x, n) {
  const len = x.length;
  const out = nan(len);
  for (let i = n; i < len; i++) {
    const cur = x[i];
    if (!isNum(cur)) continue;
    let cnt = 0;
    let bad = false;
    for (let j = i - n; j < i; j++) {
      const v = x[j];
      if (!isNum(v)) { bad = true; break; }
      if (v <= cur) cnt++;
    }
    out[i] = bad ? NaN : cnt / n * 100.0;
  }
  return out;
}

/** ta.pivothigh / ta.pivotlow: el valor aparece en la barra de CONFIRMACIÓN (right barras después). */
export function pivots(h, l, left, right) {
  const n = h.length;
  const ph = nan(n);
  const pl = nan(n);
  const win = left + right + 1;
  for (let e = win - 1; e < n; e++) {
    const c = e - right;
    const ch = h[c];
    const cl = l[c];
    let lmaxH = -Infinity, rmaxH = -Infinity, lminL = Infinity, rminL = Infinity;
    for (let j = c - left; j < c; j++) { if (h[j] > lmaxH) lmaxH = h[j]; if (l[j] < lminL) lminL = l[j]; }
    for (let j = c + 1; j <= e; j++) { if (h[j] > rmaxH) rmaxH = h[j]; if (l[j] < rminL) rminL = l[j]; }
    if (ch > lmaxH && ch >= rmaxH) ph[e] = ch;
    if (cl < lminL && cl <= rminL) pl[e] = cl;
  }
  return { ph, pl };
}

/** ta.barssince(cond) <= k  ≡  cond verdadero en alguna de las últimas k+1 barras. */
export function anyLast(cond, k) {
  const n = cond.length;
  const out = new Uint8Array(n);
  let last = -Infinity;
  for (let i = 0; i < n; i++) {
    if (cond[i]) last = i;
    out[i] = i - last <= k ? 1 : 0;
  }
  return out;
}

export const clamp01 = (x) => (x === x ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0);
export const pineRound = (x) => Math.floor(x + 0.5);

/** Mediana con la semántica de np.nanmedian. */
export function nanMedian(arr) {
  const v = Array.from(arr).filter(isNum).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// ── Temporalidad superior sin repintado ──────────────────────────────────────

const DAY = 86400;

/** Clave del periodo HTF (segundos Unix del inicio del periodo, UTC). */
export function periodKey(t, htf) {
  if (htf === '4H') return t - (((t % 14400) + 14400) % 14400);
  const d = Math.floor(t / DAY);
  if (htf === '1D') return d * DAY;
  if (htf === '1W') {
    const weekday = (((d + 3) % 7) + 7) % 7;          // lunes = 0 (1970-01-01 fue jueves)
    return (d - weekday) * DAY;
  }
  if (htf === '1M') {
    const dt = new Date(t * 1000);
    return Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), 1) / 1000;
  }
  throw new Error('HTF no soportada: ' + htf);
}

/**
 * Equivale a request.security(tf, [close[1], ema[1], ema[2]], lookahead_on):
 * en cada vela devuelve datos de la última vela HTF COMPLETADA.
 */
export function htfValues(times, close, htf, length) {
  const n = close.length;
  const keys = new Float64Array(n);
  for (let i = 0; i < n; i++) keys[i] = periodKey(times[i], htf);
  // Agrupación (pandas groupby ordena por clave; aquí las velas ya están ordenadas)
  const order = Array.from(keys.keys()).sort((a, b) => keys[a] - keys[b] || a - b);
  const grpKeys = [];
  const grpClose = [];
  for (const i of order) {
    if (!grpKeys.length || grpKeys[grpKeys.length - 1] !== keys[i]) { grpKeys.push(keys[i]); grpClose.push(close[i]); }
    else if (isNum(close[i])) grpClose[grpClose.length - 1] = close[i];
  }
  const gc = Float64Array.from(grpClose);
  const e = ema(gc, length);
  const c1 = shift(gc, 1), e1 = shift(e, 1), e2 = shift(e, 2);
  const pos = new Map(grpKeys.map((k, j) => [k, j]));
  const hClose = new Float64Array(n), hEma = new Float64Array(n), hEmaPrev = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const j = pos.get(keys[i]);
    hClose[i] = c1[j]; hEma[i] = e1[j]; hEmaPrev[i] = e2[j];
  }
  return { hClose, hEma, hEmaPrev };
}
