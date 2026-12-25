"""Optional offline acquisition. Keep all raw quotes outside the public repository."""
import argparse
import hashlib
from datetime import date, datetime, timedelta
import json
from pathlib import Path
import time

from backtest import anniversary
from intraday import BASKET, FACTORS
from report import opendate, ROOT, TZ
from source_health import market_observations, update

# Each CLI run counts at most once per provider and timeframe.
downloads = {}


def observe_request(name, symbol, date_seen=None):
    downloads.setdefault(name, {})[symbol] = date_seen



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


HK_STOCKS = ("hk01888", "hk06869")
TIMES = ["14:00", "14:30", "14:40", "14:45", "14:50", "14:55"]


def disclosed_hk_symbols(snapshot):
    found = {
        sym
        for qs in (snapshot or {}).get("quarters", {}).values()
        for q in qs
        for sym, _ in q.get("holdings", [])
        if sym.startswith("hk")
    }
    return tuple(sorted(found | set(HK_STOCKS)))


def references(folder):
    """ETF corporate actions plus an independent, end-labelled bar sample for timestamp checks."""
    import requests
    from pytdx.hq import TdxHq_API
    from pytdx.config.hosts import hq_hosts
    if folder.resolve().is_relative_to(ROOT):
        raise ValueError("请将原始分钟数据存放在仓库外")
    folder.mkdir(parents=True, exist_ok=True)
    observe_request('pytdx 除权', 'ETF')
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
    observe_request('pytdx 除权', 'ETF', datetime.now(TZ).date().isoformat())
    for sym in BASKET:
        observe_request('腾讯 ETF 收盘', sym)
        time.sleep(0.25)
        resp = requests.get("https://web.ifzq.gtimg.cn/appstock/app/fqkline/get",
                            params={"param": f"{sym},day,,,600,"}, timeout=12)
        resp.raise_for_status()
        closes = {row[0]: float(row[2]) for row in resp.json()["data"][sym]["day"]}
        observe_request('腾讯 ETF 收盘', sym, max(d for d,v in closes.items() if v > 0))
        observe_request('新浪 ETF 五分钟', sym)
        (folder / f"{sym}-raw.json").write_text(json.dumps(closes, allow_nan=False))
        time.sleep(0.6)
        resp = requests.get("https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData",
            params=dict(symbol=sym, scale=5, ma="no", datalen=5000), timeout=15,
            headers={"User-Agent": "Mozilla/5.0"})
        resp.raise_for_status()
        if not resp.json():
            raise ValueError(sym + " 分钟 K 线为空")
        observe_request('新浪 ETF 五分钟', sym, max(row['day'][:10] for row in resp.json() if float(row['close']) > 0))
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
            data = json.loads(dest.read_text()) if dest.exists() else None
            if data and data["start"] <= min(days) and data["end"] >= max(days):
                continue
            def download(start):
                bars = {}
                time.sleep(0.25)
                rs = bs.query_history_k_data_plus(sym[:2]+"."+sym[2:], "date,time,close,volume",
                     start_date=start, end_date=max(days), frequency="5", adjustflag="2")
                while rs.error_code == "0" and rs.next():
                    day, stamp, price, volume = rs.get_row_data()
                    at = stamp[8:10] + ":" + stamp[10:12]
                    if day in days and at in TIMES + ["15:00"] and float(price)>0 and float(volume)>0:
                        bars.setdefault(day, {})[at] = float(price)
                if rs.error_code != "0":
                    raise ConnectionError(rs.error_msg)
                return bars

            old = data['bars'] if data and data['start'] <= min(days) else {}
            overlap = max((d for d in old if d in days and '15:00' in old[d]), default=None)
            bars = download(overlap or min(days))
            if overlap:
                if bars.get(overlap, {}).get('15:00') == old[overlap]['15:00']:
                    bars = {**old, **bars}
                else:
                    bars = download(min(days))
            if not bars and old:
                raise ValueError(sym + ' 更新为空，保留原始数据')
            print(i+1, "/", len(spans), sym, len(bars), flush=True)
            tmp = dest.with_suffix('.tmp')
            tmp.write_text(json.dumps(dict(start=min(days), end=max(bars, default=min(days)), bars=bars), allow_nan=False))
            tmp.replace(dest)
    finally:
        bs.logout()


def hk_quotes(folder, sym):
    from datetime import datetime, timedelta
    from report import TZ

    def closes(minutes):
        raw = json.loads((folder / f"{sym}-yh{'' if minutes == 5 else minutes}.json").read_text())
        chart = raw["chart"]["result"][0]
        meta = chart["meta"]
        if (meta["symbol"] != f"{int(sym[2:]):04}.HK" or meta["dataGranularity"] != f"{minutes}m"
                or meta["exchangeTimezoneName"] != "Asia/Hong_Kong" or meta["currency"] != "HKD"):
            raise ValueError(f"{sym} 港股分钟元数据异常")
        quote = chart["indicators"]["quote"][0]
        result = {}
        for stamp, price, volume in zip(chart["timestamp"], quote["close"], quote["volume"], strict=True):
            # Yahoo timestamps identify the start. A 14:45-labelled bar is not yet known at 14:45.
            start = datetime.fromtimestamp(stamp, TZ)
            end = start + timedelta(minutes=minutes)
            at = end.strftime("%H:%M")
            if at in TIMES and not start.second and price and price > 0 and volume and volume > 0:
                result[(end.date().isoformat(), at)] = price
        return result

    daily = json.loads((folder / f"{sym}-qq.json").read_text())["data"][sym]["day"]
    prior = {b[0]: float(a[2]) for a, b in zip(daily, daily[1:])}
    five, fifteen = closes(5), closes(15)
    checked = [key for key in five.keys() & fifteen.keys() if key[1] == "14:45"]
    if not checked or any(abs(five[k]/fifteen[k]-1) > .001 for k in checked):
        raise ValueError(f"{sym} 14:45 五分钟与十五分钟线核对失败")
    moves = {}
    for (day, at), price in five.items():
        base = prior.get(day)
        if base and 0.7 <= price/base <= 1.3:
            moves.setdefault(day, {})[at] = (price/base - 1)*100
    return moves, len(checked)


def fetch_hk(folder, snapshot=None):
    import requests
    from datetime import datetime, timezone
    if folder.resolve().is_relative_to(ROOT):
        raise ValueError("请将原始分钟数据存放在仓库外")
    folder.mkdir(parents=True, exist_ok=True)
    symbols = disclosed_hk_symbols(snapshot)
    manifest_path = folder / "hk-manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {"symbols": {}}
    manifest["downloadedAt"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    for sym in symbols:
        # Preserve prior archive backup before merging new window
        arch_path = folder / f"{sym}-archive.json"
        if arch_path.exists():
            (folder / f"{sym}-archive.bak.json").write_text(arch_path.read_text())
        chart = f"https://query1.finance.yahoo.com/v8/finance/chart/{int(sym[2:]):04}.HK"
        for suffix, url, params in [
            ("yh", chart, dict(interval="5m", range="60d")),
            ("yh15", chart, dict(interval="15m", range="60d")),
            ("yh60", chart, dict(interval="60m", range="730d")),
            ("qq", "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get", {"param": f"{sym},day,,,640,"}),
        ]:
            label = '腾讯港股日线' if suffix == 'qq' else 'Yahoo 港股 ' + params['interval']
            observe_request(label, sym)
            response = requests.get(url, params=params, headers={"User-Agent": "Mozilla/5.0"}, timeout=15)
            response.raise_for_status()
            payload = response.json()
            if suffix == 'qq':
                latest = max(r[0] for r in payload['data'][sym]['day'] if float(r[2]) > 0)
            else:
                bars = payload['chart']['result'][0]
                if bars['meta']['dataGranularity'] != params['interval'] or bars['meta']['symbol'] != f"{int(sym[2:]):04}.HK":
                    raise ValueError(sym + ' 港股行情不匹配')
                times = zip(bars['timestamp'], bars['indicators']['quote'][0]['close'], strict=True)
                latest = datetime.fromtimestamp(max(t for t,v in times if v and v > 0), TZ).date().isoformat()
            observe_request(label, sym, latest)
            (folder / f"{sym}-{suffix}.json").write_bytes(response.content)
            time.sleep(.4)
        info = save_hk(folder, sym)
        manifest.setdefault("symbols", {})[sym] = info
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2, allow_nan=False))


def save_hk(folder, sym):
    from datetime import datetime, timedelta
    from report import TZ
    moves, checked = hk_quotes(folder, sym)
    path = folder / f"{sym}-archive.json"
    archive = json.loads(path.read_text()) if path.exists() else {}
    for day, values in moves.items():
        archive.setdefault(day, {}).update(values)
    path.write_text(json.dumps(archive, allow_nan=False))

    # Also extract 2-year 60m causal 14:30 closed bar (13:30 start + 60m = 14:30 end, never interpolated)
    days_2y = []
    max_diff_1430 = 0.0
    yh60 = folder / f"{sym}-yh60.json"
    if yh60.exists():
        raw60 = json.loads(yh60.read_text())["chart"]["result"][0]
        daily = json.loads((folder / f"{sym}-qq.json").read_text())["data"][sym]["day"]
        prior = {b[0]: float(a[2]) for a, b in zip(daily, daily[1:]) if float(a[2]) > 0}
        q60 = raw60["indicators"]["quote"][0]
        causal_1430 = {}
        for stamp, price, volume in zip(raw60.get("timestamp") or [], q60.get("close") or [], q60.get("volume") or []):
            if not price or not volume or price <= 0 or volume <= 0:
                continue
            start = datetime.fromtimestamp(stamp, TZ)
            end = start + timedelta(minutes=60)
            if not start.second and end.strftime("%H:%M") == "14:30":
                d = end.date().isoformat()
                base = prior.get(d)
                if base and 0.6 <= price / base <= 1.5:
                    causal_1430[d] = round((price / base - 1) * 100, 6)
        overlap = [d for d in causal_1430 if "14:30" in archive.get(d, {})]
        if overlap:
            max_diff_1430 = max(abs(causal_1430[d] - archive[d]["14:30"]) for d in overlap)
        (folder / f"{sym}-causal1430-2y.json").write_text(json.dumps(causal_1430, allow_nan=False))
        days_2y = sorted(causal_1430)

    exact_days = sorted(archive)
    print(sym, "14:45 核对", checked, "5m交易日", len(archive), "2y-14:30交易日", len(days_2y))
    return {
        "checked1445": checked,
        "exact5mDays": len(exact_days),
        "exact5mRange": [exact_days[0], exact_days[-1]] if exact_days else None,
        "causal1430Days2y": len(days_2y),
        "causal1430Range2y": [days_2y[0], days_2y[-1]] if days_2y else None,
        "maxOverlapDiff1430PctPt": round(max_diff_1430, 4),
    }


def fingerprint(snapshot, folder):
    files = {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
             for p in sorted(folder.glob('*.json')) if p.name != 'feed-health.json'}
    files['@daily'] = hashlib.sha256(snapshot.read_bytes()).hexdigest()
    key = hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()
    return dict(sha256=key, files=files)


def latest_observation(source, folder):
    if source == 'pytdx':
        return max((f.stem for f in folder.glob('????-??-??.json')
                    if set(BASKET) <= json.loads(f.read_text()).keys()), default=None)
    pattern = {'Yahoo':'*-archive.json', 'BaoStock':'*-stock.json', '参考收盘':'*-raw.json'}[source]
    ends = []
    for file in folder.glob(pattern):
        series = json.loads(file.read_text())
        if source == 'BaoStock':
            series = series['bars']
        if series:
            ends.append(max(series))
    return max(ends, default=None)


def acquire(args):
    if args.hong_kong:
        fetch_hk(args.folder, json.loads(args.snapshot.read_text()))
    elif args.references:
        references(args.folder)
    else:
        (fetch_stocks if args.stocks else fetch)(json.loads(args.snapshot.read_text()), args.folder)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--stocks", action="store_true")
    parser.add_argument("--references", action="store_true")
    parser.add_argument("--hong-kong", action="store_true")
    args = parser.parse_args()
    source = 'Yahoo' if args.hong_kong else '参考收盘' if args.references else 'BaoStock' if args.stocks else 'pytdx'
    args.folder.mkdir(exist_ok=True, parents=True)
    success = False
    latest = None
    try:
        acquire(args)
        latest = latest_observation(source, args.folder)
        if not latest:
            raise ValueError(source + " 没有有效日期")
        result = fingerprint(args.snapshot, args.folder)
        (args.folder / 'minute.sha256').write_text(json.dumps(result, sort_keys=True))
        success = True
    finally:
        today = datetime.now(TZ).date().isoformat()
        stale = latest and (date.fromisoformat(today) - date.fromisoformat(latest)).days > 10
        observations = market_observations(downloads, (date.fromisoformat(today)-timedelta(days=10)).isoformat())
        observations[source] = (latest, '成功' if success and not stale else '失败')
        update(args.folder / 'feed-health.json', observations, today)
