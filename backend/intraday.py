"""Point-in-time hybrid valuation with quarterly disclosure alignment, 3-source kline fallback, and conservative error bands."""
import json
import math
import os
import re
import time
import sys
from contextlib import redirect_stdout
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path

import numpy as np
import requests
from xalpha.cons import opendate

from ma500 import INDEXES, reference
from source_health import HK_HALF, hk_session, margin_observation
from models import evaluate_implied_exposures, evaluate_manager_drift
from risk import PROXIES, risk_layers
from report import FUNDS, ROOT, TZ, parse_iso_date

PUBLIC = ROOT / "frontend/public"
BASKET = ("sh515880", "sh588200", "sz159995", "sh515260", "sz159915", "sh510300", "sh512100")
FACTORS = {"020900": ("sh515880",), "017470": ("sh588200",)}
HEADERS = {"User-Agent": "Mozilla/5.0"}
EM_HEADERS = {"User-Agent": "Mozilla/5.0", "Referer": "https://fundf10.eastmoney.com/"}
TRAIN_WINDOW = 60
VAL_WINDOW = 40
ACTIVE_HALFLIFE = 25


def to_tencent_symbol(code):
    if len(code) == 5:
        return "hk" + code
    if code.startswith(("6", "9")):
        return "sh" + code
    if code.startswith(("0", "3")):
        return "sz" + code
    return "bj" + code


def to_eastmoney_secid(symbol):
    if symbol == "csi931160":
        return "2.931160"
    if symbol.startswith("hk"):
        return "116." + symbol[2:]
    if symbol.startswith("sh"):
        return "1." + symbol[2:]
    return "0." + symbol[2:]


def estimate_disclosure_date(period_end_str):
    """Conservative statutory disclosure date for CSRC quarterly fund reports (15 working days after quarter end)."""
    d = parse_iso_date(period_end_str)
    if d.month == 3:
        return date(d.year, 4, 24).isoformat()
    if d.month == 6:
        return date(d.year, 7, 24).isoformat()
    if d.month == 9:
        return date(d.year, 10, 27).isoformat()
    return date(d.year + 1, 1, 25).isoformat()


def fetch_top10_quarters(fund_code, depth=4):
    """Allow extra calendar years for a rolling research window, including a partial current year."""
    fund_code = PROXIES.get(fund_code, fund_code)
    now_year = datetime.now(TZ).year
    seen = {}
    for yr in range(now_year, now_year - math.ceil(depth / 4) - 1, -1):
        if len(seen) >= depth:
            break
        url = f"https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code={fund_code}&topline=10&year={yr}"
        try:
            for attempt in range(2):
                try:
                    r = requests.get(url, headers=EM_HEADERS, timeout=10)
                    r.raise_for_status()
                    break
                except requests.RequestException:
                    if attempt:
                        raise
                    time.sleep(1)
            blocks = re.findall(r"截止至[：:]\s*<font[^>]*>(\d{4}-\d{2}-\d{2})</font>.*?<tbody[^>]*>(.*?)</tbody>", r.text, re.S | re.I)
            for end_day, tbody in blocks:
                if end_day in seen or end_day[5:] not in ("03-31", "06-30", "09-30", "12-31"):
                    continue
                holdings = []
                names = {}
                for row in re.findall(r"<tr[^>]*>(.*?)</tr>", tbody, re.S | re.I):
                    tds = [re.sub(r"<[^>]+>", "", td).strip() for td in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S | re.I)]
                    stk = next((x for x in tds if re.fullmatch(r"\d{5,6}", x)), None)
                    pct_str = next((x for x in tds if x.endswith("%")), None)
                    if stk and pct_str:
                        try:
                            w = float(pct_str.rstrip("%"))
                            if 0 < w <= 100:
                                symbol = to_tencent_symbol(stk)
                                holdings.append((symbol, w))
                                names[symbol] = tds[tds.index(stk) + 1] if tds[-1] != stk else symbol
                        except ValueError:
                            continue
                if holdings:
                    seen[end_day] = dict(
                        periodEnd=end_day,
                        disclosedAfter=estimate_disclosure_date(end_day),
                        holdings=holdings[:10], names=names,
                    )
        except requests.RequestException as err:
            print(fund_code, f"{yr}季报重仓拉取失败", type(err).__name__)
    quarters = [seen[k] for k in sorted(seen, reverse=True)]
    return quarters[:depth]


def _parse_qq_bars(symbol, payload, volumes):
    quotes = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(quotes, dict) or not isinstance(quotes.get(symbol), dict):
        raise ValueError("腾讯日线缺少代码")
    data = quotes[symbol]
    bars = data.get("qfqday") or data.get("day") or []
    prices = {row[0]: float(row[2]) for row in bars if len(row) >= 3 and float(row[2]) > 0}
    if not prices or any(not math.isfinite(v) or v <= 0 for v in prices.values()):
        raise ValueError("腾讯日线无效")
    if volumes is not None:
        volumes[symbol] = {row[0]: float(row[5]) for row in bars if len(row) > 5 and
                           re.fullmatch(r"[0-9]+(?:[.][0-9]+)?", str(row[5]))}
    return prices


def _history_qq_proxy(symbol, client, limit, volumes):
    r = client.get(
        "https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get",
        params={"param": f"{symbol},day,,,{limit},qfq"},
        headers=HEADERS,
        timeout=10,
    )
    r.raise_for_status()
    return _parse_qq_bars(symbol, r.json(), volumes)


def _history_tencent(symbol, client, limit, volumes):
    r = client.get(
        "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get",
        params={"param": f"{symbol},day,,,{limit},qfq"},
        headers=HEADERS,
        timeout=10,
    )
    r.raise_for_status()
    return _parse_qq_bars(symbol, r.json(), volumes)


def _history_eastmoney(symbol, client, limit, volumes):
    r = client.get(
        "https://push2his.eastmoney.com/api/qt/stock/kline/get",
        params={
            "secid": to_eastmoney_secid(symbol),
            "fields1": "f1,f2,f3",
            "fields2": "f51,f53,f56",
            "klt": 101,
            "fqt": 1,
            "lmt": limit,
            "end": "20500101",
        },
        headers={**HEADERS, "Referer": "https://quote.eastmoney.com/"},
        timeout=10,
    )
    r.raise_for_status()
    payload = r.json()
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        raise ValueError("东财日线缺少数据")
    if symbol == "csi931160" and (data.get("code") != "931160" or data.get("market") != 2):
        raise ValueError("通信设备指数代码不符")
    klines = data.get("klines") or []
    prices = {}
    volume = {}
    for line in klines:
        parts = line.split(",")
        if len(parts) >= 2:
            v = float(parts[1])
            if math.isfinite(v) and v > 0:
                prices[parts[0]] = v
                if len(parts) > 2 and parts[2].isdigit():
                    volume[parts[0]] = float(parts[2])
    if not prices:
        raise ValueError("东财日线为空")
    if volumes is not None:
        volumes[symbol] = volume
    return prices


def communication_history(extended):
    limit = 1200 if extended else 600
    prices = {}
    try:
        prices = _history_eastmoney("csi931160", requests, limit, None)
        FEED_DATES.setdefault('东财通信指数', {})['931160'] = max(prices, default=None)
        if len(prices) >= limit:
            return prices
    except (requests.RequestException, ValueError, TypeError, KeyError):
        pass
    FEED_DATES.setdefault('东财通信指数', {}).setdefault('931160', None)
    csi = FEED_DATES.setdefault('中证通信指数', {})
    csi['931160'] = None
    # CSI publishes a dated series, sometimes one close behind the exchange.
    today = datetime.now(TZ).date()
    start = today - timedelta(days=limit * 2)
    try:
        response = requests.get("https://www.csindex.com.cn/csindex-home/perf/index-perf",
                                params={"indexCode": "931160", "startDate": start.strftime("%Y%m%d"),
                                        "endDate": today.strftime("%Y%m%d")},
                                headers={**HEADERS, "Referer": "https://www.csindex.com.cn/"}, timeout=10)
        response.raise_for_status()
        for row in response.json()["data"]:
            if row["indexCode"] != "931160":
                continue
            day = datetime.strptime(row["tradeDate"], "%Y%m%d").date().isoformat()
            value = float(row["close"])
            if math.isfinite(value) and value > 0 and day in opendate:
                prices.setdefault(day, value)
                csi['931160'] = max(csi['931160'] or '', day)
    except (requests.RequestException, KeyError, ValueError, TypeError):
        print("通信设备指数备用行情未取得")
    return prices


def benchmark_history(symbol, extended=False):
    if symbol == "csi931160":
        return communication_history(extended)
    result = history(symbol, limit=600)
    if not extended or not result:
        return result
    # The provider caps a single page at 600 sessions.
    for host in ("web.ifzq.gtimg.cn/appstock/app/fqkline", "proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline"):
        try:
            pages = FEED_DATES.setdefault('腾讯历史翻页' if host.startswith('web') else '腾讯代理翻页', {})
            pages[symbol] = None
            rsp = requests.get(f"https://{host}/get", headers=HEADERS, timeout=10,
                               params={"param": f"{symbol},day,,{min(result)},600,qfq"})
            rsp.raise_for_status()
            older = _parse_qq_bars(symbol, rsp.json(), None)
            if min(older) < min(result):
                pages[symbol] = max(older)
                return {**older, **result}
        except (requests.RequestException, ValueError, KeyError, IndexError, TypeError):
            continue
    return result


FEED_DATES = {}


def history(symbol, session=None, limit=160, volumes=None, expected=None):
    client = session or requests
    last_err = None
    best, best_day, best_volume = {}, '', {}
    for fetcher in (_history_qq_proxy, _history_tencent, _history_eastmoney):
        try:
            current = {} if volumes is not None else None
            result = fetcher(symbol, client, limit, current)
            if not result:
                raise ValueError('行情为空')
            stamp = max(result)
            FEED_DATES.setdefault(fetcher.__name__, {})[symbol] = stamp
            if stamp > best_day:
                best, best_day, best_volume = result, stamp, current
            if not expected or stamp >= expected:
                break
        except (requests.RequestException, ValueError, KeyError, IndexError, TypeError) as err:
            FEED_DATES.setdefault(fetcher.__name__, {})[symbol] = None
            last_err = err
    if not best:
        print(symbol, "三源日线不可用", type(last_err).__name__)
    elif volumes is not None:
        volumes.update(best_volume)
    return best


def parse_stamp(raw_stamp):
    text = raw_stamp.strip()
    for fmt in ("%Y%m%d%H%M%S", "%Y/%m/%d %H:%M:%S"):
        try:
            return datetime.strptime(text, fmt).replace(tzinfo=TZ)
        except ValueError:
            continue
    raise ValueError(f"无法解析时间戳: {raw_stamp}")


def quote_batch(symbols):
    # The core ETF set always goes first, even if an optional stock request is rate-limited.
    unique = sorted(set(symbols), key=lambda s: (s not in BASKET, s))
    result = {}
    for start in range(0, len(unique), 30):
        batch = unique[start:start + 30]
        try:
            r = requests.get("https://qt.gtimg.cn/q=" + ",".join(batch), timeout=8, headers=HEADERS)
            r.raise_for_status()
        except requests.RequestException as err:
            if err.response is not None and err.response.status_code in (403, 429):
                print("::warning::行情服务限制访问，停止本轮剩余批次", err.response.status_code)
                return result, True
            print("行情不可用", type(err).__name__)
            continue
        for symbol, raw in re.findall(r'v_([a-z]{2}\d{5,6})="([^"]+)"', r.content.decode("gb18030", "replace")):
            fields = raw.split("~")
            try:
                last_p, prev_p = float(fields[3]), float(fields[4])
                stamp = parse_stamp(fields[30])
                is_hk = symbol.startswith("hk")
                lo, hi = (0.4, 2.0) if is_hk else (0.79, 1.21)
                if symbol[2:] == fields[2] and 0 < prev_p and lo <= last_p / prev_p <= hi:
                    result[symbol] = (stamp, (last_p / prev_p - 1) * 100, prev_p)
            except (ValueError, IndexError):
                continue
    return result, False


def east_quotes(symbols):
    """Independent whole-snapshot fallback. Do not splice vendors or infer timestamps."""
    keys = {to_eastmoney_secid(s):s for s in symbols if s.startswith(('hk','sh','sz'))}
    if not keys:
        return {}
    result = {}
    try:
        r = requests.get('https://push2.eastmoney.com/api/qt/ulist.np/get',
                         params={'fields':'f12,f13,f2,f18,f124,f3','secids':','.join(keys),'fltt':2},
                         headers=HEADERS, timeout=4)
        r.raise_for_status()
        rows = r.json()['data']['diff']
        if not isinstance(rows, list):
            return {}
    except (requests.RequestException, KeyError, TypeError, ValueError):
        return {}
    for row in rows:
        try:
            sym = keys[f"{row['f13']}.{row['f12']}"]
            stamp = datetime.fromtimestamp(int(row['f124']), TZ)
            price, prev = float(row['f2']), float(row['f18'])
            if not (0 < price < 1e7 and 0 < prev < 1e7):
                continue
            move = (price/prev-1)*100
            lo, hi = (-60,100) if sym.startswith('hk') else (-21,21)
            if lo <= move <= hi and abs(move-float(row['f3'])) <= .1:
                result[sym] = (stamp, move, prev)
        except (ValueError, KeyError, TypeError, OverflowError, OSError):
            continue
    return result


def quote_backup(primary, models, now, fetch=east_quotes, clock=lambda: datetime.now(TZ), closes=None):
    active = window(now)
    if active not in ('尾盘','盘中') or now.strftime('%H:%M:%S') >= '14:49:50':
        return primary, now, None
    required = {s for m in models.values() if m for s in m['symbols']}
    required.update(s for m in models.values() if m and m['useHybrid'] for s,_ in m['top10'])

    def quality(batch, at):
        valid = {s for s,t in batch.items() if 0 <= (at-t[0]).total_seconds() <= 180 and
                 (active != '尾盘' or t[0].strftime('%H:%M') >= '14:45')}
        return {code for code,m in models.items() if m and valid.issuperset(m['symbols']) and
                (closes is None or all(batch[s][2] > 0 and abs(closes.get(s,0)/batch[s][2]-1)<=.005 for s in m['symbols'])) and
                (not m['useHybrid'] or sum(w for s,w in m['top10'] if s in valid) >= m['top10WeightSum']*.45)}

    if len(quality(primary, now)) == sum(bool(m) for m in models.values()):
        return primary, now, None
    backup = fetch(sorted(required))
    at = clock()
    if window(at) != active or not quality(backup, at) > quality(primary, at):
        return primary, at, {}
    fresh = {s:t for s,t in backup.items() if 0 <= (at-t[0]).total_seconds() <= 180
             and (active != '尾盘' or t[0].strftime('%H:%M') >= '14:45')}
    return fresh, at, fresh


def quotes(symbols):
    return quote_batch(symbols)[0]


def sample_quotes(symbols, models, fetch=quote_batch, clock=lambda: datetime.now(TZ), sleep=time.sleep):
    """One full tail retry, never splice quotes from different attempts."""
    ticks, limited = fetch(symbols)
    now = clock()
    if window(now) != "尾盘":
        return ticks, now, 1
    start = now.replace(hour=14, minute=45, second=0, microsecond=0)
    cutoff = start + timedelta(minutes=5)

    def valid(batch, at):
        return {k: t for k, t in batch.items() if t[0] >= start and 0 <= (at-t[0]).total_seconds() <= 180}

    def covered(batch):
        return {c for c, m in models.items() if m and all(s in batch for s in m["symbols"])
                and (not m["useHybrid"] or sum(w for s, w in m["top10"] if s in batch) >= m["top10WeightSum"] * 0.45)}

    ticks = valid(ticks, now)
    expected = sum(bool(m) for m in models.values())
    if limited or len(covered(ticks)) == expected or now + timedelta(seconds=45) >= cutoff:
        return ticks, now, 1
    sleep(12)
    if clock() >= cutoff:
        return ticks, clock(), 1
    retry, _ = fetch(symbols)
    now = clock()
    ticks, retry = valid(ticks, now), valid(retry, now)
    return (retry if covered(retry) >= covered(ticks) else ticks), now, 2


def _eval_ridge(y, x, is_active, lam):
    if is_active:
        idx = np.arange(TRAIN_WINDOW)
        weights = 0.5 ** ((TRAIN_WINDOW - 1 - idx) / ACTIVE_HALFLIFE)
        weights = weights / weights.mean()
    else:
        weights = np.ones(TRAIN_WINDOW)
    root_w = np.sqrt(weights)
    errors = []
    total = TRAIN_WINDOW + VAL_WINDOW
    beta = None
    for i in range(TRAIN_WINDOW, total + 1):
        bx = x[i - TRAIN_WINDOW:i] * root_w[:, None]
        by = y[i - TRAIN_WINDOW:i] * root_w
        beta = np.linalg.solve(bx.T @ bx + lam * np.eye(x.shape[1]), bx.T @ by)
        if i < total:
            errors.append(abs(float(x[i] @ beta - y[i])))
    return beta, errors


def _adaptive(rows, prices, quarters, y, etfs, fallback):
    """At each forecast origin, refit on past returns of the basket already public then."""
    panels = {}
    errors = []
    n = 40
    weights = 0.5 ** (np.arange(n - 1, -1, -1) / 12)
    for i in range(TRAIN_WINDOW, len(y) + 1):
        q = next((q for q in quarters if q["disclosedAfter"] <= rows[i][0]), None)
        holdings = q["holdings"] if q else []
        total_weight = sum(v for _, v in holdings)
        hk_weight = sum(v for s, v in holdings if s.startswith("hk"))
        # HK-heavy baskets cannot be reconstructed consistently from A-share minutes.
        if total_weight < 25 or hk_weight > .30 * total_weight:
            if i == len(y):
                return None
            errors.append(fallback[i - TRAIN_WINDOW])
            continue
        key = q["periodEnd"]
        if key not in panels:
            w = np.array([v for _, v in holdings]) / 100
            levels = np.array([[prices.get(s, {}).get(day, np.nan) for s, _ in holdings]
                               for day, *_ in rows])
            with np.errstate(divide='ignore', invalid='ignore'):
                changes = (levels[1:] / levels[:-1] - 1) * 100
            ok = np.isfinite(changes) & (np.abs(changes) <= 30)
            coverage = ok @ w
            basket = (np.where(ok, changes, 0) @ w) / np.maximum(coverage, 1e-8)
            stocks = np.where(ok, changes, basket[:, None])
            panels[key] = (np.column_stack((stocks, etfs)), coverage >= max(.25, w.sum() * .45), w)
        x, valid, w = panels[key]
        span = slice(i - n, i)
        if valid[span].sum() < 25 or (i < len(y) and not valid[i]):
            if i == len(y):
                return None
            errors.append(fallback[i - TRAIN_WINDOW])
            continue
        prior = np.r_[w, np.zeros(etfs.shape[1])]
        penalty = np.diag(np.r_[np.full(len(w), 180.0),
                               np.full(etfs.shape[1], 25)])
        a = x[span]
        at = a.T * (weights * valid[span])
        b = prior + np.linalg.solve(at @ a + penalty, at @ (y[span] - a @ prior))
        size = len(w)
        b[:size] = np.clip(b[:size], prior[:size] * .1, prior[:size] * 2)
        if i < len(y):
            errors.append(abs(float(x[i] @ b - y[i])))
    total = b[:size].sum()
    # Keep the wire format and the disclosed total. Relative weights describe model exposure only.
    blend = b[:size] / total * w.sum()
    stocks = [(s, float(v*100)) for (s, _), v in zip(q["holdings"], blend)]
    return np.r_[total, b[size:]], errors, stocks


def fit(fund, prices, quarters, tail_errors, *, adaptive=True):
    """Point-in-time Top-10 + ETF hybrid regression with disclosure-date guard and conservative error band."""
    code = fund["code"]
    symbols = FACTORS.get(code, BASKET)
    need = TRAIN_WINDOW + VAL_WINDOW + 1
    rows = fund["series"][-need:]
    if len(rows) < need:
        return None
    try:
        etf_vals = np.array([[nav, *(prices[s][day] for s in symbols)] for day, nav, *_ in rows])
    except KeyError:
        return None
    etf_rets_full = (etf_vals[1:] / etf_vals[:-1] - 1) * 100
    if not np.isfinite(etf_rets_full).all() or np.abs(etf_rets_full).max() > 21:
        return None
    y = etf_rets_full[:, 0]
    x_etf = etf_rets_full[:, 1:]
    is_active = len(symbols) > 1
    lam = 10.0 if is_active else 5.0

    beta_etf, errs_etf = _eval_ridge(y, x_etf, is_active, lam)

    use_hybrid = False
    chosen_beta, chosen_errors = beta_etf, errs_etf
    latest_q = next((q for q in quarters if q["disclosedAfter"] <= rows[-1][0]), None)
    latest_valid_top10 = [(sym, w) for sym, w in (latest_q["holdings"] if latest_q else []) if len(prices.get(sym, {})) >= 80]
    top10_weight_sum = round(sum(w for _, w in latest_valid_top10), 1)
    style_drift = False
    drift_note = ""
    report_age_days = 0
    if latest_q:
        report_age_days = sum(1 for d in opendate if latest_q["periodEnd"] < d <= rows[-1][0])

    updated = (_adaptive(rows, prices, quarters, y, x_etf, errs_etf)
               if adaptive and code in ("024481", "016874") and latest_q else None)
    if updated:
        chosen_beta, chosen_errors, latest_valid_top10 = updated
        top10_weight_sum = round(sum(w for _, w in latest_valid_top10), 1)
        use_hybrid = True
        recent = float(np.mean(chosen_errors[-15:]))
        prior = float(np.mean(chosen_errors[:25]))
        if recent > max(.85, prior * 1.65):
            style_drift = True
            drift_note = f"近 15 日重仓拟合误差放大（{recent:.2f}% vs 前期 {prior:.2f}%），疑似季中调仓"
    elif is_active and latest_q and latest_valid_top10 and top10_weight_sum >= 25.0:
        val_days = [rows[k][0] for k in range(TRAIN_WINDOW + 1, len(rows))]
        post_disclosure_val = sum(1 for d in val_days if d >= latest_q["disclosedAfter"])
        if post_disclosure_val < 20:
            drift_note = f"最新季报（{latest_q['periodEnd']}）公布后样本不足 20 日，暂禁用重仓融合防前视偏差"
        else:
            top10_rets = []
            ok = True
            for k in range(1, len(rows)):
                d_prev, d_cur = rows[k - 1][0], rows[k][0]
                # P1-4: strictly require an ALREADY-disclosed quarter (disclosedAfter <= d_cur); never fall back to future quarters!
                q_active = next((q for q in quarters if q["disclosedAfter"] <= d_cur), None)
                if q_active is None:
                    ok = False
                    break
                q_holdings = [(sym, w) for sym, w in q_active["holdings"] if len(prices.get(sym, {})) >= 80]
                q_w_total = sum(w for _, w in q_holdings)
                w_sum, r_sum = 0.0, 0.0
                for sym, w in q_holdings:
                    pmap = prices[sym]
                    if d_prev in pmap and d_cur in pmap:
                        r_sum += w * ((pmap[d_cur] / pmap[d_prev] - 1) * 100)
                        w_sum += w
                if q_w_total <= 0 or w_sum < q_w_total * 0.45:
                    ok = False
                    break
                top10_rets.append(r_sum / w_sum)
            if ok and len(top10_rets) == len(y):
                x_top = np.array(top10_rets, dtype=float)[:, None]
                if np.isfinite(x_top).all():
                    x_hyb = np.hstack([x_top, x_etf])
                    beta_hyb, errs_hyb = _eval_ridge(y, x_hyb, True, 10.0)
                    # Choose on the older half, reserve the last 20 closes for diagnostics.
                    if np.mean(errs_hyb[:-20]) < np.mean(errs_etf[:-20]):
                        use_hybrid = True
                        chosen_beta, chosen_errors = beta_hyb, errs_hyb
                        err_recent15 = float(np.mean(errs_hyb[-15:]))
                        err_prior25 = float(np.mean(errs_hyb[:25]))
                        if err_recent15 > max(0.85, err_prior25 * 1.65):
                            style_drift = True
                            drift_note = f"近 15 日重仓拟合误差放大（{err_recent15:.2f}% vs 前期 {err_prior25:.2f}%），疑似季中调仓"
                    else:
                        style_drift = True
                        drift_note = "前 20 日重仓融合未改善误差，使用 ETF 篮子"

    mae = float(np.mean(chosen_errors))
    recent_mae = float(np.mean(chosen_errors[-20:]))
    baseline = float(np.mean(np.abs(y[-VAL_WINDOW:])))
    p90_40 = float(np.quantile(chosen_errors, 0.9))
    p90_20 = float(np.quantile(chosen_errors[-20:], 0.9))
    p90_tail = float(np.quantile(tail_errors, 0.9)) if len(tail_errors) >= 10 else 0.0
    # Conservative multiplier k=1.3 for HK 16:00 close mismatch (016874), drift, or stale quarter (>60 trading days)
    has_hk = any(sym.startswith("hk") for sym, _ in latest_valid_top10)
    needs_margin = style_drift or has_hk or (is_active and report_age_days > 60)
    k = 1.3 if needs_margin else 1.0
    band = max(0.3, p90_40, p90_20, p90_tail) * k

    quality = "低" if mae > 1.5 or recent_mae > 1.65 or mae >= 0.8 * baseline else "中"
    if mae <= 0.5 and recent_mae <= 0.6 and not needs_margin and quality != "低":
        quality = "较高"
    method = (
        f"前十大重仓({top10_weight_sum:.0f}%·{latest_q['periodEnd']}) + 7只ETF 融合"
        if use_hybrid and latest_q
        else ("7只ETF 指数衰减加权" if is_active else "单跟踪ETF 岭回归")
    )
    if updated:
        method = f"重仓股动态权重（{latest_q['periodEnd']} 季报）+ 7 只 ETF"
    return dict(
        version="val-adaptive-v1.1" if updated else "quote-ridge-v1.0",
        adaptive=bool(updated),
        symbols=symbols,
        top10=latest_valid_top10 if use_hybrid else [],
        top10WeightSum=top10_weight_sum,
        useHybrid=use_hybrid,
        beta=chosen_beta,
        diagnostics=dict(
            closeMAE=round(mae, 3),
            recentMAE=round(recent_mae, 3),
            valDays=VAL_WINDOW,
            holdoutDays=20,
            holdoutEtfMAE=round(float(np.mean(errs_etf[-20:])), 3),
            weighted=is_active,
            method=method,
            styleDrift=style_drift,
            driftNote=drift_note,
            bandMultiplier=k,
            reportAgeDays=report_age_days,
            quality=quality,
            band=round(band, 3),
        ),
    )


def closing_ticks(prices, ticks, previous, fetched_at, now):
    # Never use an in-progress daily bar, a previous close, or a delayed pre-close tick.
    day = now.date().isoformat()
    result = {}
    for symbol, bars in prices.items():
        hk = symbol.startswith("hk")
        if hk and hk_session(day) != day:
            continue
        close = now.replace(hour=(12 if day in HK_HALF else 16) if hk else 15, minute=0, second=0, microsecond=0)
        if now < close:
            continue
        tick = ticks.get(symbol)
        if tick and close <= tick[0] <= min(now, close + timedelta(minutes=15)):
            result[symbol] = tick
        elif (fetched_at >= close + timedelta(minutes=5) and day in bars and previous in bars
              and 0.4 < bars[day] / bars[previous] < 2):
            result[symbol] = (close, (bars[day] / bars[previous] - 1) * 100, bars[previous])
    return result


def assess(fund, model, prices, ticks, now, session):
    code = fund["code"]
    item = dict(
        code=code,
        name=FUNDS[code],
        latest=fund["latest"],
        stage=fund["stage"],
        signal="暂停",
        tone="pause",
        reason="缺少连续行情或净值",
        quality="未知",
        estMove=None,
    )
    if model is None:
        return item, None
    symbols = model["symbols"]
    beta = model["beta"]
    diagnostics = model["diagnostics"]
    item.update(diagnostics)
    closing = session == "已收盘"
    if session not in ("盘中", "尾盘", "已收盘"):
        item["reason"] = session
        return item, None
    if fund["forDay"] != now.date().isoformat():
        item["reason"] = "上一交易日净值未确认"
        return item, None
    if any(s not in ticks for s in symbols):
        item["reason"] = "ETF 行情不完整"
        return item, None
    if session == "尾盘":
        start = now.replace(hour=14, minute=45, second=0, microsecond=0)
        ticks = {s: t for s, t in ticks.items() if t[0] >= start}
        if any(s not in ticks for s in symbols):
            item["reason"] = "等待 14:45 后的行情"
            return item, None
    etf_oldest = min(ticks[s][0] for s in symbols)
    item["asOf"] = etf_oldest.isoformat(timespec="seconds")
    if not closing and any(not 0 <= (now - ticks[s][0]).total_seconds() <= 180 for s in symbols):
        item["reason"] = "行情时间异常或滞后超过 3 分钟"
        return item, None
    if any(not (ticks[s][2] > 0 and abs(prices[s][fund["latest"]] / ticks[s][2] - 1) <= 0.005)
           for s in symbols):
        item["reason"] = "行情昨收与日线不一致"
        return item, None

    etf_moves = [ticks[s][1] for s in symbols]
    if model["useHybrid"]:
        w_sum, r_sum = 0.0, 0.0
        fresh_stamps = [etf_oldest]
        for sym, w in model["top10"]:
            tk = ticks.get(sym)
            if not tk:
                continue
            age = (now - tk[0]).total_seconds()
            if tk[0].date() == now.date() and (closing or 0 <= age <= 180):
                r_sum += w * tk[1]
                w_sum += w
                fresh_stamps.append(tk[0])
        if w_sum < model["top10WeightSum"] * 0.45:
            item["reason"] = "重仓股实时行情覆盖不足"
            return item, None
        oldest = min(fresh_stamps)
        item["asOf"] = oldest.isoformat(timespec="seconds")
        features = [r_sum / w_sum, *etf_moves]
    else:
        oldest = etf_oldest
        features = etf_moves

    move = float(beta @ features)
    if not math.isfinite(move) or abs(move) > 20:
        item["reason"] = "估算异常"
        return item, None
    if closing:
        item["closeEstimate"] = dict(day=now.date().isoformat(), move=round(move, 2))
        item["reason"] = "收盘估算仅供参考"
        item.pop("asOf", None)
        return item, None
    item["estMove"] = round(move, 2)
    end = (15, 0) if session == "尾盘" else ((11, 30) if now.hour < 12 else (14, 45))
    cutoff = now.replace(hour=end[0], minute=end[1], second=0, microsecond=0)
    item["expires"] = min(oldest + timedelta(minutes=10), cutoff).isoformat(timespec="seconds")
    if item["quality"] == "低":
        item["reason"] = "历史拟合误差较大"
    else:
        item.update(signal="估算有效", tone="hold", reason="仅含行情，个人决策在本机计算")
    return item, move


def review(fund, records):
    navs = fund["series"]
    returns = {b[0]: (b[1] / a[1] - 1) * 100 for a, b in zip(navs, navs[1:])}
    errors = [{"day": d, "error": round(abs(records[d] - returns[d]), 3)}
              for d in sorted(records) if d in returns][-20:]
    return {
        "history": errors,
        "tailMAE": round(sum(e["error"] for e in errors) / len(errors), 3) if errors else None,
        "pending": [d for d in records if d not in returns],
    }


def window(now):
    if now.date().isoformat() not in opendate:
        return "休市"
    t = now.strftime("%H:%M")
    if "14:45" <= t < "15:00":
        return "尾盘"
    if "09:30" <= t < "11:30" or "13:00" <= t < "14:45":
        return "盘中"
    if t >= "15:00":
        return "已收盘"
    return "盘前" if t < "09:30" else "午休"


def pack_model(fund, model, prices):
    """Only public coefficients and reference closes. No holdings or broker credentials."""
    return {**model, "beta": model["beta"].tolist(),
            "closes": {s: prices[s][fund["latest"]] for s in model["symbols"]}}


def mark_valuation(item, fund, model, prices, ticks, now, session):
    """A second quote for display only. Never replace the signal, its band or tail history."""
    if not model:
        return
    mark, _ = assess(fund, model, prices, ticks, now, session)
    if mark.get("closeEstimate"):
        item["closeEstimate"] = {**mark["closeEstimate"], "adaptive": True}
    elif mark.get("estMove") is not None and mark.get("quality") != "低":
        item["valuation"] = dict(move=mark["estMove"], asOf=mark["asOf"], expires=mark["expires"])


def recent_bars(streams, count=160):
    return {symbol: {day: bars[day] for day in sorted(bars)[-count:]}
            for symbol, bars in streams.items()}


def rebound_links(funds, quarters, prices, volumes):
    """Close-only, trailing sector proxy and holdings available as of each day."""
    links = {}
    for fund in funds:
        code, series = fund["code"], fund["series"]
        links[code] = {}
        for i in range(60, len(series)):
            day = series[i][0]
            risk = risk_layers(code, series[i-60:i+1], quarters, prices, volumes)
            if not risk["sector"] or risk["breadth"] is None:
                continue
            proxy = prices[risk["sector"]["symbol"]]
            positive = sum(stock["weight"] for stock in risk["stocks"] if stock["change"] > 0)
            valid = sum(stock["weight"] for stock in risk["stocks"])
            links[code][day] = bool(proxy[day] > proxy[series[i-1][0]] and positive >= valid / 2)
    return links


def local_tail(report, clock=lambda: datetime.now(TZ), fetch=quotes):
    """Read-only independent quote refresh. Never update the official frozen cohort."""
    now = clock()
    day = now.date().isoformat()
    if window(now) != "尾盘":
        raise ValueError("非交易日尾盘")
    pulse = report["pulse"]
    funds = report["funds"]
    if (report["scope"] != "portfolio" or pulse["base"] != report["generated"]
            or [f["code"] for f in funds] != list(FUNDS)
            or [r["code"] for r in pulse["funds"]] != list(FUNDS)):
        raise ValueError("报告版本不一致")
    previous = opendate[opendate.index(day) - 1]
    models, prices, symbols = {}, {}, set()
    valuations = {}
    for key, target in (("quoteModel", models), ("valuationModel", valuations)):
        for fund, old in zip(funds, pulse["funds"]):
            code = fund["code"]
            model = old.get(key)
            if (not model or fund["forDay"] != day or fund["latest"] != previous
                    or old["latest"] != previous or fund["series"][-1][0] != previous):
                continue
            if key == "valuationModel" and (code not in ("024481", "016874") or code not in models
                    or model.get("closes") != models[code]["closes"]):
                continue
            etfs = FACTORS.get(code, BASKET)
            stocks = model["top10"]
            if (tuple(model["symbols"]) != etfs or len(stocks) > 10
                    or any(not re.fullmatch(r"(sh|sz|bj)\d{6}|hk\d{5}", s) or not 0 < w <= 100 for s, w in stocks)
                    or bool(stocks) != model["useHybrid"]
                    or len(model["beta"]) != len(etfs) + int(bool(stocks))
                    or not all(math.isfinite(x) for x in model["beta"])
                    or not all(0 < model["closes"][s] < 1e7 for s in etfs)):
                raise ValueError("模型参数不完整")
            if key == "quoteModel":
                for sym in etfs:
                    prices[sym] = {previous: model["closes"][sym]}
            target[code] = {**model, "beta": np.asarray(model["beta"], dtype=float)}
            symbols.update(etfs)
            symbols.update(s for s, _ in stocks)
    if not symbols:
        raise ValueError("缺少与上一交易日对齐的模型")
    ticks = fetch(symbols)
    now = clock()
    if window(now) != "尾盘" or now.date().isoformat() != day:
        raise ValueError("已过尾盘")
    ticks = {sym: tick for sym, tick in ticks.items() if tick[0] >= now.replace(hour=14, minute=45, second=0, microsecond=0)}
    rows = []
    for fund, old in zip(funds, pulse["funds"]):
        item, _ = assess(fund, models.get(fund["code"]), prices, ticks, now, "尾盘")
        mark_valuation(item, fund, valuations.get(fund["code"]), prices, ticks, now, "尾盘")
        for key in ("history", "tailMAE", "risk", "driftMonitor"):
            item[key] = old.get(key)
        for stock in (item["risk"] or {}).get("stocks", []):
            stock.pop("live", None)
        if len(item["history"]) >= 5 and item["tailMAE"] > 1.5:
            item.update(quality="低", signal="暂停", tone="pause", reason="实测尾盘误差过大")
        rows.append(item)
    return dict(base=report["generated"], day=day, generated=now.isoformat(timespec="seconds"),
                session="尾盘", funds=rows, source="local")


def tail_wait(now, schedule):
    # Late cron jobs are interchangeable. Never stall interactive releases.
    if not schedule or now.date().isoformat() not in opendate:
        return 0
    delay = (now.replace(hour=14, minute=45, second=15, microsecond=0) - now).total_seconds()
    return delay if 0 < delay <= 50 * 60 + 15 else 0


def publish():
    report = json.loads((PUBLIC / "report.json").read_text(encoding="utf8"))
    if report.get("scope") != "portfolio":
        raise ValueError("请先重新生成公开行情报告")
    funds = report["funds"]
    if [f["code"] for f in funds] != list(FUNDS):
        raise ValueError("基金列表不匹配")
    state = Path(os.environ["RUNNER_TEMP"]) / "fund-quant-tail.json" if os.getenv("GITHUB_ACTIONS") else None
    FEED_DATES.clear()
    ledger = json.loads(state.read_text()) if state and state.exists() else {}

    with ThreadPoolExecutor(max_workers=3) as pool:
        quarters_map = dict(zip([f["code"] for f in funds], pool.map(fetch_top10_quarters, [f["code"] for f in funds])))
    stock_symbols = sorted(
        {sym for qs in quarters_map.values() for q in qs for sym, _ in q["holdings"]} - set(BASKET)
    )
    all_symbols = list(BASKET) + stock_symbols
    fetched_at = datetime.now(TZ)
    last = min(f["latest"] for f in funds)
    # Retry another provider only on missing or overdue bars.
    research_volumes = {}
    depth = max(160, max(len(f["series"]) for f in funds) + 30)
    with ThreadPoolExecutor(max_workers=3) as pool:
        streams = pool.map(lambda sym: history(sym, limit=depth, volumes=research_volumes,
                           expected=hk_session(last) if sym.startswith("hk") else last), all_symbols)
        research_prices = dict(zip(all_symbols, streams))
    prices, volumes = recent_bars(research_prices), recent_bars(research_volumes)

    # Repeated intraday refreshes reuse the reference from the same official NAV report.
    if "benchmarkNavs" in report:
        with ThreadPoolExecutor(max_workers=2) as pool:
            indexes = dict(zip(INDEXES, pool.map(benchmark_history, INDEXES)))
        report["ma500"] = reference(last, indexes, report.pop("benchmarkNavs"))

    models, valuations = {}, {}
    for f in funds:
        code = f["code"]
        rev_prev = review(f, ledger.get(code, {}))
        tail_errs = [e["error"] for e in rev_prev["history"]]
        quarters = [] if code in FACTORS else quarters_map[code]
        models[code] = fit(f, prices, quarters, tail_errs, adaptive=False)
        if code in ("024481", "016874"):
            candidate = fit(f, prices, quarters, [])
            if candidate and candidate["adaptive"]:
                valuations[code] = candidate

    now = datetime.now(TZ)
    delay = tail_wait(now, os.getenv("SCHEDULE"))
    if delay:
        print(f"按实际到达时间预热，等待 {delay:.0f} 秒再取价", flush=True)
        time.sleep(delay)
    # Monitor raw HK timestamps separately: the tail filter deliberately removes holiday closes.
    raw_hk = {}
    def capture(symbols):
        batch, limited = quote_batch(symbols)
        raw_hk.update({s:t for s,t in batch.items() if s.startswith('hk')})
        return batch, limited

    primary, now, attempts = sample_quotes(all_symbols, models, fetch=capture)
    closes = {s: prices[s].get(last, 0) for s in BASKET}
    ticks, now, backup = quote_backup(primary, models, now, closes=closes)
    day = now.date().isoformat()
    session = window(now)
    raw_days = {sym: tick[0].date().isoformat() for sym,tick in primary.items() if tick[0] <= now}
    if hk_session(day) != day or day in HK_HALF and now.hour >= 12:
        raw_days.update({s:t[0].date().isoformat() for s,t in raw_hk.items() if t[0]<=now})
    quote_days = {sym: raw_days.get(sym) for sym in BASKET}
    if session == "已收盘":
        ticks = closing_ticks(prices, ticks, opendate[opendate.index(day) - 1], fetched_at, now)
    result = []
    for f in funds:
        code = f["code"]
        item, move = assess(f, models[code], prices, ticks, now, session)
        if models[code] is not None:
            item["quoteModel"] = pack_model(f, models[code], prices)
        if code in valuations:
            item["valuationModel"] = pack_model(f, valuations[code], prices)
            mark_valuation(item, f, valuations[code], prices, ticks, now, session)
        risk = risk_layers(code, f["series"], quarters_map, prices, volumes)
        if item.get("estMove") is not None:
            for stock in risk["stocks"]:
                tick = ticks.get(stock["symbol"])
                if tick and 0 <= (now - tick[0]).total_seconds() <= 180:
                    stock["live"] = dict(at=tick[0].isoformat(timespec="seconds"), move=round(tick[1], 2))
        # The closing move belongs to the reference ETF, never to the fund itself.
        proxy = (risk.get("sector") or {}).get("symbol")
        tick = ticks.get(proxy)
        if (session == "已收盘" and tick and tick[0].date() == now.date()
                and "15:00" <= tick[0].strftime("%H:%M") <= "15:10" and tick[0] <= now):
            item["sectorClose"] = dict(symbol=proxy, move=round(tick[1], 2), at=tick[0].isoformat(timespec="seconds"))
        item["risk"] = risk
        if code not in FACTORS:
            imp = evaluate_implied_exposures(code, f["series"], prices)
            if imp:
                item["impliedExposure"] = {
                    "asOf": imp["asOf"],
                    "disclaimer": imp["disclaimer"],
                    "method": imp["primaryMethod"],
                    "exposures": imp["primaryExposures"],
                    "unexplainedSharePct": imp["unexplainedSharePct"],
                }
            dr = evaluate_manager_drift(code, f["series"], quarters_map[code], prices)
            if dr:
                item["driftMonitor"] = {
                    "asOf": dr["asOf"],
                    "alert": dr["currentAlert"],
                    "label": dr["currentLabel"],
                    "metrics": dr["currentMetrics"],
                    "excludedAnomalies": dr["excludedAnomalies"],
                }
        records = ledger.setdefault(code, {})
        if session == "尾盘" and move is not None:
            records.setdefault(day, move)
        ledger[code] = {d: records[d] for d in sorted(records)[-30:]}
        item.update(review(f, ledger[code]))
        if len(item["history"]) >= 5 and item["tailMAE"] > 1.5:
            item.update(quality="低", signal="暂停", tone="pause", reason="实测尾盘平均误差超过 1.5 个百分点")
        result.append(item)
        print(
            code,
            item["signal"],
            f"[{item.get('method', '无')}]",
            "40日MAE",
            item.get("closeMAE"),
            "误差带",
            item.get("band"),
            f"(k={item.get('bandMultiplier')})",
            "漂移",
            item.get("styleDrift"),
        )
    if session in ("盘中", "尾盘") and not any(i.get("expires") for i in result):
        print("::warning::无基金通过行情时效与完整性检查，全部暂停")
    if state:
        state.write_text(json.dumps(ledger, allow_nan=False))
    payload = dict(
        generated=now.isoformat(timespec="seconds"),
        base=report["generated"],
        session=session,
        attempts=attempts,
        quoteProvider='东财' if backup else '腾讯',
        day=day,
        funds=result,
    )
    report["pulse"] = payload
    from challenges import breadth, external
    try:
        # ETF volume is used only by a separate challenger on dates with prior history.
        heat = {}
        for symbol in BASKET[:4]:
            stream = volumes.get(symbol, {})
            days = sorted(d for d in stream if d <= last and stream[d] > 0)
            for k in range(20, len(days)):
                ratio = stream[days[k]] / np.mean([stream[d] for d in days[k-20:k]])
                if math.isfinite(ratio):
                    heat.setdefault(days[k], []).append(float(ratio))
        report["volumeHeat"] = {d: round(float(np.median(v)), 3) for d, v in heat.items() if len(v) >= 3}
        report["reboundLinks"] = rebound_links(funds, quarters_map, research_prices, research_volumes)
        snapshot = breadth(last, quarters_map, prices, volumes)
        report["breadth"] = snapshot
    except (ValueError, TypeError, KeyError, IndexError) as exc:
        print("研究样本缺失", type(exc).__name__)

    from source_health import market_observations, update
    directory = state.parent if state else None
    try:
        file = directory / 'fund-quant-feeds.json' if directory else None
        stored = json.loads(file.read_text()) if file and file.exists() else {}
        data = stored.get(last, {})
        observations = {}
        checked = set()
        if session != '尾盘' and (data.get('basis') is None or data.get('margin') is None):
            details = {}
            spot = history('sh000300', expected=last).get(last)
            margin, basis = external(last, spot, details)
            checked.add('margin')
            if spot:
                checked.add('basis')
            if margin is not None:
                data.update(margin=margin, marginSource=details.get('marginSource'))
            elif details.get('marginConflict'):
                data.pop('margin', None)
            if basis is not None:
                data.update({k:v for k,v in details.items() if not k.startswith(('margin','pending'))}, basis=basis)
                prior = max((d for d in stored if d < last and stored[d].get('contract')), default=None)
                data['roll'] = bool(prior and stored[prior]['contract'] != details['contract'])
            stored[last] = data
            if file:
                file.write_text(json.dumps(stored, allow_nan=False))
        if session != '尾盘':
            for label, key in [('沪深融资','margin'),('中金所 IF','basis')]:
                if key not in checked:
                    observations[label] = (last if key in data else None, '已缓存' if key in data else '缺现货',
                                           dict(period=last, via=data.get('marginSource') if key=='margin' else None))
                elif key == 'margin':
                    observations[label] = margin_observation(last, now, opendate, margin, details)
                elif basis is not None:
                    observations[label] = (last, '成功')
                else:
                    observations[label] = (None, '失败', dict(period=last))
        report['derivatives'] = dict(data, day=last)
        if report.get('breadth'):
            report['breadth'].update(data)
        owners = {}
        for code, qs in quarters_map.items():
            for q in qs:
                for sym,_ in q["holdings"]:
                    owners.setdefault(sym, set()).add(code)
            for sym in FACTORS.get(code, BASKET):
                owners.setdefault(sym, set()).add(code)
        observations.update(market_observations(FEED_DATES, last, owners=owners,
                             recovered={s for s,bars in prices.items() if bars and max(bars) >= (hk_session(last) if s.startswith('hk') else last)}))
        quote_day = max(d for d in opendate if d < day or d == day and session != '盘前')
        hk_day = day if now.hour*60+now.minute >= 570 else (now.date()-timedelta(days=1)).isoformat()
        slot = '收盘' if quote_day != day or session == '已收盘' else ('上午' if now.hour < 13 else '尾盘' if session == '尾盘' else '下午')
        meta = dict(owners=owners, hk_day=hk_day, slot=slot, recovered=backup or ())
        observations.update(market_observations({'腾讯即时 ETF':quote_days}, quote_day, **meta))
        for prefix, label in [(False,'腾讯即时 A 股'),(True,'腾讯即时港股')]:
            group = {sym:raw_days.get(sym) for sym in stock_symbols if sym.startswith('hk') == prefix}
            observations.update(market_observations({label:group}, quote_day, **meta))
        if backup is not None:
            observations['东财即时备用'] = (day if backup else None, '成功' if backup else '未改善',
                                          dict(period=quote_day+slot))
        fallback = set(report.get('cachedNavs', []))
        due = opendate[opendate.index(day)-1] if day in opendate and now.hour < 23 else max(d for d in opendate if d <= day)
        for fund in funds:
            code = fund['code']
            observations['天天基金 ' + code] = (fund['latest'], '失败' if code in fallback or fund['latest'] < due else '成功', dict(period=due))
            quarter = next(iter(quarters_map[code]), {}).get('periodEnd')
            fresh = quarter and (date.fromisoformat(day) - date.fromisoformat(quarter)).days <= 130
            observations['季度持仓 ' + code] = (quarter, '成功' if fresh else '失败', dict(period=due))
        if session in ('盘中', '尾盘'):
            count = sum(r.get('signal') == '估算有效' for r in result)
            observations['盘中估算齐全'] = (day if count == 5 else None, '成功' if count == 5 else '失败', dict(period=day+slot))
        report['sources'] = update(directory / 'fund-quant-health.json' if directory else None, observations, day)
    except (OSError, ValueError, TypeError, KeyError) as exc:
        print('::warning::数据监控异常', type(exc).__name__)
    (PUBLIC / "report.json").write_text(
        json.dumps(report, ensure_ascii=False, allow_nan=False, separators=(",", ":")),
        encoding="utf8",
    )
    print(session, "行情返回", len(ticks), "/", len(all_symbols), "只标的，拟合完成", sum(m is not None for m in models.values()), "只基金")


if __name__ == "__main__":
    if sys.argv[1:] == ["--local-tail"]:
        with redirect_stdout(sys.stderr):
            local = local_tail(json.load(sys.stdin))
        print(json.dumps(local, ensure_ascii=False, allow_nan=False))
    elif not sys.argv[1:]:
        publish()
    else:
        raise SystemExit("Unknown command")
