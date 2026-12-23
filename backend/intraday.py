"""Point-in-time ETF proxy model. Keep estimates separate from confirmed NAVs."""
import json
import math
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import requests
from xalpha.cons import opendate

from report import FUNDS, ROOT, TZ

PUBLIC = ROOT / "frontend/public"
BASKET = ("sh515880", "sh588200", "sz159995", "sh515260", "sz159915", "sh510300", "sh512100")
FACTORS = {"020900": ("sh515880",), "017470": ("sh588200",)}
HEADERS = {"User-Agent": "Mozilla/5.0"}


def history(symbol):
    url = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get"
    try:
        r = requests.get(url, params={"param": f"{symbol},day,,,110,qfq"}, headers=HEADERS, timeout=10)
        r.raise_for_status()
        data = r.json()["data"][symbol]
        bars = data.get("qfqday") or data["day"]
        prices = {row[0]: float(row[2]) for row in bars}
        if len(prices) != len(bars) or any(not math.isfinite(v) or v <= 0 for v in prices.values()):
            raise ValueError("日线价格无效")
        return prices
    except (requests.RequestException, ValueError, KeyError, IndexError, TypeError) as err:
        print(symbol, "日线不可用", type(err).__name__)
        return {}


def quotes():
    try:
        r = requests.get("https://qt.gtimg.cn/q=" + ",".join(BASKET), timeout=8, headers=HEADERS)
        r.raise_for_status()
    except requests.RequestException as err:
        print("行情不可用", type(err).__name__)
        return {}
    result = {}
    for symbol, raw in re.findall(r'v_([a-z]{2}\d{6})="([^"]+)"', r.content.decode("gb18030", "replace")):
        fields = raw.split("~")
        try:
            last, prev = float(fields[3]), float(fields[4])
            stamp = datetime.strptime(fields[30], "%Y%m%d%H%M%S").replace(tzinfo=TZ)
            if symbol[2:] == fields[2] and 0 < prev and 0.79 <= last / prev <= 1.21:
                result[symbol] = (stamp, (last / prev - 1) * 100, prev)
        except (ValueError, IndexError):
            continue
    return result


def fit(fund, prices):
    # Each of 20 out-of-sample close-to-close predictions uses the preceding 60 days.
    symbols = FACTORS.get(fund["code"], BASKET)
    rows = fund["series"][-81:]
    if len(rows) < 81:
        return None
    try:
        values = np.array([[nav, *(prices[s][day] for s in symbols)] for day, nav, *_ in rows])
    except KeyError:
        return None
    returns = (values[1:] / values[:-1] - 1) * 100
    if not np.isfinite(returns).all() or np.abs(returns).max() > 21:
        return None
    y, x = returns[:, 0], returns[:, 1:]
    errors = []
    for i in range(60, 81):
        block = x[i-60:i]
        # Small ridge penalty on percentage-point returns, no daily drift assumption.
        beta = np.linalg.solve(block.T @ block + 5 * np.eye(len(symbols)), block.T @ y[i-60:i])
        if i < 80:
            errors.append(abs(float(x[i] @ beta - y[i])))
    mae = float(np.mean(errors))
    baseline = float(np.mean(np.abs(y[-20:])))
    band = max(0.3, float(np.quantile(errors, .9)))
    quality = "低" if mae > 1.5 or mae >= .8 * baseline else "中"
    if len(symbols) == 1 and mae <= .5 and quality != "低":
        quality = "较高"
    return symbols, beta, dict(closeMAE=round(mae, 3), quality=quality, band=round(band, 3))


def decide(fund, move):
    """One tentative observation at today's close, never written to the xalpha history."""
    series = fund["series"]
    nav = series[-1][1] * (1 + move / 100)
    fast = (sum(r[1] for r in series[-19:]) + nav) / 20
    slow = (sum(r[1] for r in series[-59:]) + nav) / 60
    stage = fund["stage"]
    if fast <= slow:
        return ("卖出预警" if stage else "等待"), "估算后 20 日线未高于 60 日线"
    if fund["locked"]:
        return "等待", "赎回后的模拟等待期未结束"
    if nav <= fast:
        return ("持有观察" if stage else "等待"), "估算值未站上 20 日线"
    if stage == 0:
        return "买入观察", "趋势向上且估算值高于 20 日线"
    if stage == 1:
        if all(n > m20 > m60 for _, n, m20, m60 in series[-4:]):
            return "加仓观察", "含本次估算连续五天满足条件"
        return "持有观察", "尚未连续五天满足条件"
    return "持有观察", "模拟仓位已达两档"


def assess(fund, model, prices, ticks, now, session):
    code = fund["code"]
    item = dict(code=code, name=FUNDS[code], latest=fund["latest"], stage=fund["stage"],
                signal="暂停", reason="缺少连续行情或净值", quality="未知")
    if model is None:
        return item, None
    symbols, beta, diagnostics = model
    item.update(diagnostics)
    if session not in ("盘中", "尾盘"):
        item["reason"] = session
        return item, None
    if fund["forDay"] != now.date().isoformat():
        item["reason"] = "上一交易日净值未确认"
        return item, None
    if any(s not in ticks for s in symbols):
        item["reason"] = "行情不完整"
        return item, None
    oldest = min(ticks[s][0] for s in symbols)
    item["asOf"] = oldest.isoformat(timespec="seconds")
    if any(not 0 <= (now - ticks[s][0]).total_seconds() <= 180 for s in symbols):
        item["reason"] = "行情时间异常或滞后超过 3 分钟"
        return item, None
    if any(abs(prices[s][fund["latest"]] / ticks[s][2] - 1) > .005 for s in symbols):
        item["reason"] = "行情昨收与日线不一致"
        return item, None
    move = float(beta @ [ticks[s][1] for s in symbols])
    if not math.isfinite(move) or abs(move) > 20:
        item["reason"] = "估算异常"
        return item, None
    end = (15, 0) if session == "尾盘" else ((11, 30) if now.hour < 12 else (14, 45))
    cutoff = now.replace(hour=end[0], minute=end[1], second=0, microsecond=0)
    item["expires"] = min(oldest + timedelta(minutes=10), cutoff).isoformat(timespec="seconds")
    if item["quality"] == "低":
        item["reason"] = "历史拟合误差较大"
    else:
        band = diagnostics["band"]
        signal, reason = decide(fund, move)
        if any(decide(fund, move + delta)[0] != signal for delta in (-band, band)):
            item["reason"] = "估算误差范围内信号不稳定"
        else:
            item.update(signal=signal, reason=reason)
    return item, move


def review(fund, records):
    navs = fund["series"]
    returns = {b[0]: (b[1] / a[1] - 1) * 100 for a, b in zip(navs, navs[1:])}
    # Reconcile on any later run, including the next morning if NAV publication was late.
    errors = [{"day": d, "error": round(abs(records[d] - returns[d]), 3)}
              for d in sorted(records) if d in returns][-20:]
    return {"history": errors, "tailMAE": round(sum(e["error"] for e in errors) / len(errors), 3)
            if errors else None, "pending": [d for d in records if d not in returns]}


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


def publish():
    report = json.loads((PUBLIC / "report.json").read_text(encoding="utf8"))
    funds = report["funds"]
    if [f["code"] for f in funds] != list(FUNDS):
        raise ValueError("基金列表不匹配")
    state = Path(os.environ["RUNNER_TEMP"]) / "fund-quant-tail.json" if os.getenv("GITHUB_ACTIONS") else None
    ledger = json.loads(state.read_text()) if state and state.exists() else {}
    with ThreadPoolExecutor(max_workers=5) as pool:
        prices = dict(zip(BASKET, pool.map(history, BASKET)))
    models = {f["code"]: fit(f, prices) for f in funds}
    now = datetime.now(TZ)
    if os.getenv("SCHEDULE") == "20 6 * * 1-5" and now.date().isoformat() in opendate:
        delay = (now.replace(hour=14, minute=45, second=0, microsecond=0) - now).total_seconds()
        if 0 < delay <= 25 * 60:
            time.sleep(delay)
    ticks = quotes()
    now = datetime.now(TZ)
    day = now.date().isoformat()
    session = window(now)
    result = []
    for f in funds:
        code = f["code"]
        item, move = assess(f, models[code], prices, ticks, now, session)
        records = ledger.setdefault(code, {})
        if session == "尾盘" and move is not None:
            # Keep only the first genuine tail observation for each trading day.
            records.setdefault(day, move)
        ledger[code] = {d: records[d] for d in sorted(records)[-30:]}
        item.update(review(f, ledger[code]))
        if len(item["history"]) >= 5 and item["tailMAE"] > 1.5:
            item.update(quality="低", signal="暂停", reason="实测尾盘平均误差超过 1.5 个百分点")
        result.append(item)
        print(code, item["signal"], item["reason"], "收盘拟合 MAE", item.get("closeMAE"), "尾盘样本", len(item["history"]))
    if session in ("盘中", "尾盘") and not any(i.get("expires") for i in result):
        print("::warning::无基金通过行情时效与完整性检查，全部暂停")
    if state:
        state.write_text(json.dumps(ledger, allow_nan=False))
    payload = dict(generated=now.isoformat(timespec="seconds"), base=report["generated"],
                   session=session, day=day, funds=result)
    report["pulse"] = payload
    (PUBLIC / "report.json").write_text(json.dumps(report, ensure_ascii=False, allow_nan=False,
                                                 separators=(",", ":")), encoding="utf8")
    print(session, "行情接口返回", len(ticks), "只 ETF，拟合完成", sum(m is not None for m in models.values()), "只基金")


if __name__ == "__main__":
    publish()
