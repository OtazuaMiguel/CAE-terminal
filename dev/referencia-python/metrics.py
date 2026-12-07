"""Métricas de rendimiento, validación estadística y Monte Carlo."""
from __future__ import annotations

import math

import numpy as np
import pandas as pd


def _p_value_one_sided(mean: float, std: float, n: int) -> float | None:
    """p-valor (una cola) de H0: media ≤ 0. Aproximación normal del estadístico t (n ≥ 30)."""
    if n < 2 or std <= 0:
        return None
    t = mean / (std / math.sqrt(n))
    return 0.5 * math.erfc(t / math.sqrt(2))


def fmean(a) -> float:
    """Media con suma exactamente redondeada (misma que js/metrics.js)."""
    a = list(map(float, a))
    return math.fsum(a) / len(a)


def fstd(a, ddof: int = 1) -> float:
    a = list(map(float, a))
    m = math.fsum(a) / len(a)
    return math.sqrt(math.fsum((v - m) * (v - m) for v in a) / (len(a) - ddof))


def _streak(losses: list[bool]) -> int:
    best = cur = 0
    for x in losses:
        cur = cur + 1 if x else 0
        best = max(best, cur)
    return best


def trade_stats(trades: list[dict]) -> dict:
    n = len(trades)
    if n == 0:
        return {"n": 0}
    r = np.array([t["r_net"] for t in trades])
    pnl = np.array([t["pnl"] for t in trades])
    wins = r > 0
    gp = math.fsum(pnl[pnl > 0].tolist())
    gl = -math.fsum(pnl[pnl <= 0].tolist())
    std = fstd(r, 1) if n > 1 else 0.0
    mean = fmean(r)
    return {
        "n": n,
        "win_rate": float(wins.mean() * 100),
        "avg_win_r": fmean(r[wins]) if wins.any() else 0.0,
        "avg_loss_r": fmean(r[~wins]) if (~wins).any() else 0.0,
        "expectancy_r": mean,
        "total_r": math.fsum(r.tolist()),
        "profit_factor": float(gp / gl) if gl > 0 else None,
        "net_pnl": math.fsum(pnl.tolist()),
        "best_r": float(r.max()),
        "worst_r": float(r.min()),
        "max_loss_streak": _streak(list(~wins)),
        "avg_bars": fmean([t["bars"] for t in trades]),
        "sqn": float(math.sqrt(min(n, 100)) * mean / std) if std > 0 else None,
        "t_stat": float(mean / (std / math.sqrt(n))) if std > 0 else None,
        "p_value": _p_value_one_sided(mean, std, n),
    }


def equity_stats(times: np.ndarray, equity: np.ndarray, close: np.ndarray, initial: float, ann_days: int, in_pos: np.ndarray) -> dict:
    idx = pd.to_datetime(times, unit="s")
    eq = pd.Series(equity, index=idx)
    daily = eq.resample("1D").last().dropna()
    rets = daily.pct_change().dropna()
    sharpe = sortino = None
    rv = rets.to_numpy()
    if len(rv) > 10 and fstd(rv) > 0:
        sharpe = float(fmean(rv) / fstd(rv) * math.sqrt(ann_days))
        downside = rv[rv < 0]
        if len(downside) > 1 and fstd(downside) > 0:
            sortino = float(fmean(rv) / math.sqrt(fmean(downside * downside)) * math.sqrt(ann_days))
    peak = np.maximum.accumulate(equity)
    dd = equity / peak - 1.0
    years = max((idx[-1] - idx[0]).days / 365.25, 1e-9)
    final = float(equity[-1])
    cagr = (final / initial) ** (1 / years) - 1 if final > 0 else -1.0
    bh = close / close[0] * initial
    bh_dd = bh / np.maximum.accumulate(bh) - 1.0
    max_dd = float(dd.min() * 100)
    return {
        "initial": initial,
        "final_equity": final,
        "total_return_pct": (final / initial - 1) * 100,
        "cagr_pct": cagr * 100,
        "max_dd_pct": max_dd,
        "calmar": (cagr * 100 / abs(max_dd)) if max_dd < 0 else None,
        "sharpe": sharpe,
        "sortino": sortino,
        "exposure_pct": float(in_pos.sum() / len(in_pos) * 100),
        "years": years,
        "bh_return_pct": float((bh[-1] / initial - 1) * 100),
        "bh_max_dd_pct": float(bh_dd.min() * 100),
        "dd_series": dd * 100,
        "bh_series": bh,
    }


def split_stats(trades: list[dict], times: np.ndarray, oos_pct: float) -> dict:
    """Divide por fecha: primer (100-oos)% del histórico = in-sample; resto = out-of-sample."""
    n = len(times)
    cut_i = int(n * (1 - oos_pct / 100.0))
    cut_i = min(max(cut_i, 1), n - 1)
    cut_t = int(times[cut_i])
    is_tr = [t for t in trades if t["entry_time"] < cut_t]
    oos_tr = [t for t in trades if t["entry_time"] >= cut_t]
    return {"cut_time": cut_t, "oos_pct": oos_pct, "in_sample": trade_stats(is_tr), "out_of_sample": trade_stats(oos_tr)}


def breakdown(trades: list[dict]) -> dict:
    groups = {
        "Largos": [t for t in trades if t["dir"] == 1],
        "Cortos": [t for t in trades if t["dir"] == -1],
        "Tendencia": [t for t in trades if t["setup"] == "Tendencia"],
        "Reversión": [t for t in trades if t["setup"] == "Reversión"],
    }
    out = {k: trade_stats(v) for k, v in groups.items()}
    reasons: dict[str, int] = {}
    for t in trades:
        reasons[t["reason"]] = reasons.get(t["reason"], 0) + 1
    out["exit_reasons"] = reasons
    return out


def monte_carlo(trades: list[dict], sims: int = 5000, seed: int = 42, idx: np.ndarray | None = None) -> dict | None:
    """Remuestreo con reemplazo de las operaciones (bootstrap).

    Devuelve la distribución del drawdown máximo (en % de capital con interés
    compuesto y en R), de la racha de pérdidas y del resultado final.
    """
    n = len(trades)
    if n < 10:
        return None
    r = np.array([t["r_net"] for t in trades])
    ret = np.array([t["ret_pct"] for t in trades]) / 100.0
    if idx is None:
        rng = np.random.default_rng(seed)
        sims = int(min(max(sims, 500), 20000))
        idx = rng.integers(0, n, size=(sims, n))
    else:                                   # índices inyectados (pruebas de paridad con JS)
        sims = idx.shape[0]

    # Capital compuesto
    growth = np.cumprod(1.0 + ret[idx], axis=1)
    peak = np.maximum.accumulate(np.maximum(growth, 1.0), axis=1)
    dd_pct = ((1.0 - growth / peak).max(axis=1)) * 100.0
    final_pct = (growth[:, -1] - 1.0) * 100.0

    # En R (aditivo)
    cum_r = np.cumsum(r[idx], axis=1)
    peak_r = np.maximum.accumulate(np.maximum(cum_r, 0.0), axis=1)
    dd_r = (peak_r - cum_r).max(axis=1)

    # Rachas de pérdidas (vectorizado por columnas)
    losses = r[idx] <= 0
    cur = np.zeros(sims, dtype=int)
    best = np.zeros(sims, dtype=int)
    for j in range(n):
        cur = np.where(losses[:, j], cur + 1, 0)
        best = np.maximum(best, cur)

    # Abanico de trayectorias (percentiles por número de operación)
    step = max(1, n // 150)
    cols = np.arange(0, n, step)
    if cols[-1] != n - 1:
        cols = np.append(cols, n - 1)
    fan = {
        "x": (cols + 1).tolist(),
        "p5": ((np.percentile(growth[:, cols], 5, axis=0) - 1) * 100).tolist(),
        "p50": ((np.percentile(growth[:, cols], 50, axis=0) - 1) * 100).tolist(),
        "p95": ((np.percentile(growth[:, cols], 95, axis=0) - 1) * 100).tolist(),
    }
    real_growth = np.cumprod(1.0 + ret)
    fan["real"] = ((real_growth[cols] - 1) * 100).tolist()

    hist_counts, hist_edges = np.histogram(dd_pct, bins=30)
    pct = lambda a, q: float(np.percentile(a, q))  # noqa: E731
    return {
        "sims": sims,
        "trades": n,
        "dd_pct": {"p50": pct(dd_pct, 50), "p95": pct(dd_pct, 95), "p99": pct(dd_pct, 99)},
        "dd_r": {"p50": pct(dd_r, 50), "p95": pct(dd_r, 95), "p99": pct(dd_r, 99)},
        "loss_streak": {"p50": pct(best, 50), "p95": pct(best, 95), "p99": pct(best, 99)},
        "final_pct": {"p5": pct(final_pct, 5), "p50": pct(final_pct, 50), "p95": pct(final_pct, 95)},
        "prob_loss": float((final_pct <= 0).mean() * 100),
        "hist": {"counts": hist_counts.tolist(), "edges": hist_edges.tolist()},
        "fan": fan,
    }


def verdict(stats: dict, split: dict, mc: dict | None) -> list[dict]:
    """Criterios mínimos del protocolo de validación."""
    n = stats.get("n", 0)
    pf = stats.get("profit_factor")
    pv = stats.get("p_value")
    oos = split.get("out_of_sample", {})
    checks = [
        {"ok": n >= 100, "text": f"Muestra ≥ 100 operaciones ({n})"},
        {"ok": pf is not None and pf >= 1.3, "text": f"Profit Factor ≥ 1.30 tras costes ({pf:.2f})" if pf is not None else "Profit Factor ≥ 1.30 (sin pérdidas o sin datos)"},
        {"ok": stats.get("expectancy_r", 0) >= 0.15, "text": f"Expectativa ≥ +0.15R ({stats.get('expectancy_r', 0):+.2f}R)"},
        {"ok": pv is not None and pv < 0.05, "text": f"Media > 0 estadísticamente (p = {pv:.4f})" if pv is not None else "Media > 0 estadísticamente (sin datos)"},
        {"ok": mc is not None and mc["final_pct"]["p5"] > 0, "text": "Percentil 5 del Monte Carlo en positivo" + (f" ({mc['final_pct']['p5']:+.1f}%)" if mc else "")},
        {"ok": oos.get("n", 0) >= 20 and oos.get("expectancy_r", -1) > 0, "text": f"Out-of-sample positivo con ≥ 20 operaciones ({oos.get('n', 0)} ops, {oos.get('expectancy_r', 0):+.2f}R)"},
    ]
    return checks
