"""Genera tests/fixtures/parity.json con la referencia PYTHON del motor CAE.

Las pruebas JavaScript (tests/parity.test.mjs en Node y tests/index.html en el navegador)
recalculan los mismos casos con js/engine.js y exigen resultados IDÉNTICOS bit a bit
(series completas por SHA-256 de sus float64; operaciones, eventos y métricas campo a campo).

Uso (solo para desarrollo; la web no necesita Python):
    pip install numpy pandas
    python dev/make_fixtures.py            # escribe tests/fixtures/parity.json
    python dev/make_fixtures.py --full DIR # además vuelca las series completas para depurar
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "dev" / "referencia-python"))
import engine as E  # noqa: E402
import metrics as M  # noqa: E402

ANNUAL = {"crypto": 365, "forex": 260, "commodity": 252, "index": 252, "stock": 252}
COSTS = {"crypto": (0.05, 0.02), "forex": (0.0, 0.006), "stock": (0.01, 0.02)}
HTF = {"1H": "4H", "4H": "1D", "1D": "1W"}
TF_SEC = {"1H": 3600, "4H": 14400, "1D": 86400}
MC_SIMS = 400


# ── Datos: decodifica js/demo-data.js exactamente como js/data.js ──────────────
def load_demo() -> pd.DataFrame:
    txt = (ROOT / "js" / "demo-data.js").read_text(encoding="utf-8")
    get = lambda k: re.search(rf'{k}:"([^"]*)"', txt).group(1)  # noqa: E731
    num = lambda k: int(re.search(rf"{k}:(\d+)", txt).group(1))  # noqa: E731
    dec = lambda s: np.array([int(x, 36) for x in s.split(",")], dtype=np.int64)  # noqa: E731
    t0, step, n = num("t0"), num("step"), num("n")
    C = np.cumsum(dec(get("c")))
    O, H, L, V = C + dec(get("o")), C + dec(get("h")), C + dec(get("l")), dec(get("v"))
    t = t0 + step * np.arange(n, dtype=np.int64)
    idx = pd.to_datetime(t, unit="s")
    return pd.DataFrame({"open": O / 100, "high": H / 100, "low": L / 100, "close": C / 100, "volume": V.astype(float)}, index=idx)


def resample(df: pd.DataFrame, tf: str) -> pd.DataFrame:
    if tf == "1H":
        return df
    rs = df.resample("4h", origin="epoch", label="left", closed="left") if tf == "4H" else df.resample("1D", label="left", closed="left")
    out = rs.agg(
        {"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"})
    return out.dropna(subset=["close"])


# ── Utilidades de comparación ───────────────────────────────────────────────
def h64(a) -> str:
    """SHA-256 de un vector float64 (NaN canónico, -0 → +0). Idéntico a tests/parity-lib.mjs."""
    x = np.array(a, dtype=np.float64).copy()
    x[np.isnan(x)] = np.nan
    x[x == 0] = 0.0
    b = x.astype("<f8").tobytes()
    # NaN canónico 0x7FF8000000000000
    arr = np.frombuffer(b, dtype="<u8").copy()
    arr[np.isnan(x)] = 0x7FF8000000000000
    return hashlib.sha256(arr.tobytes()).hexdigest()


def clean(o):
    if isinstance(o, dict):
        return {k: clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if isinstance(o, np.ndarray):
        return clean(o.tolist())
    if isinstance(o, (np.bool_,)):
        return bool(o)
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (float, np.floating)):
        f = float(o)
        return None if (f != f or f in (math.inf, -math.inf)) else f
    return o


def mc_index(sims: int, n: int) -> np.ndarray:
    """Índices de remuestreo deterministas (hash entero de 32 bits), replicados en JS."""
    s = np.arange(sims, dtype=np.uint64)[:, None]
    j = np.arange(n, dtype=np.uint64)[None, :]
    m = np.uint64(0xFFFFFFFF)
    h = ((s * np.uint64(2654435761)) & m) ^ ((j * np.uint64(2246822519)) & m)
    h ^= h >> np.uint64(15)
    h = (h * np.uint64(2654435761)) & m
    h ^= h >> np.uint64(13)
    return (h % np.uint64(n)).astype(np.int64)


SERIES = ["atr", "atr_pct", "atr_rank", "vol_extrem", "atr_ratio", "adx", "er", "kama", "kama_slope", "regime",
          "htf_state", "htf_bull", "htf_bear", "htf_ema", "last_ph", "last_pl", "bos_up", "bos_dn", "sweep_low",
          "sweep_high", "mr_sweep_low", "mr_sweep_high", "bull_struct", "bear_struct", "fvg_up", "fvg_dn", "mz", "zp",
          "sqz_on", "rvol", "vol_avail", "clv", "score_tl", "score_ts", "score_ml", "score_ms", "score_long",
          "score_short", "sig_tl", "sig_ts", "sig_ml", "sig_ms", "long_sig", "short_sig", "dist_l", "dist_s", "max_pts",
          "sess_ok", "wick_l", "wick_s", "spread_bad", "thr_long", "thr_short"]
# Series que usan log/exp de la librería matemática (glibc ≠ V8 en el último bit): se comparan
# con tolerancia relativa ≤ 1e-12 sobre ~1500 muestras. Todo lo que depende de ellas es exacto.
TOL_SERIES = ["spread_est"]


def run_case(case: dict, base: pd.DataFrame, full_dir: Path | None) -> dict:
    df = resample(base, case["tf"])
    if case.get("last"):
        df = df.iloc[-case["last"]:]
    if case.get("scale"):
        df = df.copy()
        for k in ("open", "high", "low", "close"):
            df[k] = df[k] * case["scale"]
    if case.get("floor10"):                    # precios en múltiplos de 10 → muchos empates exactos
        df = df.copy()
        for k in ("open", "high", "low", "close"):
            df[k] = np.floor(df[k] / 10) * 10
    if case.get("no_volume"):
        df = df.copy()
        df["volume"] = 0.0
    if case.get("sessions"):                   # mercado con horario: lunes-viernes, 13:00-20:59 UTC
        keep = (df.index.dayofweek < 5) & (df.index.hour >= 13) & (df.index.hour <= 20)
        df = df[keep]
    p = E.Params.from_dict(case["params"])
    comm, slip = COSTS[case["cls"]]
    htf = HTF[case["tf"]]
    S = E.compute_signals(df, p, htf)
    sim = E.simulate(df, S, p, comm, slip)
    times = E.to_epoch_s(df.index)
    close = df["close"].to_numpy(float)
    trades = sim["trades"]
    stats = M.trade_stats(trades)
    eqs = M.equity_stats(times, sim["equity"], close, p.equity, ANNUAL[case["cls"]], sim["in_pos"])
    bh, dd = eqs.pop("bh_series"), eqs.pop("dd_series")
    split = M.split_stats(trades, times, case.get("oos", 30.0))
    brk = M.breakdown(trades)
    mc = M.monte_carlo(trades, idx=mc_index(MC_SIMS, len(trades))) if len(trades) >= 10 else None
    checks = M.verdict(stats, split, mc)
    hud = E.hud_snapshot(df, S, sim, p, htf)

    series = {k: S[k] for k in SERIES}
    for grp in ("pillars_long", "pillars_short", "pillars_mr_long", "pillars_mr_short"):
        for k, v in S[grp].items():
            series[f"{grp}.{k}"] = v
    for k, v in sim["levels"].items():
        series[f"level.{k}"] = v
    series["equity"] = sim["equity"]
    series["in_pos"] = sim["in_pos"]
    series["bh"] = bh
    series["dd"] = dd
    data_cols = {k: df[k].to_numpy(float) for k in ("open", "high", "low", "close", "volume")}
    data_cols["time"] = times.astype(float)

    if full_dir:
        full_dir.mkdir(parents=True, exist_ok=True)
        (full_dir / f"{case['name']}.json").write_text(json.dumps(clean({k: np.asarray(v, float) for k, v in series.items()})))

    return clean({
        "name": case["name"], "desc": case["desc"], "tf": case["tf"], "cls": case["cls"], "params": case["params"],
        "last": case.get("last"), "scale": case.get("scale"), "no_volume": case.get("no_volume", False), "floor10": case.get("floor10", False),
        "sessions": case.get("sessions", False),
        "oos": case.get("oos", 30.0), "bars": len(df),
        "data_hash": {k: h64(v) for k, v in data_cols.items()},
        "series_hash": {k: h64(v) for k, v in series.items()},
        "series_tol": {k: {"stride": max(1, len(df) // 1500),
                           "values": [None if x != x else float(x) for x in np.asarray(S[k], float)[::max(1, len(df) // 1500)]]}
                       for k in TOL_SERIES},
        "trades": trades, "events": sim["events"], "open_trade": sim["open_trade"], "final_cash": sim["final_cash"],
        "stats": stats, "equity_stats": eqs, "split": split, "breakdown": brk, "verdict": checks,
        "hud": hud, "monte_carlo": mc, "mc_sims": MC_SIMS,
    })


CASES = [
    {"name": "A_1H_defecto", "desc": "Demo 1H completo (26 298 velas), parámetros por defecto, costes cripto", "tf": "1H", "cls": "crypto", "params": {}},
    {"name": "B_4H_htf_obligatoria", "desc": "Demo 4H · HTF obligatoria · solo tendencia · stop por estructura · umbral 60",
     "tf": "4H", "cls": "crypto", "params": {"htf_mode": "Obligatoria (alineada)", "mode": "Solo tendencia", "sl_mode": "Estructura", "min_score": 60}},
    {"name": "C_1D_sin_htf_sin_volumen", "desc": "Demo diario · HTF desactivada · sin volumen (renormalización) · costes forex · umbral 55",
     "tf": "1D", "cls": "forex", "no_volume": True, "params": {"htf_mode": "Desactivado", "min_score": 55}},
    {"name": "D_1H_parametros_alterados", "desc": "Últimas 9000 velas 1H · longitudes y gestión alteradas · solo reversión · stop ATR",
     "tf": "1H", "cls": "crypto", "last": 9000, "oos": 40.0,
     "params": {"atr_len": 10, "adx_len": 20, "bb_len": 25, "sig_len": 40, "mom_len": 8, "piv_len": 3, "range_len": 15,
                "tp1_pct": 50, "tp2_pct": 25, "be": False, "trail": False, "inval": False, "time_stop": 0, "risk_pct": 2.0,
                "max_lev": 1.5, "mode": "Solo reversión", "sl_mode": "ATR", "sl_atr": 1.5, "min_score": 60, "vol_plen": 200,
                "htf_mode": "Solo puntuación", "kama_slow": 40, "er_len": 14}},
    {"name": "E_1H_precio_bajo_cortos", "desc": "Últimas 6000 velas 1H escaladas a ~1.0 (tick 1e-5) · solo cortos · costes acciones",
     "tf": "1H", "cls": "stock", "last": 6000, "scale": 1 / 30000,
     "params": {"direction": "Solo cortos", "min_score": 60, "vol_block": False, "use_sweep": False}},
 {"name": "G_1H_sesiones_invest_hibrido",
     "desc": "Mercado con horario (L-V 13-21 UTC) · Invest solo largos · salida híbrida · sesión/hora/mecha · umbral adaptativo",
     "tf": "1H", "cls": "stock", "sessions": True,
     "params": {"account_mode": "Invest (solo largos, sin apalancamiento)", "exit_mode": "Híbrido (TP1 + trailing ATR)",
                "sess_skip_open": 1, "sess_block": "20", "wick_max": 0.6, "thr_adapt": True, "min_score": 60, "max_lev": 3.0}},
    {"name": "H_4H_trailing_spread",
     "desc": "Demo 4H · trailing ATR sin TP (activación 1R, 2.5 ATR) · penalización por spread implícito · umbral adaptativo",
     "tf": "4H", "cls": "crypto",
     "params": {"exit_mode": "Trailing ATR (sin TP)", "trail_act_r": 1.0, "trail_atr": 2.5, "spread_max": 0.12,
                "thr_adapt": True, "thr_vol_rank": 70.0, "min_score": 60, "pen_pts": 15}},
    {"name": "I_1D_hibrido_sin_be",
     "desc": "Demo diario · salida híbrida sin BE · HTF solo puntuación · umbral adaptativo · mechas · costes forex",
     "tf": "1D", "cls": "forex",
     "params": {"exit_mode": "Híbrido (TP1 + trailing ATR)", "be": False, "htf_mode": "Solo puntuación", "thr_adapt": True,
                "thr_htf_adj": 10, "wick_max": 0.8, "min_score": 55, "trail_act_r": 2.0}},
 {"name": "F_1H_empates", "desc": "Últimas 8000 velas 1H con precios en múltiplos de 10 (empates exactos en pivotes, rangos y cruces)",
     "tf": "1H", "cls": "crypto", "last": 8000, "floor10": True, "params": {"min_score": 60}},
]


def main():
    full_dir = Path(sys.argv[sys.argv.index("--full") + 1]) if "--full" in sys.argv else None
    base = load_demo()
    out = {"generator": "dev/make_fixtures.py", "numpy": np.__version__, "pandas": pd.__version__, "cases": []}
    for case in CASES:
        r = run_case(case, base, full_dir)
        print(f"{case['name']:28s} velas={r['bars']:6d} operaciones={len(r['trades']):4d}")
        out["cases"].append(r)
    dest = ROOT / "tests" / "fixtures" / "parity.json"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(out, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    print(dest, dest.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
