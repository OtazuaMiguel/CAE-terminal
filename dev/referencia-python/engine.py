"""Confluence Alpha Engine (CAE) · motor cuantitativo en Python.

Port fiel del indicador/estrategia Pine Script v5 "Confluence Alpha Engine":
  · mismas fórmulas (ta.rma de Wilder, ta.dmi, KAMA de Kaufman, ta.percentrank,
    ta.pivothigh/low, ta.stdev poblacional...),
  · mismos 6 pilares y pesos (Régimen 20 · HTF 15 · Estructura 20 · Momentum 15 ·
    Volumen 15 · Volatilidad 15), misma renormalización y mismos filtros duros,
  · misma máquina de estados (una posición a la vez, stop primero si stop y
    objetivo caen en la misma vela, BE tras TP1, stop a TP1 tras TP2, stop
    temporal, invalidación).

Sin repintado: cada valor de la barra i depende solo de datos ≤ i. La HTF usa
exclusivamente velas superiores YA CERRADAS (equivalente a request.security con
[1] y lookahead_on). tests/test_engine.py lo verifica recalculando sobre
historiales truncados.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass, fields

import numpy as np
import pandas as pd
from numpy.lib.stride_tricks import sliding_window_view

# ═════════════════════════════════════════════════════════════════════════════
# Parámetros (idénticos a los valores por defecto del indicador Pine)
# ═════════════════════════════════════════════════════════════════════════════
ACCOUNT_MODES = ("CFD (largos y cortos)", "Invest (solo largos, sin apalancamiento)")
EXIT_MODES = ("Clásico (TP parciales)", "Híbrido (TP1 + trailing ATR)", "Trailing ATR (sin TP)")
BASE_SEC = {"4H": 3600, "1D": 14400, "1W": 86400}
CS_K = 3.0 - 2.0 * math.sqrt(2.0)


def parse_hours(txt: str) -> set:
    """"21-23,0" → conjunto de horas UTC bloqueadas."""
    import re
    out: set = set()
    txt = str(txt or "").strip()
    if not txt:
        return out
    for part in txt.split(","):
        m = re.match(r"^(\d{1,2})(?:\s*-\s*(\d{1,2}))?$", part.strip())
        if not m:
            raise ValueError(f"Horas bloqueadas no válidas: {part.strip()!r}")
        a = int(m.group(1))
        b = a if m.group(2) is None else int(m.group(2))
        if a > 23 or b > 23:
            raise ValueError("Las horas bloqueadas van de 0 a 23 (UTC)")
        if a <= b:
            out.update(range(a, b + 1))
        else:
            out.update(range(a, 24))
            out.update(range(0, b + 1))
    return out



@dataclass
class Params:
    # ① General
    direction: str = "Ambas"                  # Ambas · Solo largos · Solo cortos
    mode: str = "Adaptativo"                  # Adaptativo · Solo tendencia · Solo reversión
    min_score: int = 70
    atr_len: int = 14
    # ② Régimen
    adx_len: int = 14
    adx_trend: float = 25.0
    adx_range: float = 20.0
    er_len: int = 10
    kama_fast: int = 2
    kama_slow: int = 30
    slope_len: int = 5
    slope_min: float = 0.5
    vol_block: bool = True
    vol_plen: int = 144
    vol_pmax: float = 95.0
    # ③ HTF
    htf_mode: str = "Bloquear solo contraria"  # · Obligatoria (alineada) · Solo puntuación · Desactivado
    htf_len: int = 21
    # ④ Gatillos
    piv_len: int = 5
    use_bos: bool = True
    use_sweep: bool = True
    range_len: int = 21
    fvg_min: float = 0.25
    # ⑤ Ortogonales
    mom_len: int = 13
    sig_len: int = 55
    bb_len: int = 20
    bb_mult: float = 2.0
    kc_mult: float = 1.5
    rvol_len: int = 20
    atr_fast: int = 5
    atr_slow: int = 34
    # ⑥ Riesgo
    sl_mode: str = "Híbrido"                  # Híbrido · ATR · Estructura
    sl_atr: float = 2.0
    sl_look: int = 5
    sl_buf: float = 0.25
    sl_min: float = 1.0
    sl_max: float = 3.0
    tp1_r: float = 2.0
    tp2_r: float = 3.0
    tp3_r: float = 5.0
    tp1_pct: int = 33
    tp2_pct: int = 33
    be: bool = True
    trail: bool = True
    time_stop: int = 34
    inval: bool = True
    equity: float = 10000.0
    risk_pct: float = 1.0
    max_lev: float = 3.0
    # Costes (% por lado). None = perfil por defecto de la clase de activo
    commission_pct: float | None = None
    slippage_pct: float | None = None
    # ⑦ Modo de cuenta
    account_mode: str = "CFD (largos y cortos)"   # · Invest (solo largos, sin apalancamiento)
    # ⑧ Salidas
    exit_mode: str = "Clásico (TP parciales)"     # · Híbrido (TP1 + trailing ATR) · Trailing ATR (sin TP)
    trail_act_r: float = 1.5
    trail_atr: float = 3.0
    # ⑨ Microestructura
    sess_skip_open: int = 0
    sess_block: str = ""
    wick_max: float = 0.0
    spread_max: float = 0.0
    spread_len: int = 20
    pen_pts: int = 10
    # ⑩ Umbral adaptativo
    thr_adapt: bool = False
    thr_vol_rank: float = 80.0
    thr_vol_add: int = 5
    thr_htf_adj: int = 5

    @classmethod
    def from_dict(cls, d: dict | None) -> "Params":
        p = cls()
        if not d:
            return p
        for f in fields(cls):
            if f.name in d and d[f.name] is not None and d[f.name] != "":
                cur = getattr(p, f.name)
                val = d[f.name]
                if isinstance(cur, bool):
                    val = val if isinstance(val, bool) else str(val).lower() in ("1", "true", "sí", "si", "on")
                elif isinstance(cur, int) and not isinstance(cur, bool):
                    val = int(float(val))
                elif isinstance(cur, float) or f.name in ("commission_pct", "slippage_pct"):
                    val = float(val)
                setattr(p, f.name, val)
        p.validate()
        return p

    def validate(self) -> None:
        if self.direction not in ("Ambas", "Solo largos", "Solo cortos"):
            raise ValueError("direction no válida")
        if self.mode not in ("Adaptativo", "Solo tendencia", "Solo reversión"):
            raise ValueError("mode no válido")
        if self.htf_mode not in ("Bloquear solo contraria", "Obligatoria (alineada)", "Solo puntuación", "Desactivado"):
            raise ValueError("htf_mode no válido")
        if self.sl_mode not in ("Híbrido", "ATR", "Estructura"):
            raise ValueError("sl_mode no válido")
        if not (0 <= self.tp1_pct <= 60 and 0 <= self.tp2_pct <= 40):
            raise ValueError("Los % de cierre parcial deben ser TP1 ≤ 60 y TP2 ≤ 40")
        if not (0.05 <= self.risk_pct <= 5):
            raise ValueError("El riesgo por operación debe estar entre 0.05% y 5%")
        if self.bb_mult <= 1.0:
            raise ValueError("Bollinger · desviaciones debe ser > 1")
        for name in ("atr_len", "adx_len", "er_len", "piv_len", "mom_len", "sig_len", "bb_len", "rvol_len", "atr_fast", "atr_slow", "range_len", "sl_look", "vol_plen", "htf_len", "slope_len", "spread_len"):
            if getattr(self, name) < 1:
                raise ValueError(f"{name} debe ser ≥ 1")
        if self.account_mode not in ACCOUNT_MODES:
            raise ValueError("account_mode no válido")
        if self.exit_mode not in EXIT_MODES:
            raise ValueError("exit_mode no válido")
        if self.account_mode == ACCOUNT_MODES[1] and self.direction == "Solo cortos":
            raise ValueError("En modo Invest (solo largos) no se puede elegir «Solo cortos».")
        if not (self.trail_act_r >= 0 and self.trail_atr > 0):
            raise ValueError("Trailing: activación ≥ 0R y múltiplo de ATR > 0")
        if min(self.sess_skip_open, self.wick_max, self.spread_max, self.pen_pts, self.thr_vol_add, self.thr_htf_adj) < 0:
            raise ValueError("Los filtros no admiten valores negativos")
        parse_hours(self.sess_block)

    def to_dict(self) -> dict:
        return asdict(self)


# ═════════════════════════════════════════════════════════════════════════════
# Primitivas con la semántica exacta de Pine Script
# ═════════════════════════════════════════════════════════════════════════════
def nz(x, v: float = 0.0):
    x = np.asarray(x, dtype=float)
    return np.where(np.isnan(x), v, x)


def shift(x, k: int = 1) -> np.ndarray:
    """x[k] de Pine (valor de hace k barras)."""
    x = np.asarray(x, dtype=float)
    out = np.full(len(x), np.nan)
    if k == 0:
        return x.copy()
    if k < len(x):
        out[k:] = x[:-k]
    return out


def _recursive_ma(x, n: int, alpha: float) -> np.ndarray:
    """Media recursiva sembrada con la SMA de los n primeros valores válidos
    (implementación de ta.rma / ta.ema de Pine). Los na intermedios mantienen el valor."""
    x = np.asarray(x, dtype=float)
    out = np.full(len(x), np.nan)
    valid = np.flatnonzero(~np.isnan(x))
    if len(valid) < n:
        return out
    start = valid[0]
    seed_end = start + n - 1
    window = x[start:seed_end + 1]
    if np.isnan(window).any():
        # busca el primer tramo de n valores consecutivos válidos
        ok = ~np.isnan(x)
        run = 0
        seed_end = -1
        for i, v in enumerate(ok):
            run = run + 1 if v else 0
            if run == n:
                seed_end = i
                break
        if seed_end < 0:
            return out
        window = x[seed_end - n + 1:seed_end + 1]
    prev = float(np.mean(window))
    out[seed_end] = prev
    b = 1.0 - alpha
    for i in range(seed_end + 1, len(x)):
        xi = x[i]
        if xi == xi:  # no es NaN
            prev = alpha * xi + b * prev
        out[i] = prev
    return out


def rma(x, n: int) -> np.ndarray:
    return _recursive_ma(x, n, 1.0 / n)


def ema(x, n: int) -> np.ndarray:
    return _recursive_ma(x, n, 2.0 / (n + 1))


def _windows(x, n: int):
    """Ventanas [i-n+1, i] como filas; None si no hay suficientes datos."""
    x = np.asarray(x, dtype=float)
    if len(x) < n:
        return x, None
    return x, sliding_window_view(x, n)


def rolling_sum(x, n: int) -> np.ndarray:
    """Suma móvil EXACTAMENTE REDONDEADA (math.fsum, algoritmo de Shewchuk).

    Determinista e independiente del orden: la versión JavaScript (js/indicators.js)
    implementa el mismo algoritmo y obtiene los mismos bits. Ventanas con NaN → NaN."""
    x, W = _windows(x, n)
    out = np.full(len(x), np.nan)
    if W is None:
        return out
    bad = np.isnan(W).any(axis=1)
    out[n - 1:] = [math.nan if b else math.fsum(w) for w, b in zip(W.tolist(), bad)]
    return out


def sma(x, n: int) -> np.ndarray:
    return rolling_sum(x, n) / n


def stdev(x, n: int) -> np.ndarray:
    """ta.stdev de Pine: desviación típica POBLACIONAL (biased), en dos pasadas con fsum."""
    x, W = _windows(x, n)
    out = np.full(len(x), np.nan)
    if W is None:
        return out
    mean = rolling_sum(x, n)[n - 1:] / n
    dev2 = (W - mean[:, None]) ** 2
    out[n - 1:] = [math.sqrt(math.fsum(r) / n) if m == m else math.nan for r, m in zip(dev2.tolist(), mean)]
    return out


def lowest(x, n: int) -> np.ndarray:
    return pd.Series(x, dtype=float).rolling(n, min_periods=n).min().to_numpy()


def highest(x, n: int) -> np.ndarray:
    return pd.Series(x, dtype=float).rolling(n, min_periods=n).max().to_numpy()


def true_range(h, l, c, handle_na: bool = True) -> np.ndarray:
    pc = shift(c, 1)
    tr = np.fmax(h - l, np.fmax(np.abs(h - pc), np.abs(l - pc)))
    if handle_na:
        tr[0] = h[0] - l[0]
    else:
        tr[0] = np.nan
    return tr


def atr(h, l, c, n: int) -> np.ndarray:
    return rma(true_range(h, l, c, True), n)


def dmi(h, l, c, di_len: int, adx_smooth: int):
    """ta.dmi de Pine → (+DI, -DI, ADX)."""
    up = h - shift(h, 1)
    down = shift(l, 1) - l
    with np.errstate(invalid="ignore"):
        plus_dm = np.where(np.isnan(up), np.nan, np.where((up > down) & (up > 0), up, 0.0))
        minus_dm = np.where(np.isnan(down), np.nan, np.where((down > up) & (down > 0), down, 0.0))
    trur = rma(true_range(h, l, c, False), di_len)
    with np.errstate(invalid="ignore", divide="ignore"):
        plus = pd.Series(100 * rma(plus_dm, di_len) / trur).ffill().to_numpy()   # fixnan
        minus = pd.Series(100 * rma(minus_dm, di_len) / trur).ffill().to_numpy()
        s = plus + minus
        adx = 100 * rma(np.abs(plus - minus) / np.where(s == 0, 1.0, s), adx_smooth)
    return plus, minus, adx


def percentrank(x, n: int) -> np.ndarray:
    """ta.percentrank: % de los n valores ANTERIORES que son ≤ que el actual."""
    x = np.asarray(x, dtype=float)
    out = np.full(len(x), np.nan)
    if len(x) <= n:
        return out
    w = sliding_window_view(x, n)[:-1]          # ventana [i-n, i-1] para i = n..len-1
    cur = x[n:]
    with np.errstate(invalid="ignore"):
        cnt = (w <= cur[:, None]).sum(axis=1)
    res = cnt / n * 100.0
    bad = np.isnan(w).any(axis=1) | np.isnan(cur)
    res[bad] = np.nan
    out[n:] = res
    return out


def pivots(h, l, left: int, right: int):
    """ta.pivothigh / ta.pivotlow: el valor aparece en la barra de CONFIRMACIÓN (right barras después)."""
    n = len(h)
    ph = np.full(n, np.nan)
    pl = np.full(n, np.nan)
    win = left + right + 1
    if n < win:
        return ph, pl
    H = sliding_window_view(h, win)
    L = sliding_window_view(l, win)
    ch, cl = H[:, left], L[:, left]
    is_ph = (ch > H[:, :left].max(axis=1)) & (ch >= H[:, left + 1:].max(axis=1))
    is_pl = (cl < L[:, :left].min(axis=1)) & (cl <= L[:, left + 1:].min(axis=1))
    ph[win - 1:] = np.where(is_ph, ch, np.nan)
    pl[win - 1:] = np.where(is_pl, cl, np.nan)
    return ph, pl


def any_last(cond: np.ndarray, k: int) -> np.ndarray:
    """ta.barssince(cond) <= k  ≡  cond verdadero en alguna de las últimas k+1 barras."""
    s = pd.Series(cond.astype(float)).rolling(k + 1, min_periods=1).max().to_numpy()
    return s > 0


def to_epoch_s(index: pd.DatetimeIndex) -> np.ndarray:
    """Segundos Unix de un índice temporal, sea cual sea su resolución interna (ns, us, s)."""
    return ((index - pd.Timestamp("1970-01-01")) // pd.Timedelta(seconds=1)).to_numpy(dtype=np.int64)


def clamp01(x) -> np.ndarray:
    return np.clip(nz(x), 0.0, 1.0)


def pine_round(x) -> np.ndarray:
    return np.floor(np.asarray(x, dtype=float) + 0.5)


# ═════════════════════════════════════════════════════════════════════════════
# Temporalidad superior sin repintado
# ═════════════════════════════════════════════════════════════════════════════
def _period_key(idx: pd.DatetimeIndex, htf: str) -> pd.DatetimeIndex:
    if htf == "4H":
        return idx.floor("4h")
    if htf == "1D":
        return idx.floor("D")
    if htf == "1W":
        d = idx.floor("D")
        return d - pd.to_timedelta(d.weekday, unit="D")
    if htf == "1M":
        return pd.DatetimeIndex(idx.to_period("M").to_timestamp())
    raise ValueError(htf)


def htf_values(index: pd.DatetimeIndex, close: np.ndarray, htf: str, length: int):
    """Equivale a request.security(tf, [close[1], ema[1], ema[2]], lookahead_on):
    en cada vela del gráfico devuelve datos de la última vela HTF COMPLETADA."""
    key = _period_key(index, htf)
    s = pd.Series(close, index=index)
    grp_close = s.groupby(key).last()                 # cierre de cada periodo HTF
    e = ema(grp_close.to_numpy(), length)
    h_close_1 = shift(grp_close.to_numpy(), 1)
    h_ema_1 = shift(e, 1)
    h_ema_2 = shift(e, 2)
    pos = grp_close.index.get_indexer(key)
    return h_close_1[pos], h_ema_1[pos], h_ema_2[pos]


# ═════════════════════════════════════════════════════════════════════════════
# Cálculo de indicadores, régimen, estructura y puntuación
# ═════════════════════════════════════════════════════════════════════════════
def compute_signals(df: pd.DataFrame, p: Params, htf: str) -> dict:
    o = df["open"].to_numpy(float)
    h = df["high"].to_numpy(float)
    l = df["low"].to_numpy(float)
    c = df["close"].to_numpy(float)
    v = df["volume"].to_numpy(float)
    n = len(c)
    R: dict = {}

    with np.errstate(invalid="ignore", divide="ignore"):
        # 3 · Volatilidad base
        a = atr(h, l, c, p.atr_len)
        atr_pct = a / c * 100.0
        atr_rank = percentrank(atr_pct, p.vol_plen)
        vol_extrem = p.vol_block & (atr_rank >= p.vol_pmax)
        atr_ratio = atr(h, l, c, p.atr_fast) / atr(h, l, c, p.atr_slow)

        # 4 · Régimen: ADX + KAMA
        _, _, adx = dmi(h, l, c, p.adx_len, p.adx_len)
        er_num = np.abs(c - shift(c, p.er_len))
        er_den = rolling_sum(np.abs(c - shift(c, 1)), p.er_len)
        er = nz(er_num / er_den, 0.0)
        fast_sc = 2.0 / (p.kama_fast + 1)
        slow_sc = 2.0 / (p.kama_slow + 1)
        sc = (er * (fast_sc - slow_sc) + slow_sc) ** 2
    kama = np.empty(n)
    kama[0] = c[0]
    for i in range(1, n):
        kama[i] = kama[i - 1] + sc[i] * (c[i] - kama[i - 1])
    with np.errstate(invalid="ignore", divide="ignore"):
        kama_slope = nz((kama - shift(kama, p.slope_len)) / a, 0.0)
        trend_up_raw = (adx >= p.adx_trend) & (kama_slope >= p.slope_min) & (c > kama)
        trend_dn_raw = (adx >= p.adx_trend) & (kama_slope <= -p.slope_min) & (c < kama)
        range_raw = adx < p.adx_range

    regime = np.empty(n, dtype=int)
    prev = 2
    for i in range(n):
        if trend_up_raw[i]:
            new = 1
        elif trend_dn_raw[i]:
            new = -1
        elif range_raw[i]:
            new = 0
        elif prev == 1 and kama_slope[i] > 0 and c[i] > kama[i]:
            new = 1
        elif prev == -1 and kama_slope[i] < 0 and c[i] < kama[i]:
            new = -1
        else:
            new = 2
        prev = 3 if vol_extrem[i] else new
        regime[i] = prev

    # 5 · HTF
    h_close, h_ema, h_ema_prev = htf_values(df.index, c, htf, p.htf_len)
    htf_active = p.htf_mode != "Desactivado"
    with np.errstate(invalid="ignore"):
        htf_bull = (h_close > h_ema) & (h_ema > h_ema_prev)
        htf_bear = (h_close < h_ema) & (h_ema < h_ema_prev)
    htf_state = np.where(htf_active, np.where(htf_bull, 1, np.where(htf_bear, -1, 0)), 0)

    # 6 · Estructura y liquidez (estado: un nivel solo se rompe/barre una vez)
    ph, pl = pivots(h, l, p.piv_len, p.piv_len)
    bos_up = np.zeros(n, bool)
    bos_dn = np.zeros(n, bool)
    sweep_low = np.zeros(n, bool)
    sweep_high = np.zeros(n, bool)
    bull_struct = np.zeros(n, bool)
    bear_struct = np.zeros(n, bool)
    last_ph_arr = np.full(n, np.nan)
    last_pl_arr = np.full(n, np.nan)
    last_ph = prev_ph = last_pl = prev_pl = math.nan
    ph_used = pl_used = False
    for i in range(n):
        if ph[i] == ph[i]:
            prev_ph, last_ph, ph_used = last_ph, ph[i], False
        if pl[i] == pl[i]:
            prev_pl, last_pl, pl_used = last_pl, pl[i], False
        bull_struct[i] = last_ph > prev_ph and last_pl > prev_pl
        bear_struct[i] = last_ph < prev_ph and last_pl < prev_pl
        has_ph = last_ph == last_ph
        has_pl = last_pl == last_pl
        bu = (not ph_used) and has_ph and c[i] > last_ph
        bd = (not pl_used) and has_pl and c[i] < last_pl
        sl_ = (not pl_used) and has_pl and l[i] < last_pl and c[i] > last_pl
        sh_ = (not ph_used) and has_ph and h[i] > last_ph and c[i] < last_ph
        if bu or sh_:
            ph_used = True
        if bd or sl_:
            pl_used = True
        bos_up[i], bos_dn[i], sweep_low[i], sweep_high[i] = bu, bd, sl_, sh_
        last_ph_arr[i], last_pl_arr[i] = last_ph, last_pl

    with np.errstate(invalid="ignore", divide="ignore"):
        range_low = shift(lowest(l, p.range_len), 1)
        range_high = shift(highest(h, p.range_len), 1)
        mr_sweep_low = (l < range_low) & (c > range_low)
        mr_sweep_high = (h > range_high) & (c < range_high)

        h2, l2 = shift(h, 2), shift(l, 2)
        o1, c1 = shift(o, 1), shift(c, 1)
        fvg_up = (l > h2) & ((l - h2) >= p.fvg_min * a) & (c1 > o1)
        fvg_dn = (h < l2) & ((l2 - h) >= p.fvg_min * a) & (c1 < o1)
        fvg_up_rec = any_last(fvg_up, 3)
        fvg_dn_rec = any_last(fvg_dn, 3)

        # 7 · Ortogonales
        sigma = stdev(c - shift(c, 1), p.sig_len)
        mz = np.where(sigma > 0, (c - shift(c, p.mom_len)) / (sigma * math.sqrt(p.mom_len)), 0.0)
        bb_basis = sma(c, p.bb_len)
        bb_dev = stdev(c, p.bb_len)
        zp = np.where(bb_dev > 0, (c - bb_basis) / bb_dev, 0.0)
        bb_up = bb_basis + p.bb_mult * bb_dev
        bb_lo = bb_basis - p.bb_mult * bb_dev
        kc_atr = atr(h, l, c, p.bb_len)
        kc_up = bb_basis + p.kc_mult * kc_atr
        kc_lo = bb_basis - p.kc_mult * kc_atr
        sqz_on = (bb_up < kc_up) & (bb_lo > kc_lo)
        sqz_fire = np.concatenate([[False], sqz_on[:-1] & ~sqz_on[1:]])
        sqz_rec = any_last(sqz_fire, 3)
        z_min3 = np.fmin(zp, np.fmin(shift(zp, 1), shift(zp, 2)))
        z_max3 = np.fmax(zp, np.fmax(shift(zp, 1), shift(zp, 2)))
        # fmin/fmax ignoran NaN; Pine devolvería na → 0 puntos en las 2 primeras barras
        z_min3[:2] = np.nan
        z_max3[:2] = np.nan

        vol_sma = sma(nz(v), p.rvol_len)
        vol_avail = vol_sma > 0
        rvol = np.where(vol_avail, nz(v) / np.where(vol_avail, vol_sma, 1.0), np.nan)
        clv = np.where(h > l, ((c - l) - (h - c)) / np.where(h > l, h - l, 1.0), 0.0)

        # 8 · Puntuación (6 pilares) con renormalización
        max_pts = 100.0 - (0.0 if htf_active else 15.0) - np.where(vol_avail, 0.0, 15.0)

        p_reg_tl = np.where(regime == 1, 20.0, np.where((regime == 2) & (kama_slope > 0) & (c > kama), 8.0, 0.0))
        p_reg_ts = np.where(regime == -1, 20.0, np.where((regime == 2) & (kama_slope < 0) & (c < kama), 8.0, 0.0))
        p_reg_m = np.where(regime == 0, 20.0, 0.0)

        if htf_active:
            p_htf_tl = np.where(htf_state == 1, 15.0, np.where(htf_state == 0, 5.0, 0.0))
            p_htf_ts = np.where(htf_state == -1, 15.0, np.where(htf_state == 0, 5.0, 0.0))
            p_htf_ml = np.where(htf_state == 1, 15.0, np.where(htf_state == 0, 10.0, 0.0))
            p_htf_ms = np.where(htf_state == -1, 15.0, np.where(htf_state == 0, 10.0, 0.0))
        else:
            p_htf_tl = p_htf_ts = p_htf_ml = p_htf_ms = np.zeros(n)

        trig_tl = (p.use_bos & bos_up) | (p.use_sweep & sweep_low)
        trig_ts = (p.use_bos & bos_dn) | (p.use_sweep & sweep_high)
        p_str_tl = np.where(trig_tl, 12.0, 0.0) + np.where(bull_struct | fvg_up_rec, 8.0, 0.0)
        p_str_ts = np.where(trig_ts, 12.0, 0.0) + np.where(bear_struct | fvg_dn_rec, 8.0, 0.0)
        p_str_ml = np.where(mr_sweep_low, 12.0, 0.0) + np.where(c > o, 8.0, 0.0)
        p_str_ms = np.where(mr_sweep_high, 12.0, 0.0) + np.where(c < o, 8.0, 0.0)

        p_mom_tl = clamp01(mz / 1.5) * 15.0 * np.where(mz > 3.0, 0.5, 1.0)
        p_mom_ts = clamp01(-mz / 1.5) * 15.0 * np.where(mz < -3.0, 0.5, 1.0)
        p_ext_ml = clamp01((-z_min3 - 1.0) / (p.bb_mult - 1.0)) * 15.0
        p_ext_ms = clamp01((z_max3 - 1.0) / (p.bb_mult - 1.0)) * 15.0

        p_vol_l = np.where(vol_avail, clamp01(rvol - 1.0) * 10.0 + np.where(clv > 0.25, 5.0, 0.0), 0.0)
        p_vol_s = np.where(vol_avail, clamp01(rvol - 1.0) * 10.0 + np.where(clv < -0.25, 5.0, 0.0), 0.0)

        p_vlt_tl = np.where(sqz_rec & (mz > 0), 15.0, np.where(atr_ratio >= 1.0, 8.0, 0.0))
        p_vlt_ts = np.where(sqz_rec & (mz < 0), 15.0, np.where(atr_ratio >= 1.0, 8.0, 0.0))
        p_vlt_m = clamp01((1.6 - nz(atr_ratio, 1.6)) / 0.4) * 15.0

        score_tl = pine_round((p_reg_tl + p_htf_tl + p_str_tl + p_mom_tl + p_vol_l + p_vlt_tl) / max_pts * 100.0)
        score_ts = pine_round((p_reg_ts + p_htf_ts + p_str_ts + p_mom_ts + p_vol_s + p_vlt_ts) / max_pts * 100.0)
        score_ml = pine_round((p_reg_m + p_htf_ml + p_str_ml + p_ext_ml + p_vol_l + p_vlt_m) / max_pts * 100.0)
        score_ms = pine_round((p_reg_m + p_htf_ms + p_str_ms + p_ext_ms + p_vol_s + p_vlt_m) / max_pts * 100.0)
        score_long = np.where(regime == 0, score_ml, score_tl)
        score_short = np.where(regime == 0, score_ms, score_ts)

        # 9 · Filtros duros y señales candidatas
        if not htf_active:
            gate_l = gate_s = np.ones(n, bool)
        elif p.htf_mode == "Obligatoria (alineada)":
            gate_l, gate_s = htf_state == 1, htf_state == -1
        elif p.htf_mode == "Bloquear solo contraria":
            gate_l, gate_s = htf_state != -1, htf_state != 1
        else:
            gate_l = gate_s = np.ones(n, bool)
        dir_l = p.direction != "Solo cortos"
        dir_s = p.direction != "Solo largos" and p.account_mode != ACCOUNT_MODES[1]
        use_trend = p.mode != "Solo reversión"
        use_mr = p.mode != "Solo tendencia"

        # 9a · Sesiones (solo intradía)
        t_s = to_epoch_s(df.index)
        base_sec = BASE_SEC.get(htf, 86400)
        blocked = parse_hours(p.sess_block)
        sess_ok = np.ones(n, bool)
        if base_sec < 86400:
            since = 0
            for i in range(n):
                since = 0 if (i == 0 or (t_s[i] - t_s[i - 1]) > 1.5 * base_sec) else since + 1
                hour = int((t_s[i] % 86400) // 3600)
                sess_ok[i] = since >= p.sess_skip_open and hour not in blocked
        # 9b · Mecha en contra y spread implícito (Corwin-Schultz)
        wick_l = (p.wick_max > 0) & ((h - np.maximum(o, c)) > p.wick_max * a)
        wick_s = (p.wick_max > 0) & ((np.minimum(o, c) - l) > p.wick_max * a)
        cs_raw = np.full(n, np.nan)
        for i in range(1, n):
            if not (l[i] > 0 and l[i - 1] > 0):
                continue
            r0 = math.log(h[i] / l[i])
            r1 = math.log(h[i - 1] / l[i - 1])
            beta = r0 * r0 + r1 * r1
            g = math.log(max(h[i], h[i - 1]) / min(l[i], l[i - 1]))
            gamma = g * g
            alpha = (math.sqrt(2.0 * beta) - math.sqrt(beta)) / CS_K - math.sqrt(gamma / CS_K)
            ea = math.exp(alpha)
            cs_raw[i] = max(0.0, 2.0 * (ea - 1.0) / (1.0 + ea))
        spread_est = sma(cs_raw, p.spread_len)
        spread_bad = (p.spread_max > 0) & (spread_est * c > p.spread_max * a)
        # 9c · Umbral efectivo
        thr_l = np.empty(n)
        thr_s = np.empty(n)
        for i in range(n):
            base = p.min_score
            adj_l = adj_s = 0
            if p.thr_adapt:
                if atr_rank[i] >= p.thr_vol_rank:
                    base += p.thr_vol_add
                if htf_active:
                    hs = htf_state[i]
                    adj_l = -p.thr_htf_adj if hs == 1 else (p.thr_htf_adj if hs == -1 else 0)
                    adj_s = -p.thr_htf_adj if hs == -1 else (p.thr_htf_adj if hs == 1 else 0)
            pen_both = p.pen_pts if spread_bad[i] else 0
            thr_l[i] = base + adj_l + pen_both + (p.pen_pts if wick_l[i] else 0)
            thr_s[i] = base + adj_s + pen_both + (p.pen_pts if wick_s[i] else 0)

        sig_tl = use_trend & (regime == 1) & trig_tl & gate_l & sess_ok & (score_tl >= thr_l)
        sig_ts = use_trend & (regime == -1) & trig_ts & gate_s & sess_ok & (score_ts >= thr_s)
        sig_ml = use_mr & (regime == 0) & mr_sweep_low & gate_l & sess_ok & (score_ml >= thr_l)
        sig_ms = use_mr & (regime == 0) & mr_sweep_high & gate_s & sess_ok & (score_ms >= thr_s)
        long_sig = dir_l & (sig_tl | sig_ml) & ~np.isnan(a)
        short_sig = dir_s & (sig_ts | sig_ms) & ~np.isnan(a)

        # 10 · Distancia del stop
        struct_low = lowest(l, p.sl_look)
        struct_high = highest(h, p.sl_look)
        dist_str_l = c - (struct_low - p.sl_buf * a)
        dist_str_s = (struct_high + p.sl_buf * a) - c
        if p.sl_mode == "ATR":
            dist_l = p.sl_atr * a
            dist_s = p.sl_atr * a
        elif p.sl_mode == "Estructura":
            dist_l, dist_s = dist_str_l, dist_str_s
        else:
            dist_l = np.maximum(p.sl_min * a, np.minimum(p.sl_max * a, dist_str_l))
            dist_s = np.maximum(p.sl_min * a, np.minimum(p.sl_max * a, dist_str_s))
        tick = _min_tick(c)
        dist_l = np.maximum(tick, dist_l)
        dist_s = np.maximum(tick, dist_s)

    R.update(
        atr=a, atr_pct=atr_pct, atr_rank=atr_rank, vol_extrem=vol_extrem, atr_ratio=atr_ratio,
        adx=adx, er=er, kama=kama, kama_slope=kama_slope, regime=regime,
        htf_state=htf_state, htf_bull=htf_bull, htf_bear=htf_bear, htf_ema=h_ema, htf_active=htf_active,
        last_ph=last_ph_arr, last_pl=last_pl_arr, bos_up=bos_up, bos_dn=bos_dn,
        sweep_low=sweep_low, sweep_high=sweep_high, mr_sweep_low=mr_sweep_low, mr_sweep_high=mr_sweep_high,
        bull_struct=bull_struct, bear_struct=bear_struct, fvg_up=fvg_up, fvg_dn=fvg_dn,
        mz=mz, zp=zp, sqz_on=sqz_on, rvol=rvol, vol_avail=vol_avail, clv=clv,
        score_tl=score_tl, score_ts=score_ts, score_ml=score_ml, score_ms=score_ms,
        score_long=score_long, score_short=score_short,
        sig_tl=sig_tl, sig_ts=sig_ts, sig_ml=sig_ml, sig_ms=sig_ms,
        long_sig=long_sig, short_sig=short_sig, dist_l=dist_l, dist_s=dist_s,
        sess_ok=sess_ok, wick_l=wick_l, wick_s=wick_s, spread_est=spread_est, spread_bad=spread_bad,
        thr_long=thr_l, thr_short=thr_s,
        pillars_long=dict(reg=p_reg_tl, htf=p_htf_tl, str=p_str_tl, mom=p_mom_tl, vol=p_vol_l, vlt=p_vlt_tl),
        pillars_short=dict(reg=p_reg_ts, htf=p_htf_ts, str=p_str_ts, mom=p_mom_ts, vol=p_vol_s, vlt=p_vlt_ts),
        pillars_mr_long=dict(reg=p_reg_m, htf=p_htf_ml, str=p_str_ml, mom=p_ext_ml, vol=p_vol_l, vlt=p_vlt_m),
        pillars_mr_short=dict(reg=p_reg_m, htf=p_htf_ms, str=p_str_ms, mom=p_ext_ms, vol=p_vol_s, vlt=p_vlt_m),
        max_pts=max_pts,
    )
    return R


def _min_tick(c: np.ndarray) -> float:
    """Aproximación del tick mínimo a partir del nivel de precios."""
    ref = float(np.nanmedian(c[-500:])) if len(c) else 1.0
    if ref >= 1000:
        return 0.01
    if ref >= 10:
        return 0.001
    if ref >= 1:
        return 0.00001
    return 1e-8


# ═════════════════════════════════════════════════════════════════════════════
# Máquina de estados + simulación monetaria (equivalente a la versión Backtest)
# ═════════════════════════════════════════════════════════════════════════════
REGIME_TEXT = {1: "TENDENCIA ALCISTA", -1: "TENDENCIA BAJISTA", 0: "RANGO", 2: "TRANSICIÓN", 3: "VOLATILIDAD EXTREMA"}


def simulate(df: pd.DataFrame, S: dict, p: Params, commission_pct: float, slippage_pct: float) -> dict:
    """Recorre las velas cerradas en orden y ejecuta exactamente las reglas del CAE.

    Modelo de ejecución (igual que la estrategia Pine con process_orders_on_close):
      · Entrada a mercado al CIERRE de la vela de señal (+ deslizamiento).
      · Stop: al nivel, o a la apertura si hay hueco en contra (+ deslizamiento).
      · TP1/TP2/TP3: órdenes límite al nivel exacto (sin deslizamiento).
      · Stop temporal e invalidación: al cierre (+ deslizamiento).
      · Comisión porcentual en cada ejecución (entrada y cada salida parcial).
      · Si stop y objetivo caen en la misma vela, se asume que salta primero el stop.
      · Tamaño = (capital realizado × riesgo%) / distancia del stop, con tope de apalancamiento.
    """
    o = df["open"].to_numpy(float)
    h = df["high"].to_numpy(float)
    l = df["low"].to_numpy(float)
    c = df["close"].to_numpy(float)
    t = to_epoch_s(df.index)
    n = len(c)
    comm = commission_pct / 100.0
    slip = slippage_pct / 100.0
    regime = S["regime"]
    long_sig, short_sig = S["long_sig"], S["short_sig"]
    atr_ = S["atr"]

    lv = {k: np.full(n, np.nan) for k in ("entry", "sl", "tp1", "tp2", "tp3")}
    in_pos = np.zeros(n, bool)
    eq_mtm = np.empty(n)
    trades: list[dict] = []
    events: list[dict] = []

    cash = p.equity                    # capital realizado (incluye comisiones pagadas)
    pos = 0
    entry_bar = -1
    entry_px = risk_px = sl = tp1 = tp2 = tp3 = 0.0
    fill_entry = units = qty_rem = 0.0
    tp1_hit = tp2_hit = False
    gross_r = rem_frac = 0.0
    trade: dict = {}
    classic = p.exit_mode == EXIT_MODES[0]
    trail_all = p.exit_mode == EXIT_MODES[2]
    lev_cap = min(p.max_lev, 1.0) if p.account_mode == ACCOUNT_MODES[1] else p.max_lev
    trail_on = trail_moved = False
    hi_since, lo_since = -math.inf, math.inf

    def _excursion(d: int) -> dict:
        return {
            "mfe_r": max(0.0, ((hi_since - entry_px) if d == 1 else (entry_px - lo_since)) / risk_px),
            "mae_r": max(0.0, ((entry_px - lo_since) if d == 1 else (hi_since - entry_px)) / risk_px),
        }

    def _fill(qty: float, px: float, d: int) -> float:
        """P&L de cerrar qty a px (descontando la comisión de esa salida)."""
        return qty * (px - fill_entry) * d - qty * px * comm

    for i in range(n):
        # ── A) Gestión de la posición abierta ──
        if pos != 0 and i > entry_bar:
            d = pos
            closed = False
            px = 0.0
            why = ""
            market = False
            if not classic:
                fav = hi_since if d == 1 else lo_since
                just_on = (not trail_on) and d * (fav - entry_px) >= p.trail_act_r * risk_px
                if just_on:
                    trail_on = True
                if trail_on and not np.isnan(atr_[i - 1]):
                    cand = fav - d * p.trail_atr * atr_[i - 1]
                    if (cand > sl) if d == 1 else (cand < sl):
                        sl = cand
                        trail_moved = True
                if just_on:
                    events.append({"t": int(t[i]), "type": "trail_on", "dir": d, "price": sl})
            if h[i] > hi_since:
                hi_since = h[i]
            if l[i] < lo_since:
                lo_since = l[i]
            sl_hit = l[i] <= sl if d == 1 else h[i] >= sl
            if sl_hit:
                px = min(o[i], sl) if d == 1 else max(o[i], sl)
                why = "Trailing ATR" if trail_moved else ("Stop dinámico" if (tp2_hit and p.trail) else ("Breakeven" if (tp1_hit and p.be) else "Stop Loss"))
                closed = True
                market = True
            else:
                if not tp1_hit and (h[i] >= tp1 if d == 1 else l[i] <= tp1):
                    tp1_hit = True
                    frac = p.tp1_pct / 100.0
                    gross_r += frac * p.tp1_r
                    rem_frac -= frac
                    q = units * frac
                    if q > 0:
                        pnl = _fill(q, tp1, d)
                        cash += pnl
                        trade["pnl"] += pnl
                        trade["commission"] += q * tp1 * comm
                        qty_rem -= q
                    if p.be:
                        sl = entry_px if classic else (max(sl, entry_px) if d == 1 else min(sl, entry_px))
                    events.append({"t": int(t[i]), "type": "tp1", "dir": d, "price": tp1})
                if tp1_hit and not tp2_hit and (h[i] >= tp2 if d == 1 else l[i] <= tp2):
                    tp2_hit = True
                    frac = p.tp2_pct / 100.0
                    gross_r += frac * p.tp2_r
                    rem_frac -= frac
                    q = units * frac
                    if q > 0:
                        pnl = _fill(q, tp2, d)
                        cash += pnl
                        trade["pnl"] += pnl
                        trade["commission"] += q * tp2 * comm
                        qty_rem -= q
                    if p.trail:
                        sl = tp1
                    events.append({"t": int(t[i]), "type": "tp2", "dir": d, "price": tp2})
                if tp2_hit and (h[i] >= tp3 if d == 1 else l[i] <= tp3):
                    px, why, closed = tp3, "TP3", True
                if not closed and p.time_stop > 0 and not tp1_hit and not trail_on and i - entry_bar >= p.time_stop:
                    px, why, closed, market = c[i], "Stop temporal", True, True
                if not closed and p.inval and (regime[i] == -d or (short_sig[i] if d == 1 else long_sig[i])):
                    px, why, closed, market = c[i], "Invalidación", True, True
            if closed:
                gross_r += rem_frac * d * (px - entry_px) / risk_px
                exec_px = px * (1 - d * slip) if market else px
                pnl = _fill(qty_rem, exec_px, d)
                cash += pnl
                trade["pnl"] += pnl
                trade["commission"] += qty_rem * exec_px * comm
                trade.update(
                    exit_bar=i, exit_time=int(t[i]), exit_price=exec_px, reason=why,
                    tp1_hit=tp1_hit, tp2_hit=tp2_hit, bars=i - entry_bar, r_gross=gross_r,
                    r_net=trade["pnl"] / trade["risk_cash"] if trade["risk_cash"] > 0 else 0.0,
                    ret_pct=trade["pnl"] / trade["equity_before"] * 100.0,
                    equity_after=cash,
                    **_excursion(d),
                )
                trades.append(trade)
                events.append({"t": int(t[i]), "type": "exit", "dir": d, "price": exec_px, "reason": why, "r": trade["r_net"]})
                pos = 0
                qty_rem = 0.0

        # ── B) Nuevas entradas (sin posición; una a la vez) ──
        if pos == 0 and cash > 0:
            ls, ss = bool(long_sig[i]), bool(short_sig[i])
            d_new = 1 if (ls and not ss) else (-1 if (ss and not ls) else 0)
            if d_new != 0:
                dist = float(S["dist_l"][i] if d_new == 1 else S["dist_s"][i])
                risk_cash = cash * p.risk_pct / 100.0
                units_cap = cash * lev_cap / (c[i] * (1 + d_new * slip) * (1 + comm)) if p.account_mode == ACCOUNT_MODES[1] else cash * lev_cap / c[i]
                units = min(risk_cash / dist, units_cap)
                pos = d_new
                entry_bar = i
                entry_px = c[i]
                risk_px = dist
                sl = entry_px - d_new * dist
                tp1 = math.nan if trail_all else entry_px + d_new * p.tp1_r * dist
                tp2 = entry_px + d_new * p.tp2_r * dist if classic else math.nan
                tp3 = entry_px + d_new * p.tp3_r * dist if classic else math.nan
                fill_entry = entry_px * (1 + d_new * slip)
                qty_rem = units
                tp1_hit = tp2_hit = False
                trail_on = trail_moved = False
                hi_since, lo_since = -math.inf, math.inf
                gross_r = 0.0
                rem_frac = 1.0
                is_trend = bool(S["sig_tl"][i]) if d_new == 1 else bool(S["sig_ts"][i])
                score = int(S["score_tl"][i] if is_trend else S["score_ml"][i]) if d_new == 1 else int(S["score_ts"][i] if is_trend else S["score_ms"][i])
                entry_comm = units * fill_entry * comm
                trade = {
                    "id": len(trades) + 1, "dir": d_new, "setup": "Tendencia" if is_trend else "Reversión",
                    "score": score, "regime": REGIME_TEXT[int(regime[i])],
                    "entry_bar": i, "entry_time": int(t[i]), "signal_price": entry_px, "entry_price": fill_entry,
                    "sl": sl, "tp1": tp1, "tp2": tp2, "tp3": tp3, "dist_atr": dist / atr_[i] if atr_[i] > 0 else None,
                    "units": units, "notional": units * fill_entry, "leverage": units * fill_entry / cash,
                    "risk_cash": units * dist, "equity_before": cash,
                    "pnl": -entry_comm, "commission": entry_comm,
                }
                cash -= entry_comm
                events.append({"t": int(t[i]), "type": "entry", "dir": d_new, "price": entry_px, "score": score, "setup": trade["setup"]})

        # ── Niveles visibles y capital marcado a mercado ──
        if pos != 0:
            in_pos[i] = True
            lv["entry"][i] = entry_px
            lv["sl"][i] = sl
            lv["tp1"][i] = np.nan if tp1_hit else tp1
            lv["tp2"][i] = np.nan if tp2_hit else tp2
            lv["tp3"][i] = tp3
            eq_mtm[i] = cash + qty_rem * (c[i] - fill_entry) * pos
        else:
            eq_mtm[i] = cash

    open_trade = None
    if pos != 0:
        open_trade = dict(trade)
        open_trade.update(
            current_sl=sl, tp1_hit=tp1_hit, tp2_hit=tp2_hit, bars=n - 1 - entry_bar,
            unrealized=qty_rem * (c[-1] - fill_entry) * pos, units_open=qty_rem,
            trail_on=trail_on, **(_excursion(pos) if n - 1 > entry_bar else {"mfe_r": 0.0, "mae_r": 0.0}),
        )
    return {"trades": trades, "events": events, "levels": lv, "in_pos": in_pos, "equity": eq_mtm,
            "open_trade": open_trade, "final_cash": cash}


def hud_snapshot(df: pd.DataFrame, S: dict, sim: dict, p: Params, htf: str) -> dict:
    """Estado del panel en la última vela cerrada (equivalente al HUD del indicador)."""
    i = len(df) - 1
    reg = int(S["regime"][i])
    ot = sim["open_trade"]
    if ot:
        status = ("LARGO ACTIVO · " if ot["dir"] == 1 else "CORTO ACTIVO · ") + ot["setup"]
        status += " · TP2 ✓" if ot["tp2_hit"] else (" · TP1 ✓" if ot["tp1_hit"] else "")
    elif reg == 2:
        status = "BLOQUEADO · transición"
    elif reg == 3:
        status = "BLOQUEADO · vol. extrema"
    else:
        status = "ESPERANDO GATILLO"
    if not S["htf_active"]:
        htf_txt = "Desactivado"
    elif S["htf_bull"][i]:
        htf_txt = "ALCISTA"
    elif S["htf_bear"][i]:
        htf_txt = "BAJISTA"
    else:
        htf_txt = "NEUTRAL"
    is_mr = reg == 0
    pl = S["pillars_mr_long"] if is_mr else S["pillars_long"]
    ps = S["pillars_mr_short"] if is_mr else S["pillars_short"]
    last_entry = next((e for e in reversed(sim["events"]) if e["type"] == "entry"), None)
    rv = S["rvol"][i]
    return {
        "time": int(to_epoch_s(df.index[i:i + 1])[0]),
        "close": float(df["close"].iloc[i]),
        "regime": reg,
        "regime_text": REGIME_TEXT[reg],
        "adx": float(S["adx"][i]),
        "kama_slope": float(S["kama_slope"][i]),
        "htf": htf,
        "htf_text": htf_txt,
        "score_long": int(S["score_long"][i]),
        "score_short": int(S["score_short"][i]),
        "score_kind": "reversión" if is_mr else "tendencia",
        "min_score": p.min_score,
        "thr_long": float(S["thr_long"][i]),
        "thr_short": float(S["thr_short"][i]),
        "sess_ok": bool(S["sess_ok"][i]),
        "pillars_long": {k: float(v[i]) for k, v in pl.items()},
        "pillars_short": {k: float(v[i]) for k, v in ps.items()},
        "max_pts": float(S["max_pts"][i]),
        "atr": float(S["atr"][i]),
        "atr_pct": float(S["atr_pct"][i]),
        "atr_rank": None if np.isnan(S["atr_rank"][i]) else float(S["atr_rank"][i]),
        "vol_extrem": bool(S["vol_extrem"][i]),
        "squeeze": bool(S["sqz_on"][i]),
        "rvol": None if (rv != rv) else float(rv),
        "momentum_z": float(S["mz"][i]),
        "status": status,
        "open_trade": ot,
        "last_signal": last_entry,
    }
