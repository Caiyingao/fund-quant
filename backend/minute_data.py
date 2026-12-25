"""Optional offline acquisition. Keep all raw quotes outside the public repository."""
import argparse
import json
from pathlib import Path
import time

from backtest import anniversary
from intraday import BASKET, FACTORS
from report import opendate, ROOT


def dates_for(snapshot):
    end = min(rows[-1][0] for _, rows in snapshot["nav"].values())
    start = anniversary(end, 2)
    return [day for day in opendate if start <= day <= end]


def fetch(snapshot, folder):
    from pytdx.hq import TdxHq_API
    from pytdx.config.hosts import hq_hosts
    if folder.resolve().is_relative_to(ROOT):
        raise ValueError("请将原始分钟数据存放在仓库外")
    folder.mkdir(parents=True, exist_ok=True)
    dates = dates_for(snapshot)
    api = TdxHq_API()
    if not api.connect(*hq_hosts[5][1:], time_out=8):
        raise ConnectionError("历史分时行情连接失败")
    try:
        misses = 0
        for i, day in enumerate(reversed(dates)):
            dest = folder / (day + ".json")
            found = json.loads(dest.read_text()) if dest.exists() else {}
            for symbol in BASKET:
                if symbol in found:
                    continue
                time.sleep(0.1)
                rows = api.get_history_minute_time_data(int(symbol.startswith("sh")), symbol[2:],
                                                        int(day.replace("-", "")))
                if not rows or len(rows) != 240:
                    print("missing", symbol, day, len(rows or []))
                    misses += 1
                    if misses >= 5:
                        raise RuntimeError("连续多次缺失，停止采集，保留已有进度")
                    continue
                misses = 0
                # pytdx decodes prices with two decimal places. Mainland ETFs use three.
                values = [round(r["price"] * 100) for r in rows]
                if min(values) <= 0:
                    continue
                found[symbol] = values
                tmp = dest.with_suffix(".tmp")
                tmp.write_text(json.dumps(found, separators=(",", ":")))
                tmp.replace(dest)
            if i % 10 == 0 or i == len(dates)-1:
                print(day, i+1, "/", len(dates), len(found))
    finally:
        api.disconnect()


TIMES = ["14:00", "14:30", "14:40", "14:45", "14:50", "14:55"]


def references(folder):
    """ETF corporate actions plus an independent, end-labelled bar sample for timestamp checks."""
    import requests
    from pytdx.hq import TdxHq_API
    from pytdx.config.hosts import hq_hosts
    if folder.resolve().is_relative_to(ROOT):
        raise ValueError("请将原始分钟数据存放在仓库外")
    folder.mkdir(parents=True, exist_ok=True)
    api = TdxHq_API()
    if not api.connect(*hq_hosts[5][1:], time_out=8):
        raise ConnectionError("无法核对 ETF 除权信息")
    try:
        adjustments = {}
        for symbol in BASKET:
            time.sleep(0.3)
            data = api.get_xdxr_info(int(symbol.startswith("sh")), symbol[2:])
            if data is None:
                raise ValueError(symbol + " 除权信息缺失")
            adjustments[symbol] = {f"{r['year']:04d}-{r['month']:02d}-{r['day']:02d}":
                [r["suogu"] or 1, round((r["fenhong"] or 0)/10, 6)] for r in data if r["category"] in (1, 11)}
        (folder / "actions.json").write_text(json.dumps(adjustments, allow_nan=False))
    finally:
        api.disconnect()
    for sym in BASKET:
        time.sleep(0.25)
        resp = requests.get("https://web.ifzq.gtimg.cn/appstock/app/fqkline/get",
                            params={"param": f"{sym},day,,,600,"}, timeout=12)
        resp.raise_for_status()
        closes = {row[0]: float(row[2]) for row in resp.json()["data"][sym]["day"]}
        (folder / f"{sym}-raw.json").write_text(json.dumps(closes, allow_nan=False))
        time.sleep(0.6)
        resp = requests.get("https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData",
            params=dict(symbol=sym, scale=5, ma="no", datalen=5000), timeout=15,
            headers={"User-Agent": "Mozilla/5.0"})
        resp.raise_for_status()
        if not resp.json():
            raise ValueError(sym + " 分钟 K 线为空")
        (folder / f"{sym}-5.json").write_bytes(resp.content)


def fetch_stocks(snapshot, folder):
    import baostock as bs
    if folder.resolve().is_relative_to(ROOT):
        raise ValueError("请将原始分钟数据存放在仓库外")
    folder.mkdir(parents=True, exist_ok=True)
    spans = {}
    dates = dates_for(snapshot)
    for code, quarters in snapshot["quarters"].items():
        if code in FACTORS:
            continue
        for day in dates:
            prev = opendate[opendate.index(day)-1]
            q = next((q for q in quarters if q["disclosedAfter"] <= prev), None)
            for sym, _ in q["holdings"] if q else []:
                if sym[:2] in ("sh", "sz"):
                    spans.setdefault(sym, set()).update([prev, day])
    if bs.login().error_code != "0":
        raise ConnectionError("BaoStock 无法登录")
    try:
        for i, (sym, days) in enumerate(sorted(spans.items())):
            dest = folder / (sym + "-stock.json")
            if dest.exists():
                data = json.loads(dest.read_text())
                if data["start"] <= min(days) and data["end"] >= max(days):
                    continue
            bars = {}
            time.sleep(0.25)
            rs = bs.query_history_k_data_plus(sym[:2]+"."+sym[2:], "date,time,close,volume",
                 start_date=min(days), end_date=max(days), frequency="5", adjustflag="2")
            while rs.error_code == "0" and rs.next():
                day, stamp, price, volume = rs.get_row_data()
                at = stamp[8:10] + ":" + stamp[10:12]
                if day in days and at in TIMES + ["15:00"] and float(price)>0 and float(volume)>0:
                    bars.setdefault(day, {})[at] = float(price)
            print(i+1, "/", len(spans), sym, len(bars), rs.error_code)
            if rs.error_code != "0":
                raise ConnectionError(rs.error_msg)
            dest.write_text(json.dumps(dict(start=min(days), end=max(days), bars=bars), allow_nan=False))
    finally:
        bs.logout()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--stocks", action="store_true")
    parser.add_argument("--references", action="store_true")
    args = parser.parse_args()
    if args.references:
        references(args.folder)
        raise SystemExit(0)
    (fetch_stocks if args.stocks else fetch)(json.loads(args.snapshot.read_text()), args.folder)
