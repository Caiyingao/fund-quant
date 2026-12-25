"""Offline minute replay. Raw bars, model samples and synthetic portfolios stay local."""
import argparse
import json
from datetime import datetime
from pathlib import Path
from statistics import mean
import subprocess

import numpy as np

from intraday import BASKET, FACTORS, fit, assess, window
from minute_data import TIMES, dates_for, HK_STOCKS
from report import FUNDS, ROOT, TZ, compute_volatility, compute_episode_state, opendate

# 09:31..11:30, 13:01..15:00. 14:00 is the 180th observation, not the 181st.
OFFSETS = [179 + int(t[-2:]) for t in TIMES]


def read(path):
    return json.loads(path.read_text())


def previous(day):
    return opendate[opendate.index(day) - 1]


def adjusted_previous(close, event):
    split, cash = event
    return (close - cash) / split


def load_prices(folder, dates):
    events = read(folder / "actions.json")
    reference = {}
    five = {}
    for s in BASKET:
        reference[s] = read(folder / f"{s}-raw.json")
        five[s] = {r["day"][:16]: float(r["close"]) for r in read(folder / f"{s}-5.json")}
    stocks = {f.name.split("-")[0]: read(f)["bars"] for f in folder.glob("s*-stock.json")}
    inputs = {}
    checks = []
    close_checks = []
    event_count = 0
    for day in dates:
        prev = previous(day)
        path = folder / (day + ".json")
        bars = read(path) if path.exists() else {}
        moves = {t: {} for t in TIMES}
        for sym in BASKET:
            prices = bars.get(sym)
            if not prices or prev not in reference[sym]:
                continue
            if len(prices) != 240 or min(prices) <= 0:
                raise ValueError(f"{sym} {day} 分钟样本异常")
            event = events[sym].get(day, [1, 0])
            event_count += int(event != [1, 0])
            baseline = adjusted_previous(reference[sym][prev], event)
            for t, slot in zip(TIMES, OFFSETS):
                price = prices[slot] / 1000
                move = (price / baseline - 1) * 100
                if not -21 <= move <= 21:
                    raise ValueError(f"{sym} {day} {t} 请核对价格单位和除权")
                moves[t][sym] = move
                # Diagnostics only. Neither matching nor today's close can change a forecast.
                check = five[sym].get(f"{day} {t}")
                if check:
                    checks.append([abs(prices[slot+k]/1000/check - 1)*100 for k in (-1, 0, 1)])
            if day in reference[sym]:
                close_checks.append(abs(prices[-1]/1000/reference[sym][day] - 1)*100)
        for sym, history in stocks.items():
            base = history.get(prev, {}).get("15:00")
            if not base:
                continue
            for t, p in history.get(day, {}).items():
                if t in moves and 0.79 <= p/base <= 1.21:
                    moves[t][sym] = (p/base - 1)*100
        inputs[day] = moves
    offsets = [round(mean(v), 5) for v in zip(*checks)]
    if len(checks) < 500 or offsets[1] >= min(offsets[0], offsets[2]) or max(close_checks) > 0.5:
        raise ValueError("分钟时间戳或收盘价交叉核对未通过")
    return inputs, dict(stocks=len(stocks), events=event_count, checked=len(checks), offsetErrors=offsets,
                        closes=len(close_checks), maxCloseError=round(max(close_checks), 5),
                        etfDays=sum(all(set(BASKET) <= set(row) for row in m.values()) for m in inputs.values()))


def make_path(code, data, dates, inputs, *, adaptive=True):
    rows = {d: (unit, adj) for d, unit, adj in data["nav"][code][1]}
    lower = max("2025-11-06" if code == "024481" else "1900-01-01",
                opendate[opendate.index(dates[0])-125])
    daily = [[d, *rows[d]] for d in opendate if lower <= d <= dates[-1]]
    if any(abs(unit-adj) > 1e-6 for _, unit, adj in daily):
        raise ValueError("出现分红或折算，请先分离复权信号和份额结算")
    series, history, vols = [], {}, []
    errors = {t: [] for t in TIMES}
    quarters = [] if code in FACTORS else data["quarters"][code]
    symbols = set(BASKET) | {s for q in quarters for s, _ in q["holdings"]}
    past = {s: {} for s in symbols}
    for i, (day, price, _) in enumerate(daily):
        # At this point the last available row and daily factor prices end at T-1.
        if i >= 101 and day in inputs:
            yesterday = series[-1][0]
            fund = dict(code=code, latest=yesterday, forDay=day, stage=0, series=series)
            known = [q for q in quarters if q["disclosedAfter"] <= yesterday]
            model = fit(fund, past, known, [], adaptive=adaptive)
            samples = {}
            if model:
                for t in TIMES:
                    now = datetime.fromisoformat(day+"T"+t).replace(tzinfo=TZ)
                    ticks = {s: (now, v, past[s].get(yesterday)) for s, v in inputs[day][t].items()
                             if s in past and (s in HK_STOCKS or yesterday in past[s])}
                    log = errors[t][-20:]
                    diagnostics = model["diagnostics"].copy()
                    if len(log) >= 10:
                        diagnostics["band"] = max(diagnostics["band"],
                            round(float(np.quantile(log, 0.9))*diagnostics["bandMultiplier"], 3))
                    if len(log) >= 5 and mean(log) > 1.5:
                        diagnostics["quality"] = "低"
                    row, move = assess(fund, {**model, "diagnostics": diagnostics}, past, ticks, now, window(now))
                    if move is not None:
                        samples[t] = [row["estMove"], row["band"], row["quality"]]
            # Score only after all six snapshots. Never feed same-day errors back into the band.
            actual = (price / series[-1][1] - 1) * 100
            for t, sample in samples.items():
                errors[t].append(round(abs(sample[0] - actual), 3))
            hk_used = bool(model and any(s in HK_STOCKS and s in inputs[day]["14:45"]
                                         for s, _ in model["top10"]))
            history[day] = dict(hkUsed=hk_used, prev=yesterday, samples=samples, actual=round(actual, 6),
                                hybrid=bool(model and model["useHybrid"]),
                                episodeId=compute_episode_state(series[19:])[0],
                                volatility=compute_volatility(daily[:i], vols))
        for s in symbols:
            if day in data["prices"].get(s, {}):
                past[s][day] = data["prices"][s][day]
        mas = [round(mean(r[1] for r in daily[i-n+1:i+1]), 6) if i >= n-1 else None for n in (20, 60)]
        series.append([day, price, *mas])
    return dict(series=series[19:], history=history)


def include_hk(folder, inputs):
    merged = {day: {t: dict(row) for t, row in frames.items()} for day, frames in inputs.items()}
    for sym in HK_STOCKS:
        path = folder / f"{sym}-archive.json"
        if not path.exists():
            continue
        for day, frames in read(path).items():
            if day in merged:
                for t, move in frames.items():
                    if t in TIMES and -30 <= move <= 30:
                        merged[day][t][sym] = move
    return merged


def compare(code, old, mainland, current):
    histories = [p["history"] for p in (old, mainland, current)]
    days = [d for d in histories[0] if all(len(h[d]["samples"]) == len(TIMES) for h in histories)]
    def scores(span):
        if not span:
            return None
        errors = [[abs(h[d]["actual"] - h[d]["samples"]["14:45"][0]) for d in span] for h in histories]
        return dict(start=span[0], end=span[-1], count=len(span),
                    **{key: dict(mae=round(mean(e), 4), p90=round(float(sorted(e)[int(np.ceil(.9 * len(e))) - 1]), 4))
                       for key, e in zip(("old", "mainland", "current"), errors)})
    hk_days = [d for d in days if histories[2][d]["hkUsed"]]
    return dict(code=code, full=scores(days), late=scores(days[int(len(days)*.7):]),
                recent=scores(days[-20:]), hk=scores(hk_days))


def prepare(data, folder):
    dates = dates_for(data)
    inputs, diagnostics = load_prices(folder, dates)
    # Chain daily ETF returns forward to avoid any later adjustment/rounding changing earlier fits.
    events = read(folder / "actions.json")
    etfs = {}
    for sym in BASKET:
        closes = read(folder / f"{sym}-raw.json")
        daily = sorted(d for d in closes if d <= dates[-1])
        levels = {daily[0]: 1.0}
        for prev, day in zip(daily, daily[1:]):
            base = adjusted_previous(closes[prev], events[sym].get(day, [1, 0]))
            levels[day] = levels[prev] * closes[day] / base
        etfs[sym] = levels
    data = {**data, "prices": {**data["prices"], **etfs}}
    extended = include_hk(folder, inputs)
    paths = {code: make_path(code, data, dates, extended if code == "016874" else inputs) for code in FUNDS}
    baseline = paths.copy()
    diagnostics["comparison"] = []
    for code in ("024481", "016874"):
        old = make_path(code, data, dates, inputs, adaptive=False)
        baseline[code] = old
        mainland = paths[code] if code == "024481" else make_path(code, data, dates, inputs)
        diagnostics["comparison"].append(compare(code, old, mainland, paths[code]))
    packet = dict(dates=dates, paths=paths, times=TIMES, diagnostics=diagnostics)
    original = json.loads(replay({**packet, "paths": baseline}))
    diagnostics["original"] = next(row for row in original["full"]["results"] if row["time"] == "14:45")
    return packet


def replay(packet):
    return subprocess.run(["node", "backend/minute_replay.mjs"], input=json.dumps(packet, allow_nan=False),
                          text=True, stdout=subprocess.PIPE, cwd=ROOT, check=True).stdout


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--summary", action="store_true")
    args = parser.parse_args()
    packet = prepare(read(args.snapshot), args.folder)
    result = replay(packet)
    if args.summary:
        if packet["diagnostics"]["etfDays"] < len(packet["dates"])*0.95:
            raise ValueError("两年分钟覆盖低于 95%，不替换已发布实验")
        if not packet["diagnostics"]["comparison"][1]["hk"]:
            raise ValueError("缺少广发港股对照，先执行 --hong-kong")
        (ROOT / "frontend/src/minute-study.json").write_text(result)
    print(result, end="")
