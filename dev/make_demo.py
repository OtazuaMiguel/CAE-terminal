"""Genera js/demo-data.js: 3 años de velas 1H SIMULADAS (no es un mercado real).

Se ejecuta una sola vez (ya está generado). Necesita numpy y pandas.
  python dev/make_demo.py
Codificación compacta: precios en centésimas (enteros); el cierre va en diferencias
respecto al cierre anterior y apertura/máximo/mínimo como diferencias respecto al cierre.
"""
import json, sys
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
END = pd.Timestamp("2026-11-30 23:00:00")      # fecha fija: el demo es reproducible
YEARS, SEC, SEED, START = 3, 3600, 7, 30000.0


def synthetic(n, seed=SEED, start_price=START):
    rng = np.random.default_rng(seed)
    scale = np.sqrt(SEC / 86400.0)
    base_vol = 0.03 * scale
    regimes, state = [], 0
    while len(regimes) < n:
        regimes.extend([state] * int(rng.integers(80, 400)))
        state = int(rng.choice([0, 1, 2, 3], p=[0.3, 0.3, 0.3, 0.1]))
    regimes = np.array(regimes[:n])
    logp = np.empty(n); logp[0] = np.log(start_price); anchor = logp[0]
    for i in range(1, n):
        r = regimes[i]
        if r == 0: mu, vol = 0.25 * base_vol, base_vol
        elif r == 1: mu, vol = -0.25 * base_vol, base_vol
        elif r == 2: mu, vol = -0.05 * (logp[i - 1] - anchor), 0.8 * base_vol
        else: mu, vol = 0.0, 2.5 * base_vol
        if r != 2: anchor = logp[i - 1]
        logp[i] = logp[i - 1] + mu + vol * rng.standard_t(5) / np.sqrt(5 / 3)
    close = np.exp(logp)
    open_ = np.empty(n); open_[0] = close[0]
    open_[1:] = close[:-1] * (1 + rng.normal(0, base_vol * 0.05, n - 1))
    wick = np.abs(rng.normal(0, base_vol * 0.6, n))
    high = np.maximum(open_, close) * (1 + wick * rng.random(n))
    low = np.minimum(open_, close) * (1 - wick * rng.random(n))
    ret = np.abs(np.diff(logp, prepend=logp[0]))
    volume = 1000 * (1 + 4 * ret / base_vol) * rng.lognormal(0, 0.35, n)
    return open_, high, low, close, volume


def main():
    n = int(YEARS * 365.25 * 24)
    o, h, l, c, v = synthetic(n)
    C = np.round(c * 100).astype(np.int64)
    O = np.round(o * 100).astype(np.int64)
    H = np.maximum(np.round(h * 100).astype(np.int64), np.maximum(O, C))
    L = np.minimum(np.round(l * 100).astype(np.int64), np.minimum(O, C))
    V = np.round(v).astype(np.int64)
    t0 = int((END - pd.Timedelta(hours=n - 1) - pd.Timestamp("1970-01-01")) // pd.Timedelta(seconds=1))
    dc = np.diff(C, prepend=0)
    b36 = lambda a: ",".join(np.base_repr(int(x), 36).lower() for x in a)
    js = (
        "// Datos de DEMOSTRACIÓN · 3 años de velas de 1 hora SIMULADAS (no representan ningún mercado real).\n"
        "// Generado por dev/make_demo.py (semilla 7). Codificación: enteros en base 36, precios en centésimas.\n"
        "// c = diferencias del cierre · o/h/l = diferencia respecto al cierre · v = volumen.\n"
        f"export const DEMO_RAW = {{t0:{t0},step:3600,n:{n},\n"
        f"c:\"{b36(dc)}\",\no:\"{b36(O - C)}\",\nh:\"{b36(H - C)}\",\nl:\"{b36(L - C)}\",\nv:\"{b36(V)}\"}};\n"
    )
    out = ROOT / "js" / "demo-data.js"
    out.write_text(js, encoding="utf-8")
    print(out, len(js) // 1024, "KB", n, "velas")


if __name__ == "__main__":
    main()
