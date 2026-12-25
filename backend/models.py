"""Stage B (Tasks 01, 02, 08): Versioned multi-model dynamic selection & ensemble,
causal manager drift / CUSUM change-point detection, and implied factor exposure
(NNLS, Elastic Net, Kalman Filter with confidence intervals & unexplained residual share).
Pure numpy + stdlib only; strictly causal (only settled T-1 outcomes update T weights)."""
from __future__ import annotations

import math
from statistics import mean
import numpy as np

ACTIVE_CODES = ("024481", "007491", "016874")
INDEX_CODES = ("020900", "017470")

FACTOR_LABELS = {
    "sh515880": "通信设备",
    "sh588200": "科创芯片",
    "sz159995": "国证芯片",
    "sh515260": "软件信息",
    "sz159915": "创业板指",
    "sh510300": "沪深300",
    "sh512100": "中证1000",
}

# Restricted 6-ETF interpretable factor set for Task 08 (avoids collinearity between 588200 & 159995)
EXPOSURE_FACTORS = ("sh515880", "sh588200", "sh515260", "sz159915", "sh510300", "sh512100")

MODEL_CATALOG = [
    {"id": "mdl-etf-ridge-v1", "label": "ETF岭回归基准", "window": 60, "kind": "fixed"},
    {"id": "mdl-qtr-fixed-v1", "label": "季报固定权重融合", "window": 60, "kind": "fixed"},
    {"id": "mdl-dyn-stock-v1", "label": "动态个股有界权重", "window": 40, "kind": "adaptive"},
    {"id": "mdl-short-reg-v1", "label": "短周期20日快速回归", "window": 20, "kind": "short"},
    {"id": "mdl-dyn-sel-v1", "label": "因果动态择优", "window": 20, "kind": "selector"},
    {"id": "mdl-dyn-ens-v1", "label": "因果加权集成", "window": 20, "kind": "ensemble"},
]


def _p90(values: list[float]) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    idx = max(0, math.ceil(0.9 * len(ordered)) - 1)
    return round(float(ordered[idx]), 4)


def window_metrics(records: list[tuple[float, float]], expected_days: int) -> dict | None:
    """Compute MAE, RMSE, P90, direction accuracy, signed bias and coverage over settled pairs (pred, actual)."""
    if expected_days <= 0:
        return None
    n = len(records)
    if n == 0:
        return {
            "count": 0, "expected": expected_days, "coverage": 0.0,
            "mae": None, "rmse": None, "p90": None, "directionAcc": None, "bias": None,
        }
    abs_errs = [abs(p - a) for p, a in records]
    sq_errs = [(p - a) ** 2 for p, a in records]
    signed = [p - a for p, a in records]
    non_flat = [(p, a) for p, a in records if abs(a) >= 0.05]
    dir_acc = (sum(1 for p, a in non_flat if (p >= 0) == (a >= 0)) / len(non_flat)) if non_flat else None
    return {
        "count": n,
        "expected": expected_days,
        "coverage": round(n / expected_days, 4),
        "mae": round(sum(abs_errs) / n, 4),
        "rmse": round(math.sqrt(sum(sq_errs) / n), 4),
        "p90": _p90(abs_errs),
        "directionAcc": round(dir_acc, 4) if dir_acc is not None else None,
        "bias": round(sum(signed) / n, 4),
    }


def _weighted_ridge(x: np.ndarray, y: np.ndarray, halflife: float | None, lam: float) -> np.ndarray:
    n, k = x.shape
    if halflife:
        w = 0.5 ** (np.arange(n - 1, -1, -1) / halflife)
        w = w / w.mean()
    else:
        w = np.ones(n)
    rw = np.sqrt(w)
    bx = x * rw[:, None]
    by = y * rw
    return np.linalg.solve(bx.T @ bx + lam * np.eye(k), bx.T @ by)


def fit_nnls_ridge(x: np.ndarray, y: np.ndarray, lam: float = 2.0, max_sum: float = 1.15) -> np.ndarray:
    """Projected gradient descent for non-negative constrained regression with optional exposure cap."""
    n, k = x.shape
    xtx = (x.T @ x) / n + (lam / n) * np.eye(k)
    xty = (x.T @ y) / n
    lip = float(np.linalg.norm(xtx, ord=2)) + 1e-8
    step = 1.0 / lip
    beta = np.full(k, 1.0 / k)
    for _ in range(180):
        grad = xtx @ beta - xty
        cand = np.maximum(0.0, beta - step * grad)
        s = cand.sum()
        if s > max_sum:
            # Euclidean projection onto simplex {b >= 0, sum(b) <= max_sum}
            u = np.sort(cand)[::-1]
            cssv = np.cumsum(u) - max_sum
            ind = np.arange(1, k + 1)
            cond = u - cssv / ind > 0
            rho = int(ind[cond][-1])
            theta = float(cssv[cond][-1] / rho)
            cand = np.maximum(0.0, cand - theta)
        if float(np.max(np.abs(cand - beta))) < 1e-6:
            beta = cand
            break
        beta = cand
    return beta


def fit_elastic_net(x: np.ndarray, y: np.ndarray, alpha: float = 0.08, l1_ratio: float = 0.5) -> np.ndarray:
    """Coordinate descent for Elastic Net: 1/(2n)||y - Xb||^2 + alpha*(l1*||b||_1 + (1-l1)/2*||b||_2^2)."""
    n, k = x.shape
    beta = np.zeros(k)
    l1 = alpha * l1_ratio
    l2 = alpha * (1.0 - l1_ratio)
    col_sq = np.sum(x * x, axis=0) / n + l2
    residual = y.copy()
    for _ in range(120):
        max_delta = 0.0
        for j in range(k):
            if col_sq[j] <= 1e-12:
                continue
            old = beta[j]
            rho = float(np.dot(x[:, j], residual) / n) + old * (col_sq[j] - l2)
            if rho > l1:
                new = (rho - l1) / col_sq[j]
            elif rho < -l1:
                new = (rho + l1) / col_sq[j]
            else:
                new = 0.0
            new = float(np.clip(new, -0.5, 1.35))
            if new != old:
                residual -= (new - old) * x[:, j]
                beta[j] = new
                max_delta = max(max_delta, abs(new - old))
        if max_delta < 1e-6:
            break
    return beta


def run_kalman_exposure(x: np.ndarray, y: np.ndarray, q_var: float = 0.0012, r_var: float = 0.35) -> dict:
    """Causal linear Kalman Filter for time-varying factor exposures:
    State: beta_t = beta_{t-1} + eta_t, eta ~ N(0, q_var * I)
    Obs:   y_t = x_t' beta_t + eps_t, eps ~ N(0, r_var)
    Returns 1-step-ahead causal predictions, posterior state trajectory and 90% CI."""
    n, k = x.shape
    beta = np.full(k, 1.0 / k)
    p_cov = np.eye(k) * 0.25
    q_mat = np.eye(k) * q_var
    preds = np.zeros(n)
    states = np.zeros((n, k))
    stds = np.zeros((n, k))
    for t in range(n):
        # Predict at t given t-1
        p_prior = p_cov + q_mat
        xt = x[t]
        y_hat = float(xt @ beta)
        preds[t] = y_hat
        states[t] = beta
        stds[t] = np.sqrt(np.maximum(1e-12, np.diag(p_prior)))
        # Update after observing settled y[t]
        s_var = float(xt @ p_prior @ xt) + r_var
        gain = (p_prior @ xt) / s_var
        err = float(y[t] - y_hat)
        beta = np.clip(beta + gain * err, -0.35, 1.35)
        p_cov = (np.eye(k) - np.outer(gain, xt)) @ p_prior
    # Final posterior after full window for T+1 forecast
    p_next = p_cov + q_mat
    next_std = np.sqrt(np.maximum(1e-12, np.diag(p_next)))
    return {
        "preds": preds,
        "states": states,
        "stds": stds,
        "nextBeta": beta,
        "nextStd": next_std,
    }


def evaluate_implied_exposures(code: str, daily_rows: list, prices: dict) -> dict | None:
    """Task 08: Compare NNLS, Elastic Net, Kalman Filter and Current Ridge across 20/40/60d windows,
    reporting factor stability, out-of-sample MAE/RMSE, 90% CI, and unexplained residual exposure."""
    if code not in ACTIVE_CODES:
        return None
    usable = [
        (day, nav) for day, nav, *_ in daily_rows
        if all(day in prices.get(sym, {}) for sym in EXPOSURE_FACTORS)
    ]
    if len(usable) < 130:
        return None
    dates = [d for d, _ in usable[1:]]
    y = np.array([(b / a - 1.0) * 100.0 for (_, a), (_, b) in zip(usable, usable[1:])], dtype=float)
    x = np.column_stack([
        np.array([(prices[sym][usable[i + 1][0]] / prices[sym][usable[i][0]] - 1.0) * 100.0
                  for i in range(len(usable) - 1)], dtype=float)
        for sym in EXPOSURE_FACTORS
    ])
    mask = np.isfinite(y) & np.all(np.isfinite(x), axis=1) & (np.abs(y) <= 21) & np.all(np.abs(x) <= 21, axis=1)
    y = y[mask]
    x = x[mask]
    dates = [d for d, ok in zip(dates, mask) if ok]
    n, k = x.shape
    if n < 120:
        return None

    eval_start = max(60, n - 180)
    kalman_full = run_kalman_exposure(x, y)

    methods = {}
    for method in ("nnls", "elastic_net", "current_ridge"):
        by_win = {}
        for win in (20, 40, 60):
            oos_errs = []
            prev_b = None
            turnovers = []
            last_betas = []
            for t in range(eval_start, n):
                xw = x[t - win:t]
                yw = y[t - win:t]
                if method == "nnls":
                    b = fit_nnls_ridge(xw, yw, lam=2.5)
                elif method == "elastic_net":
                    b = fit_elastic_net(xw, yw, alpha=0.08, l1_ratio=0.5)
                else:
                    b = _weighted_ridge(xw, yw, halflife=25.0 if win >= 40 else 12.0, lam=10.0)
                pred = float(x[t] @ b)
                oos_errs.append(float(y[t] - pred))
                if prev_b is not None:
                    turnovers.append(float(np.sum(np.abs(b - prev_b))))
                prev_b = b
                if t >= n - 30:
                    last_betas.append(b)
            abs_e = [abs(e) for e in oos_errs]
            y_oos = y[eval_start:]
            ss_res = float(np.sum(np.square(oos_errs)))
            ss_tot = float(np.sum(np.square(y_oos - np.mean(y_oos))))
            r2_oos = max(0.0, 1.0 - ss_res / max(ss_tot, 1e-8))
            b_arr = np.array(last_betas)
            b_mean = prev_b
            b_sd = np.std(b_arr, axis=0, ddof=1) if len(b_arr) > 2 else np.zeros(k)
            by_win[str(win)] = {
                "window": win,
                "samples": len(oos_errs),
                "oosMae": round(float(np.mean(abs_e)), 4),
                "oosRmse": round(float(math.sqrt(np.mean(np.square(oos_errs)))), 4),
                "oosP90": _p90(abs_e),
                "turnoverL1": round(float(np.mean(turnovers)), 4) if turnovers else 0.0,
                "explainedR2Pct": round(r2_oos * 100.0, 2),
                "unexplainedSharePct": round((1.0 - r2_oos) * 100.0, 2),
                "residualVolAnnPct": round(float(np.std(oos_errs, ddof=1) * math.sqrt(252)), 2),
                "exposures": [
                    {
                        "symbol": sym,
                        "name": FACTOR_LABELS[sym],
                        "weight": round(float(b_mean[j]), 4),
                        "ci90": [round(float(b_mean[j] - 1.645 * b_sd[j]), 4),
                                 round(float(b_mean[j] + 1.645 * b_sd[j]), 4)],
                    }
                    for j, sym in enumerate(EXPOSURE_FACTORS)
                ],
            }
        methods[method] = by_win

    # Kalman Filter summary (state-space recursive estimator)
    kf_errs = [float(y[t] - kalman_full["preds"][t]) for t in range(eval_start, n)]
    kf_abs = [abs(e) for e in kf_errs]
    kf_turn = [
        float(np.sum(np.abs(kalman_full["states"][t] - kalman_full["states"][t - 1])))
        for t in range(eval_start + 1, n)
    ]
    y_oos = y[eval_start:]
    kf_r2 = max(0.0, 1.0 - float(np.sum(np.square(kf_errs))) / max(float(np.sum(np.square(y_oos - np.mean(y_oos)))), 1e-8))
    nb = kalman_full["nextBeta"]
    ns = kalman_full["nextStd"]
    methods["kalman"] = {
        "stateSpace": {
            "samples": len(kf_errs),
            "oosMae": round(float(np.mean(kf_abs)), 4),
            "oosRmse": round(float(math.sqrt(np.mean(np.square(kf_errs)))), 4),
            "oosP90": _p90(kf_abs),
            "turnoverL1": round(float(np.mean(kf_turn)), 4) if kf_turn else 0.0,
            "explainedR2Pct": round(kf_r2 * 100.0, 2),
            "unexplainedSharePct": round((1.0 - kf_r2) * 100.0, 2),
            "residualVolAnnPct": round(float(np.std(kf_errs, ddof=1) * math.sqrt(252)), 2),
            "exposures": [
                {
                    "symbol": sym,
                    "name": FACTOR_LABELS[sym],
                    "weight": round(float(nb[j]), 4),
                    "ci90": [round(float(nb[j] - 1.645 * ns[j]), 4),
                             round(float(nb[j] + 1.645 * ns[j]), 4)],
                }
                for j, sym in enumerate(EXPOSURE_FACTORS)
            ],
        }
    }

    # Pick recommended interpretable display summary (NNLS 40d for stability + physical non-negativity)
    primary = methods["nnls"]["40"]
    return {
        "code": code,
        "asOf": dates[-1],
        "disclaimer": "模型推测暴露：仅反映历史日收益对公开 ETF 因子的统计回归敏感度，非实际持仓仓位，亦不代表知晓基金经理真实买卖。",
        "factors": [{"symbol": s, "name": FACTOR_LABELS[s]} for s in EXPOSURE_FACTORS],
        "primaryMethod": "nnls_40d",
        "primaryExposures": primary["exposures"],
        "unexplainedSharePct": primary["unexplainedSharePct"],
        "residualVolAnnPct": primary["residualVolAnnPct"],
        "methods": methods,
    }


def evaluate_manager_drift(code: str, daily_rows: list, quarters: list, prices: dict, hk_moves_by_day: dict | None = None) -> dict | None:
    """Task 02: Causal manager rebalance / style drift detection for active funds (024481, 016874, 007491).
    1. Exclude non-drift data anomalies first (suspensions/low coverage, corporate-action jumps, HK holiday mismatch, quarter disclosure switch).
    2. Track rolling 20d correlation, clean residual ratio, Page's standardized CUSUM, and disclosed quarter overlap.
    3. Require >= 3 consecutive clean anomaly days before alerting '疑似风格变化'.
    4. Evaluate 5/10/20d post-alert errors, ex-post next-quarter recall/false-alarm, and downweight/widen-band mitigation."""
    if code not in ACTIVE_CODES or not quarters:
        return None
    ordered_q = sorted(quarters, key=lambda q: q["periodEnd"])
    # Precompute quarter-to-quarter holding overlap (known overlap at disclosure & ex-post next-quarter overlap)
    overlaps = {}
    for idx, q in enumerate(ordered_q):
        w_cur = dict(q["holdings"])
        if idx > 0:
            w_prev = dict(ordered_q[idx - 1]["holdings"])
            denom = max(sum(w_cur.values()), sum(w_prev.values()), 1e-6)
            overlaps[q["periodEnd"]] = round(sum(min(w_cur.get(s, 0.0), w_prev.get(s, 0.0)) for s in set(w_cur) | set(w_prev)) / denom * 100.0, 1)
        else:
            overlaps[q["periodEnd"]] = None

    records = []
    excluded_counts = {
        "low_quote_coverage": 0,
        "extreme_jump_or_exdiv": 0,
        "hk_holiday_mismatch": 0,
        "disclosure_switch_day": 0,
    }
    clean_residuals: list[float] = []
    fund_rets: list[float] = []
    basket_rets: list[float] = []
    cusum_s = 0.0
    anom_streak = 0
    last_q_key = None
    switch_cooldown = 0

    for i in range(1, len(daily_rows)):
        d_prev, nav_prev, *_ = daily_rows[i - 1]
        d_cur, nav_cur, *_ = daily_rows[i]
        q_active = next((q for q in reversed(ordered_q) if q["disclosedAfter"] <= d_prev), None)
        if q_active is None:
            continue
        if q_active["periodEnd"] != last_q_key:
            if last_q_key is not None:
                switch_cooldown = 2
                cusum_s = 0.0
                anom_streak = 0
            last_q_key = q_active["periodEnd"]

        y_ret = (nav_cur / nav_prev - 1.0) * 100.0
        holdings = q_active["holdings"]
        total_w = sum(w for _, w in holdings)
        hk_w = sum(w for s, w in holdings if s.startswith("hk"))

        # Check HK holiday mismatch (A-share open on d_cur, HK closed -> no HK daily bar on d_cur or unchanged missing bar)
        hk_missing_today = False
        if hk_w >= 5.0:
            hk_syms = [s for s, _ in holdings if s.startswith("hk")]
            if hk_moves_by_day is not None and d_cur in hk_moves_by_day:
                hk_missing_today = not any(s in hk_moves_by_day[d_cur] for s in hk_syms)
            else:
                hk_missing_today = not any(d_cur in prices.get(s, {}) and d_prev in prices.get(s, {}) for s in hk_syms)

        w_valid = 0.0
        r_sum = 0.0
        jump_flag = False
        for sym, w in holdings:
            pmap = prices.get(sym, {})
            if d_prev in pmap and d_cur in pmap and pmap[d_prev] > 0:
                sr = (pmap[d_cur] / pmap[d_prev] - 1.0) * 100.0
                limit = 32.0 if sym.startswith("hk") else (21.5 if sym[2:].startswith(("30", "68", "8", "4")) else 11.2)
                if abs(sr) > limit:
                    jump_flag = True
                    continue
                w_valid += w
                r_sum += w * sr

        exclusion = None
        if switch_cooldown > 0:
            switch_cooldown -= 1
            exclusion = "disclosure_switch_day"
        elif hk_missing_today:
            exclusion = "hk_holiday_mismatch"
        elif total_w <= 0 or w_valid < 0.65 * total_w:
            exclusion = "low_quote_coverage"
        elif jump_flag or abs(y_ret) > 15.0:
            exclusion = "extreme_jump_or_exdiv"

        if exclusion:
            excluded_counts[exclusion] += 1
            records.append({
                "day": d_cur, "quarter": q_active["periodEnd"], "excluded": exclusion,
                "alert": False, "residual": None, "corr20": None, "cusum": round(cusum_s, 3),
            })
            continue

        b_ret = r_sum / w_valid
        # Scale basket return by typical equity beta (~0.88) or rolling 30d slope so residual measures structural drift
        if len(fund_rets) >= 25:
            fb = np.array(fund_rets[-30:])
            bb = np.array(basket_rets[-30:])
            denom = float(np.dot(bb, bb))
            scale = float(np.clip(np.dot(fb, bb) / denom, 0.35, 1.25)) if denom > 1e-6 else 0.85
        else:
            scale = 0.85
        abs_res = abs(y_ret - scale * b_ret)

        corr20 = None
        prior_corr = None
        if len(fund_rets) >= 20:
            f20 = np.array(fund_rets[-19:] + [y_ret])
            b20 = np.array(basket_rets[-19:] + [b_ret])
            if np.std(f20) > 1e-6 and np.std(b20) > 1e-6:
                corr20 = float(np.corrcoef(f20, b20)[0, 1])
        if len(fund_rets) >= 50:
            f30 = np.array(fund_rets[-50:-20])
            b30 = np.array(basket_rets[-50:-20])
            if np.std(f30) > 1e-6 and np.std(b30) > 1e-6:
                prior_corr = float(np.corrcoef(f30, b30)[0, 1])

        res_ratio = 1.0
        if len(clean_residuals) >= 35:
            base_slice = clean_residuals[-35:-10]
            rec_slice = clean_residuals[-9:] + [abs_res]
            mu0 = float(np.mean(base_slice))
            sd0 = max(0.18, float(np.std(base_slice, ddof=1)))
            z = (abs_res - mu0) / sd0
            cusum_s = max(0.0, min(18.0, cusum_s + z - 0.5))
            res_ratio = float(np.mean(rec_slice)) / max(0.25, mu0)
        else:
            cusum_s = 0.0

        corr_drop = (corr20 is not None and prior_corr is not None and (prior_corr - corr20) >= 0.18 and corr20 < 0.78)
        raw_anom = (cusum_s >= 4.0) or (res_ratio >= 1.45 and (corr_drop or (corr20 is not None and corr20 < 0.65)))
        if raw_anom:
            anom_streak += 1
        else:
            anom_streak = 0
            if cusum_s < 1.5:
                cusum_s *= 0.7

        alert = anom_streak >= 3
        clean_residuals.append(abs_res)
        fund_rets.append(y_ret)
        basket_rets.append(b_ret)
        records.append({
            "day": d_cur,
            "quarter": q_active["periodEnd"],
            "excluded": None,
            "alert": alert,
            "rawAnomaly": raw_anom,
            "streak": anom_streak,
            "residual": round(abs_res, 4),
            "resRatio": round(res_ratio, 3),
            "corr20": round(corr20, 4) if corr20 is not None else None,
            "cusum": round(cusum_s, 3),
            "knownOverlapPct": overlaps.get(q_active["periodEnd"]),
        })

    if not records:
        return None

    # Evaluate post-alert 5, 10, 20 day forward residual MAE vs non-alert clean days
    clean_idx = [idx for idx, r in enumerate(records) if r["residual"] is not None]
    post_horizon = {}
    non_alert_res = [records[idx]["residual"] for idx in clean_idx if not records[idx]["alert"]]
    baseline_res_mae = round(mean(non_alert_res), 4) if non_alert_res else None
    for h in (5, 10, 20):
        vals = []
        for pos, idx in enumerate(clean_idx):
            if records[idx]["alert"] and pos + h < len(clean_idx):
                future_slice = [records[clean_idx[pos + k]]["residual"] for k in range(1, h + 1)]
                vals.append(mean(future_slice))
        post_horizon[str(h)] = {
            "alertsEvaluated": len(vals),
            "postAlertMae": round(mean(vals), 4) if vals else None,
            "nonAlertMae": baseline_res_mae,
        }

    # Count distinct alert episodes & average duration, plus suppressed single-day anomalies
    episodes = []
    cur_len = 0
    cur_start = None
    for r in records:
        if r["alert"]:
            if cur_len == 0:
                cur_start = r["day"]
            cur_len += 1
        elif cur_len > 0:
            episodes.append({"start": cur_start, "days": cur_len, "quarter": r["quarter"]})
            cur_len = 0
    if cur_len > 0:
        episodes.append({"start": cur_start, "days": cur_len, "quarter": records[-1]["quarter"]})
    suppressed_days = sum(1 for r in records if r.get("rawAnomaly") and not r["alert"]) + sum(excluded_counts.values())

    # Ex-post verification ONLY: compare quarter q alerts against next disclosed quarter q+1 actual overlap (< 55% = major turnover)
    quarter_audit = []
    true_shift_q = 0
    detected_shift_q = 0
    false_alarm_q = 0
    for idx in range(len(ordered_q) - 1):
        q_cur = ordered_q[idx]
        q_next = ordered_q[idx + 1]
        next_ov = overlaps.get(q_next["periodEnd"])
        q_days = [r for r in records if r["quarter"] == q_cur["periodEnd"]]
        if len(q_days) < 10 or next_ov is None:
            continue
        alerted = any(r["alert"] for r in q_days)
        major_turnover = next_ov < 55.0
        if major_turnover:
            true_shift_q += 1
            if alerted:
                detected_shift_q += 1
        elif alerted:
            false_alarm_q += 1
        quarter_audit.append({
            "holdingQuarter": q_cur["periodEnd"],
            "verifyNextQuarter": q_next["periodEnd"],
            "exPostOverlapPct": next_ov,
            "majorTurnoverExPost": major_turnover,
            "alertTriggeredInWindow": alerted,
            "alertDays": sum(1 for r in q_days if r["alert"]),
        })

    latest = records[-1]
    return {
        "code": code,
        "asOf": latest["day"],
        "currentAlert": bool(latest["alert"]),
        "currentLabel": "疑似风格变化" if latest["alert"] else ("异常已排除（休市/缺报价/季报切换）" if latest["excluded"] else "未见持续漂移"),
        "currentMetrics": {
            "quarter": latest["quarter"],
            "corr20": latest["corr20"],
            "cusum": latest["cusum"],
            "resRatio": latest.get("resRatio"),
            "knownOverlapPct": latest.get("knownOverlapPct"),
            "excluded": latest["excluded"],
        },
        "excludedAnomalies": excluded_counts,
        "suppressedPreFilterDays": suppressed_days,
        "episodesCount": len(episodes),
        "avgAlertDurationDays": round(mean([e["days"] for e in episodes]), 2) if episodes else 0.0,
        "episodes": episodes[-6:],
        "postAlertErrors": post_horizon,
        "exPostQuarterVerification": {
            "note": "下一期季报重合度低于 55% 记为事后真实大幅调仓，仅用于历史检验，严禁盘中提前使用。",
            "evaluatedTransitions": len(quarter_audit),
            "trueTurnoverQuarters": true_shift_q,
            "detectedQuarters": detected_shift_q,
            "missedQuarters": true_shift_q - detected_shift_q,
            "falseAlarmQuarters": false_alarm_q,
            "transitions": quarter_audit,
        },
        "alertDaysSet": [r["day"] for r in records if r["alert"]],
    }


def evaluate_multi_models_at_1445(
    code: str,
    daily_rows: list,
    dates_eval: list[str],
    inputs_1445: dict,
    prices: dict,
    quarters: list,
    etf_symbols: tuple[str, ...],
    drift_alert_days: set[str] | None = None,
) -> dict:
    """Task 01 (+ Task 02 mitigation test): Run 5 base/selector/ensemble models causally at 14:45 across dates_eval.
    Only T-1 settled NAV outcomes update T model selection and ensemble weights."""
    is_active = code in ACTIVE_CODES
    base_ids = ("mdl-etf-ridge-v1", "mdl-qtr-fixed-v1", "mdl-dyn-stock-v1", "mdl-short-reg-v1")
    baseline_id = "mdl-qtr-fixed-v1" if is_active else "mdl-etf-ridge-v1"

    settled_history: dict[str, list[tuple[str, float, float]]] = {m: [] for m in [
        *base_ids, "mdl-dyn-sel-v1", "mdl-dyn-ens-v1", "mitig-downweight-top10"
    ]}
    daily_preds: dict[str, dict[str, float]] = {m: {} for m in settled_history}
    daily_bands: dict[str, dict[str, float]] = {m: {} for m in ("mdl-etf-ridge-v1", "mdl-qtr-fixed-v1", "mdl-dyn-sel-v1", "mdl-dyn-ens-v1", "mitig-widen-band")}
    actual_by_day: dict[str, float] = {}

    switches_sel = 0
    prev_chosen = None
    fallback_reasons = {
        "insufficient_settled_samples": 0,
        "missing_candidate_quote": 0,
        "tail_p90_worsened": 0,
        "weight_anomaly": 0,
        "hk_heavy_or_short_quarter": 0,
    }
    missing_days = {m: [] for m in (*base_ids, "mdl-dyn-sel-v1", "mdl-dyn-ens-v1")}
    eval_set = set(dates_eval)

    for i in range(65, len(daily_rows)):
        day, nav_cur, *_ = daily_rows[i]
        yesterday, nav_prev, *_ = daily_rows[i - 1]
        if day not in eval_set or day not in inputs_1445:
            continue
        ticks = inputs_1445[day]
        actual = (nav_cur / nav_prev - 1.0) * 100.0
        if not all(s in ticks for s in etf_symbols):
            for m in missing_days:
                missing_days[m].append(day)
            continue

        # Prepare strictly causal past daily return series ending at i-1 (yesterday)
        span_start = max(0, i - 61)
        sub = daily_rows[span_start:i]  # last entry is yesterday!
        if len(sub) < 61:
            continue
        try:
            etf_mat = np.array([[r[1], *(prices[s][r[0]] for s in etf_symbols)] for r in sub], dtype=float)
        except KeyError:
            for m in missing_days:
                missing_days[m].append(day)
            continue
        rets = (etf_mat[1:] / etf_mat[:-1] - 1.0) * 100.0
        if not np.isfinite(rets).all() or np.abs(rets).max() > 21.5:
            continue
        y_hist = rets[:, 0]      # length 60, ending yesterday
        x_etf = rets[:, 1:]      # length 60 x K
        x_etf_now = np.array([ticks[s] for s in etf_symbols], dtype=float)

        preds_today: dict[str, float] = {}

        # Model 1: mdl-etf-ridge-v1 (60d ETF ridge)
        b_etf = _weighted_ridge(x_etf, y_hist, halflife=25.0 if is_active else None, lam=10.0 if is_active else 5.0)
        p_etf = float(x_etf_now @ b_etf)
        if math.isfinite(p_etf) and abs(p_etf) <= 20:
            preds_today["mdl-etf-ridge-v1"] = p_etf

        # Active quarter disclosed by yesterday
        q_now = next((q for q in quarters if q["disclosedAfter"] <= yesterday), None) if quarters else None

        # Helper to compute intraday Top-10 weighted move at 14:45
        top10_now = None
        if q_now:
            valid_h = [(s, w) for s, w in q_now["holdings"] if len(prices.get(s, {})) >= 80]
            w_tot = sum(w for _, w in valid_h)
            w_live = sum(w for s, w in valid_h if s in ticks)
            if w_tot >= 25.0 and w_live >= 0.45 * w_tot:
                top10_now = sum(w * ticks[s] for s, w in valid_h if s in ticks) / w_live

        # Model 2: mdl-qtr-fixed-v1 (60d disclosed Top-10 fixed weight + ETFs)
        if is_active and q_now and top10_now is not None:
            top_hist = []
            ok_top = True
            for k_idx in range(1, len(sub)):
                d0, d1 = sub[k_idx - 1][0], sub[k_idx][0]
                qk = next((q for q in quarters if q["disclosedAfter"] <= d1), None)
                if not qk:
                    ok_top = False
                    break
                qh = [(s, w) for s, w in qk["holdings"] if len(prices.get(s, {})) >= 80]
                qt = sum(w for _, w in qh)
                ws, rs = 0.0, 0.0
                for s, w in qh:
                    pm = prices.get(s, {})
                    if d0 in pm and d1 in pm and pm[d0] > 0:
                        rs += w * ((pm[d1] / pm[d0] - 1.0) * 100.0)
                        ws += w
                if qt <= 0 or ws < 0.45 * qt:
                    ok_top = False
                    break
                top_hist.append(rs / ws)
            if ok_top and len(top_hist) == len(y_hist):
                x_hyb = np.column_stack([np.array(top_hist), x_etf])
                b_hyb = _weighted_ridge(x_hyb, y_hist, halflife=25.0, lam=10.0)
                p_qtr = float(np.r_[top10_now, x_etf_now] @ b_hyb)
                if math.isfinite(p_qtr) and abs(p_qtr) <= 20:
                    preds_today["mdl-qtr-fixed-v1"] = p_qtr
        elif not is_active and "mdl-etf-ridge-v1" in preds_today:
            # Index funds track a single target ETF directly
            preds_today["mdl-qtr-fixed-v1"] = preds_today["mdl-etf-ridge-v1"]

        # Model 3: mdl-dyn-stock-v1 (40d halflife 12d individual stock bounded ridge around disclosed weights)
        if is_active and q_now:
            holdings = q_now["holdings"]
            tot_w = sum(w for _, w in holdings)
            hk_w = sum(w for s, w in holdings if s.startswith("hk"))
            hk_has_intraday = any(s.startswith("hk") and s in ticks for s, _ in holdings)
            if tot_w >= 25.0 and (hk_w <= 0.30 * tot_w or hk_has_intraday):
                sub41 = sub[-41:]
                w_vec = np.array([w for _, w in holdings], dtype=float) / 100.0
                lv = np.array([[prices.get(s, {}).get(r[0], np.nan) for s, _ in holdings] for r in sub41], dtype=float)
                with np.errstate(divide="ignore", invalid="ignore"):
                    ch = (lv[1:] / lv[:-1] - 1.0) * 100.0
                ok_m = np.isfinite(ch) & (np.abs(ch) <= 30.0)
                cov = ok_m @ w_vec
                valid_days = cov >= max(0.25, w_vec.sum() * 0.45)
                if int(valid_days.sum()) >= 25:
                    bsk = (np.where(ok_m, ch, 0.0) @ w_vec) / np.maximum(cov, 1e-8)
                    stk_mat = np.where(ok_m, ch, bsk[:, None])
                    x40 = np.column_stack([stk_mat, x_etf[-40:]])
                    y40 = y_hist[-40:]
                    decay = 0.5 ** (np.arange(39, -1, -1) / 12.0)
                    prior = np.r_[w_vec, np.zeros(x_etf.shape[1])]
                    pen = np.diag(np.r_[np.full(len(w_vec), 180.0), np.full(x_etf.shape[1], 25.0)])
                    at = x40.T * (decay * valid_days)
                    b_dyn = prior + np.linalg.solve(at @ x40 + pen, at @ (y40 - x40 @ prior))
                    sz = len(w_vec)
                    b_dyn[:sz] = np.clip(b_dyn[:sz], prior[:sz] * 0.1, prior[:sz] * 2.0)
                    tot_b = float(b_dyn[:sz].sum())
                    if tot_b > 1e-6:
                        blend_w = b_dyn[:sz] / tot_b * w_vec.sum() * 100.0
                        w_tick_sum = sum(bw for (s, _), bw in zip(holdings, blend_w) if s in ticks)
                        if w_tick_sum >= 0.45 * float(blend_w.sum()):
                            dyn_top_move = sum(bw * ticks[s] for (s, _), bw in zip(holdings, blend_w) if s in ticks) / w_tick_sum
                            p_dyn = float(tot_b * dyn_top_move + x_etf_now @ b_dyn[sz:])
                            if math.isfinite(p_dyn) and abs(p_dyn) <= 20:
                                preds_today["mdl-dyn-stock-v1"] = p_dyn
            else:
                fallback_reasons["hk_heavy_or_short_quarter"] += 1
        elif not is_active and "mdl-etf-ridge-v1" in preds_today:
            # Index fund dynamic 30d exponential-decay tracking ratio adjustment
            b_idx30 = _weighted_ridge(x_etf[-30:], y_hist[-30:], halflife=10.0, lam=3.0)
            p_idx30 = float(x_etf_now @ b_idx30)
            if math.isfinite(p_idx30) and abs(p_idx30) <= 20:
                preds_today["mdl-dyn-stock-v1"] = p_idx30

        # Model 4: mdl-short-reg-v1 (20d fast-adapting halflife-7d regression)
        if is_active and top10_now is not None and "mdl-qtr-fixed-v1" in preds_today:
            x20 = np.column_stack([np.array(top_hist[-20:]), x_etf[-20:]])
            b20 = _weighted_ridge(x20, y_hist[-20:], halflife=7.0, lam=18.0)
            p_short = float(np.r_[top10_now, x_etf_now] @ b20)
        else:
            b20 = _weighted_ridge(x_etf[-20:], y_hist[-20:], halflife=7.0, lam=8.0)
            p_short = float(x_etf_now @ b20)
        if math.isfinite(p_short) and abs(p_short) <= 20:
            preds_today["mdl-short-reg-v1"] = p_short

        for m in base_ids:
            if m not in preds_today:
                missing_days[m].append(day)

        # Causal Dynamic Selection (mdl-dyn-sel-v1) & Causal Weighted Ensemble (mdl-dyn-ens-v1)
        # strictly using settled_history (all dates <= yesterday)!
        base_fallback = preds_today.get(baseline_id) if baseline_id in preds_today else preds_today.get("mdl-etf-ridge-v1")
        if base_fallback is None:
            missing_days["mdl-dyn-sel-v1"].append(day)
            missing_days["mdl-dyn-ens-v1"].append(day)
            continue

        avail = [m for m in base_ids if m in preds_today and len(settled_history[m]) >= 20]
        base_hist20 = settled_history[baseline_id][-20:] if len(settled_history[baseline_id]) >= 20 else settled_history["mdl-etf-ridge-v1"][-20:]

        if len(base_hist20) < 20 or len(avail) < 2:
            fallback_reasons["insufficient_settled_samples"] += 1
            chosen = baseline_id if baseline_id in preds_today else "mdl-etf-ridge-v1"
            p_sel = base_fallback
            p_ens = base_fallback
        else:
            base_errs20 = [abs(p - a) for _, p, a in base_hist20]
            base_p90 = _p90(base_errs20) or 1.0
            scores = {}
            p90s = {}
            for m in avail:
                h20 = settled_history[m][-20:]
                e20 = [abs(p - a) for _, p, a in h20]
                mae20 = sum(e20) / len(e20)
                p90_m = _p90(e20) or mae20
                p90s[m] = p90_m
                # Regularized loss penalizes both MAE and tail P90 deterioration
                scores[m] = mae20 + 0.30 * max(0.0, p90_m - base_p90)

            best_cand = min(scores, key=scores.get)
            # Safety gate: reject switch if tail P90 worsened significantly vs baseline
            if p90s[best_cand] > max(1.25, base_p90 * 1.12):
                fallback_reasons["tail_p90_worsened"] += 1
                chosen = baseline_id if baseline_id in preds_today else "mdl-etf-ridge-v1"
            else:
                chosen = best_cand

            p_sel = preds_today[chosen]

            # Softmax inverse-loss ensemble weights with tail-error guard
            safe_avail = [m for m in avail if p90s[m] <= max(1.35, base_p90 * 1.15)]
            if not safe_avail:
                fallback_reasons["tail_p90_worsened"] += 1
                p_ens = base_fallback
            else:
                min_s = min(scores[m] for m in safe_avail)
                raw_w = np.array([math.exp(-(scores[m] - min_s) / 0.18) for m in safe_avail], dtype=float)
                if not np.isfinite(raw_w).all() or raw_w.sum() <= 1e-9:
                    fallback_reasons["weight_anomaly"] += 1
                    p_ens = base_fallback
                else:
                    w_norm = np.minimum(0.75, raw_w / raw_w.sum())
                    w_norm = w_norm / w_norm.sum()
                    p_ens = float(sum(w_norm[idx] * preds_today[m] for idx, m in enumerate(safe_avail)))

        if prev_chosen is not None and chosen != prev_chosen:
            switches_sel += 1
        prev_chosen = chosen

        preds_today["mdl-dyn-sel-v1"] = p_sel
        preds_today["mdl-dyn-ens-v1"] = p_ens

        # Task 02 mitigation variant: down-weight stale Top-10 toward pure ETF during drift alert
        in_drift = bool(drift_alert_days and yesterday in drift_alert_days)
        p_base_active = preds_today.get("mdl-qtr-fixed-v1", preds_today["mdl-etf-ridge-v1"])
        preds_today["mitig-downweight-top10"] = (
            0.70 * preds_today["mdl-etf-ridge-v1"] + 0.30 * p_base_active if in_drift else p_base_active
        )

        # Causal bands from trailing 20 settled predictions (never including today!)
        actual_by_day[day] = actual
        for m, val in preds_today.items():
            daily_preds[m][day] = round(val, 4)
        for m in ("mdl-etf-ridge-v1", "mdl-qtr-fixed-v1", "mdl-dyn-sel-v1", "mdl-dyn-ens-v1"):
            if m in preds_today:
                past_e = [abs(p - a) for _, p, a in settled_history[m][-20:]]
                b_val = max(0.35, (_p90(past_e) or 0.85) * (1.3 if code == "016874" else 1.0))
                daily_bands[m][day] = round(b_val, 3)
        if "mdl-qtr-fixed-v1" in daily_bands and day in daily_bands["mdl-qtr-fixed-v1"]:
            daily_bands["mitig-widen-band"][day] = round(
                daily_bands["mdl-qtr-fixed-v1"][day] * (1.35 if in_drift else 1.0), 3
            )

        # Only NOW after all 14:45 forecasts for `day` are frozen, append settled official outcome!
        for m, val in preds_today.items():
            settled_history[m].append((day, val, actual))

    eligible_days = sorted(actual_by_day.keys())
    paired_days = [
        d for d in eligible_days
        if all(d in daily_preds[m] for m in (*base_ids, "mdl-dyn-sel-v1", "mdl-dyn-ens-v1"))
    ]

    model_summaries = []
    for meta in MODEL_CATALOG:
        mid = meta["id"]
        all_pairs = [(daily_preds[mid][d], actual_by_day[d]) for d in eligible_days if d in daily_preds[mid]]
        paired_only = [(daily_preds[mid][d], actual_by_day[d]) for d in paired_days]
        rolling = {}
        for w in (10, 20, 40):
            span_days = eligible_days[-w:]
            span_pairs = [(daily_preds[mid][d], actual_by_day[d]) for d in span_days if d in daily_preds[mid]]
            rolling[str(w)] = window_metrics(span_pairs, len(span_days))
        model_summaries.append({
            **meta,
            "full": window_metrics(all_pairs, len(eligible_days)),
            "paired": window_metrics(paired_only, len(paired_days)),
            "rolling": rolling,
            "missingDaysCount": len(missing_days[mid]),
        })

    # Mitigation comparison on drift-alert days (Task 02 acceptance)
    alert_eval_days = [d for d in paired_days if drift_alert_days and d in drift_alert_days]
    mitigation = None
    if is_active:
        base_alert_pairs = [(daily_preds["mdl-qtr-fixed-v1"][d], actual_by_day[d]) for d in alert_eval_days]
        down_alert_pairs = [(daily_preds["mitig-downweight-top10"][d], actual_by_day[d]) for d in alert_eval_days]
        outside_base = sum(1 for d in alert_eval_days if abs(daily_preds["mdl-qtr-fixed-v1"][d] - actual_by_day[d]) > daily_bands["mdl-qtr-fixed-v1"][d])
        outside_wide = sum(1 for d in alert_eval_days if abs(daily_preds["mdl-qtr-fixed-v1"][d] - actual_by_day[d]) > daily_bands["mitig-widen-band"][d])
        mitigation = {
            "alertSampleDays": len(alert_eval_days),
            "fixedTop10AlertMae": round(mean([abs(p - a) for p, a in base_alert_pairs]), 4) if base_alert_pairs else None,
            "downweightOldTop10AlertMae": round(mean([abs(p - a) for p, a in down_alert_pairs]), 4) if down_alert_pairs else None,
            "outsideBandBefore": outside_base,
            "outsideBandAfterWiden": outside_wide,
        }

    # Recommendation rule: separate display vs trading acceptance
    paired_map = {m["id"]: m["paired"] for m in model_summaries}
    best_display = min(
        [m["id"] for m in MODEL_CATALOG if paired_map[m["id"]] and paired_map[m["id"]]["mae"] is not None],
        key=lambda mid: paired_map[mid]["mae"],
    )
    return {
        "code": code,
        "eligibleSessions": len(eligible_days),
        "pairedSessions": len(paired_days),
        "pairedRange": [paired_days[0], paired_days[-1]] if paired_days else None,
        "switches": switches_sel,
        "fallbackReasons": fallback_reasons,
        "bestDisplayModel": best_display,
        "approvedTradingModel": "quote-ridge-v1.0",
        "models": model_summaries,
        "driftMitigation": mitigation,
        "seriesPreds": daily_preds,
        "seriesBands": daily_bands,
        "actualByDay": actual_by_day,
    }
