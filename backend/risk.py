"""Experimental close-to-close diagnostics. No intraday candles or future quarters."""
from datetime import date
from statistics import correlation, fmean

PROXIES = {"020900": "515880", "017470": "588200"}
SECTORS = ("sh515880", "sh588200", "sz159995", "sh515260")
MARKET = ("sh510300", "sh512100")


def available(quarters, day):
    # Use the first day of the second month following quarter-end, never the period-end.
    for q in quarters:
        end = date.fromisoformat(q["periodEnd"])
        start = date(end.year + (end.month == 12), end.month % 12 + 2, 1)
        age = (date.fromisoformat(day) - end).days
        if start.isoformat() <= day and age <= 140:
            return q
    return None


def sector_proxy(code, series, prices):
    if code in PROXIES:
        return "sh" + PROXIES[code], None
    rows = series[-61:]
    if len(rows) < 21:
        return None, None
    def returns(vals):
        return [y / x - 1 for x, y in zip(vals, vals[1:])]
    nav = returns([r[1] for r in rows])
    best, best_corr = None, 0.35
    for symbol in SECTORS:
        bars = prices.get(symbol, {})
        if not all(r[0] in bars for r in rows):
            continue
        moves = returns([bars[r[0]] for r in rows])
        if max(moves) == min(moves) or max(nav) == min(nav):
            continue
        corr = correlation(nav, moves)
        if corr > best_corr:
            best, best_corr = symbol, corr
    return best, round(best_corr, 2) if best else None


def crowding(symbol, day, prices, volumes):
    """Five-day ETF volume percentile vs. 60 preceding windows, dated at close."""
    bars, vol = prices.get(symbol, {}), volumes.get(symbol, {})
    days = sorted(d for d in bars if d <= day)[-65:]
    if len(days) != 65 or days[-1] != day or not all(vol.get(d, 0) > 0 for d in days):
        return None
    daily = [vol[d] for d in days]
    rolling = [sum(daily[i:i + 5]) for i in range(61)]
    rank = sum(x < rolling[-1] for x in rolling[:-1]) / 60
    hot = rank >= 0.90 and bars[day] / bars[days[-21]] >= 1.1
    # Volume on down days is an observable pressure proxy, not actual capital outflow.
    down = sum(vol[days[i]] for i in range(-5, 0) if bars[days[i]] < bars[days[i - 1]])
    down_share = round(100 * down / rolling[-1], 1) if rolling[-1] else None
    return dict(volumeRank=round(100 * rank, 1), hot=hot, downVolume=down_share)


def risk_layers(code, series, quarters, prices, volumes):
    day = series[-1][0]
    dates = [r[0] for r in series[-21:]]

    def trend(symbol):
        bars = prices.get(symbol, {})
        if len(dates) < 21 or not all(d in bars for d in dates):
            return None
        nav = bars[day]
        return dict(symbol=symbol, below=nav < fmean(bars[d] for d in dates[-20:]),
                    move20=round((nav / bars[dates[0]] - 1) * 100, 2))

    broad = [trend(s) for s in MARKET]
    market = all(b["below"] for b in broad) if all(broad) else None
    proxy, corr = sector_proxy(code, series, prices)
    sector = trend(proxy) if proxy else None
    if sector:
        sector["crowding"] = crowding(proxy, day, prices, volumes)
    known = {k: available(v, day) for k, v in quarters.items()}
    q = known.get(code)
    stocks = []
    weights = dict(q["holdings"]) if q else {}
    for sym, w in weights.items():
        info = trend(sym)
        if not info:
            continue
        bars = prices[sym]
        vol = volumes.get(sym, {})
        v20 = fmean(vol[d] for d in dates[:-1]) if all(d in vol for d in dates) else 0
        delta = bars[day] / bars[dates[-2]] - 1
        stocks.append(dict(**info, name=q["names"].get(sym) or sym, weight=w,
                           change=round(delta * 100, 2), contribution=round(delta * w, 3),
                           volumeRatio=round(vol[day] / v20, 2) if v20 > 0 else None))
    total = sum(weights.values())
    valid = sum(s["weight"] for s in stocks)
    enough = total >= 25 and valid >= 0.8 * total
    breadth = sum(s["weight"] for s in stocks if not s["below"]) / valid if enough else None
    overlap = []
    for other, saved in known.items():
        if other != code and saved and q:
            common = sum(min(weights.get(s, 0), w) for s, w in saved["holdings"])
            overlap.append(dict(code=other, weight=round(common, 2)))
    flags = [market, sector["below"] if sector else None, breadth < 0.5 if enough else None]
    weak = flags.count(True)
    return dict(day=day, market=market, broad=broad, sector=sector, correlation=corr,
                proxy=PROXIES.get(code), quarter=q["periodEnd"] if q else None,
                coverage=round(valid, 2), total=round(total, 2), stocks=stocks,
                breadth=round(breadth * 100, 1) if enough else None,
                overlap=sorted(overlap, key=lambda item: -item["weight"]),
                weak=weak, flags=flags, block=weak >= 2 if None not in flags else None)
