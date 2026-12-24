"""Local and scheduled research. Fetch public history once, then reuse the same snapshot for all variants."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
import json
from pathlib import Path
import subprocess
import sys

from intraday import BASKET, fetch_top10_quarters, history
from report import FUNDS, ROOT, analyze, download, compute_volatility, compute_episode_state
from risk import risk_layers


def collect():
    with ThreadPoolExecutor(max_workers=4) as pool:
        nav = dict(zip(FUNDS, pool.map(download, FUNDS)))
        quarters = dict(zip(FUNDS, pool.map(lambda c: fetch_top10_quarters(c, depth=6), FUNDS)))
        symbols = sorted(set(BASKET).union(
            sym for qs in quarters.values() for q in qs for sym, _ in q["holdings"]))
        volumes = {}
        prices = dict(zip(symbols, pool.map(lambda s: history(s, limit=420, volumes=volumes), symbols)))
    print("Quotes", sum(bool(p) for p in prices.values()), "/", len(symbols),
          "quarters", {c: len(qs) for c, qs in quarters.items()}, file=sys.stderr, flush=True)
    return dict(nav=nav, quarters=quarters, prices=prices, volumes=volumes)


def replay_input(nav, quarters, prices, volumes):
    if set(nav) != set(FUNDS):
        raise ValueError("回测仅允许原五只基金")
    paths = {}
    days = None
    for code, (rows, full) in nav.items():
        f = analyze(code, rows, full)
        dates = [r[0] for r in f["series"]]
        if days is not None and days != dates:
            raise ValueError("基金交易日不一致")
        days = dates
        by_day = {r[0]: j for j, r in enumerate(full)}
        history_rows, past_vols = [], []
        for i, row in enumerate(f["series"]):
            prefix = f["series"][:i+1]
            risk = risk_layers(code, prefix, quarters, prices, volumes)
            vol = compute_volatility(full[:by_day[row[0]]+1], past_vols)
            sector = risk["sector"] or {}
            history_rows.append(dict(episodeId=compute_episode_state(prefix)[0], volatility=vol,
                                     flags=risk["flags"], block=risk["block"],
                                     broad=[b["below"] if b else None for b in risk["broad"]],
                                     hot=(sector.get("crowding") or {}).get("hot")))
        paths[code] = dict(series=f["series"], history=history_rows)
    return paths


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("snapshot", type=Path, help="Local cache path outside the repository")
    parser.add_argument("--fetch-only", action="store_true")
    parser.add_argument("--summary", action="store_true", help="Also refresh the dated UI comparison")
    args = parser.parse_args()
    if not args.snapshot.exists():
        with redirect_stdout(sys.stderr):
            data = collect()
        with args.snapshot.open("x", encoding="utf8") as dest:
            json.dump(data, dest, ensure_ascii=False, allow_nan=False)
    else:
        data = json.loads(args.snapshot.read_text(encoding="utf8"))
    if not args.fetch_only:
        with redirect_stdout(sys.stderr):
            paths = replay_input(**data)
        run = subprocess.run(["node", "backend/replay.mjs"], cwd=ROOT, check=True, text=True,
                             input=json.dumps(paths, allow_nan=False), stdout=subprocess.PIPE)
        if args.summary:
            result = json.loads(run.stdout)
            if min(result["coverage"].values()) < 0.8 * result["observations"]:
                raise ValueError("三层信号覆盖不足 80%，保留上期结果")
            comparison = result["comparison"]
            previous = json.loads((ROOT / "frontend/src/research.json").read_text(encoding="utf8"))
            if comparison["full"]["end"] < previous["full"]["end"]:
                raise ValueError("样本落后于已发布版本，保留原回测")
            (ROOT / "frontend/src/research.json").write_text(
                json.dumps(comparison, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf8")
        sys.stdout.write(run.stdout)
