"""Local and scheduled research. Fetch public history once, then reuse the same snapshot for all variants."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
from datetime import date, datetime
import json
import math
from pathlib import Path
import subprocess
import sys

from ma500 import INDEXES, reference
from factors import build_causal_sentiment_panel
from source_health import update, market_observations
from intraday import FEED_DATES, benchmark_history, BASKET, fetch_top10_quarters, history
from report import TZ, FUNDS, FIRST, ROOT, PublicFund, opendate, download, compute_volatility, compute_episode_state
from risk import risk_layers


def collect():
    with ThreadPoolExecutor(max_workers=4) as pool:
        nav = dict(zip(FUNDS, pool.map(download, FUNDS)))
        quarters = dict(zip(FUNDS, pool.map(lambda c: fetch_top10_quarters(c, depth=10), FUNDS)))
        symbols = sorted(set(BASKET).union(
            sym for qs in quarters.values() for q in qs for sym, _ in q["holdings"]))
        volumes = {}
        prices = dict(zip(symbols, pool.map(lambda s: history(s, limit=600, volumes=volumes), symbols)))
    print("Quotes", sum(bool(p) for p in prices.values()), "/", len(symbols),
          "quarters", {c: len(qs) for c, qs in quarters.items()}, file=sys.stderr, flush=True)
    return dict(nav=nav, quarters=quarters, prices=prices, volumes=volumes)


def anniversary(end, years):
    day = date.fromisoformat(end)
    try:
        return day.replace(year=day.year - years).isoformat()
    except ValueError:  # Feb 29
        return day.replace(year=day.year - years, day=28).isoformat()


def long_history(nav, end):
    """NAV-only replay. Use fixed dates after the initial gaps, independent of future performance."""
    start = "2023-07-03"
    days = [day for day in opendate if start <= day <= end]
    paths = {}
    for code, (_, full) in nav.items():
        # Earliest continuous trading NAVs after formation. Never interpolate the launch gaps.
        lower = {"024481": "2025-11-06", "020900": "2024-04-17"}.get(code, "2023-01-20")
        calendar = [day for day in opendate if lower <= day <= end]
        prices = {row[0]: row for row in full}
        if any(d not in prices or not math.isfinite(prices[d][2]) or prices[d][2] <= 0 for d in calendar):
            raise ValueError(f"{code} 扩展样本出现交易日净值缺口")
        rows = [prices[d] for d in calendar]
        eligible = max(start, FIRST if code == "024481" else calendar[79])
        series, history, vols = [], [], []
        for j, row in enumerate(rows):
            if j < 59:
                continue
            series.append([row[0], row[2], *[round(math.fsum(r[2] for r in rows[j+1-n:j+1]) / n, 6)
                                              for n in (20, 60)]])
            history.append(dict(episodeId=compute_episode_state(series)[0],
                                volatility=compute_volatility(rows[:j+1], vols)))
        paths[code] = dict(series=series, history=history, eligible=eligible,
                           prior=[[row[0], row[2]] for row in rows[39:59]])
    return dict(paths=paths, dates=days)


def replay_input(nav, quarters, prices, volumes, indexes, external_sentiment=None):
    if set(nav) != set(FUNDS):
        raise ValueError("回测仅允许原五只基金")
    ends = {full[-1][0] for _, full in nav.values()}
    if len(ends) != 1:
        raise ValueError("五只基金净值未同步")
    end = ends.pop()
    start = anniversary(end, 2)
    calendar = [d for d in opendate if start <= d <= end]
    # Use prior observations only for indicators. Preserve the original prospective anchor.
    earliest = min(calendar[0], "2026-12-23")
    warmup = 120
    window = opendate[opendate.index(earliest) - warmup:opendate.index(end) + 1]
    trading = set(opendate)
    paths = {}
    for code, (rows, full) in nav.items():
        # 024481 has a formation NAV followed by a gap. Only use its continuous daily history.
        lower = max(window[0], rows[0][0]) if code == "024481" else window[0]
        # Weekend accounting NAVs do not represent extra trading sessions.
        full = [r for r in full if r[0] in trading]
        sample = [r for r in full if r[0] >= lower]
        if ([r[0] for r in sample] != [d for d in window if d >= lower]
                or any(not math.isfinite(v) or v <= 0 for r in sample for v in r[1:3])):
            raise ValueError(f"{code} 两年净值或预热数据不完整")
        fund = PublicFund(code, sample)
        series = [[str(x.date.date()), round(x.netvalue, 6), round(x.MA20, 6),
                   round(x.MA60, 6) if i >= 59 else None]
                  for i, x in enumerate(fund.price.itertuples()) if i >= 19]
        history_rows, past_vols = [], []
        # First 40 rows only serve as return history for risk and volatility.
        for i in range(40, len(series)):
            prefix = series[:i+1]
            risk = risk_layers(code, prefix, quarters, prices, volumes)
            vol = compute_volatility(full[:len(full)-len(series)+i+1], past_vols)
            sector = risk["sector"] or {}
            history_rows.append(dict(episodeId=compute_episode_state(prefix)[0], volatility=vol,
                                     flags=risk["flags"], block=risk["block"],
                                     broad=[b["below"] if b else None for b in risk["broad"]],
                                     hot=(sector.get("crowding") or {}).get("hot")))
        paths[code] = dict(series=series[40:], history=history_rows, prior=series[:40],
                           eligible=max(earliest, FIRST) if code == "024481" else earliest)
    navs = {code: {row[0]: row[2] for row in full} for code, (_, full) in nav.items()}
    multipliers, multi, groups = {}, {}, {}
    for day in window[warmup:]:
        if day < paths["024481"]["eligible"]:
            continue
        snapshot = reference(day, indexes, navs, dual=True)
        expanded = reference(day, indexes, navs)
        if expanded and len(expanded["matches"]) == len(FUNDS):
            groups[day] = {code: x["symbol"] for code, x in expanded["matches"].items()}
            multi[day] = {code: x["multiple"] for code, x in expanded["matches"].items()}
        if snapshot and len(snapshot["matches"]) == len(FUNDS):
            multipliers[day] = {code: x["multiple"] for code, x in snapshot["matches"].items()}
    sentiment = build_causal_sentiment_panel(
        window[warmup:],
        dict(prices=prices, volumes=volumes, quarters=quarters),
        external_sentiment,
    )
    return dict(paths=paths, dates=window[warmup:], start=calendar[0],
                middle=anniversary(end, 1), multipliers=multipliers, multi=multi, groups=groups,
                extendedNav=long_history(nav, end), sentiment=sentiment)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("snapshot", type=Path, help="Local cache path outside the repository")
    parser.add_argument("--indexes", type=Path, help="Optional offline five-index daily histories")
    parser.add_argument("--fetch-only", action="store_true")
    parser.add_argument("--summary", action="store_true", help="Also refresh the dated UI comparison")
    args = parser.parse_args()

    def record_history():
        expected = min(rows[-1][0] for _, rows in data['nav'].values())
        observed = market_observations(FEED_DATES, expected)
        update(args.snapshot.parent/'fund-quant-health.json',
               {'研究 '+k: v for k,v in observed.items()}, datetime.now(TZ).date().isoformat())
        FEED_DATES.clear()

    if not args.snapshot.exists():
        with redirect_stdout(sys.stderr):
            data = collect()
            record_history()
        with args.snapshot.open("x", encoding="utf8") as dest:
            json.dump(data, dest, ensure_ascii=False, allow_nan=False)
    else:
        data = json.loads(args.snapshot.read_text(encoding="utf8"))
    if not args.fetch_only:
        with redirect_stdout(sys.stderr):
            if args.indexes:
                indexes = json.loads(args.indexes.read_text(encoding="utf8"))
            else:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    indexes = dict(zip(INDEXES, pool.map(lambda s: benchmark_history(s, True), INDEXES)))
                record_history()
            ext_sent_path = args.snapshot.parent / "sentiment-1225.json"
            ext_sent = json.loads(ext_sent_path.read_text(encoding="utf8")) if ext_sent_path.exists() else None
            paths = replay_input(**data, indexes=indexes, external_sentiment=ext_sent)
        run = subprocess.run(["node", "backend/replay.mjs"], cwd=ROOT, check=True, text=True,
                             input=json.dumps(paths, allow_nan=False), stdout=subprocess.PIPE)
        if args.summary:
            result = json.loads(run.stdout)
            if min(result["coverage"].values()) < 0.8 * result["observations"]:
                raise ValueError("三层信号覆盖不足 80%，保留上期结果")
            comparison = result["comparison"]
            coverage = comparison["twoYears"]["coverage"]
            if sum(r["complete"] for r in coverage) < 0.8 * sum(r["observations"] for r in coverage):
                raise ValueError("两年有效指标整体覆盖不足 80%，保留上期结果")
            previous = json.loads((ROOT / "frontend/src/research.json").read_text(encoding="utf8"))
            if comparison["full"]["end"] < previous["full"]["end"]:
                raise ValueError("样本落后于已发布版本，保留原回测")
            (ROOT / "frontend/src/research.json").write_text(
                json.dumps(comparison, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf8")
        sys.stdout.write(run.stdout)
