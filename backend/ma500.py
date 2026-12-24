"""Reference only. Use date-aligned closing prices, never the next trade's NAV."""
from statistics import fmean, correlation, StatisticsError
from xalpha.cons import opendate

DUAL = {"sz399006": "创业板指", "sh000905": "中证500"}
INDEXES = {**DUAL, "sh000688": "科创50", "sh000685": "科创芯片", "csi931160": "通信设备"}
TRACKED = {"020900": "csi931160", "017470": "sh000685"}


def multiplier(gap):
    if gap > 20:
        return 0.5
    if gap > 10:
        return 0.7
    if gap >= -10:
        return 1.0
    if gap >= -20:
        return 1.2
    return 1.5 if gap >= -30 else 2.0


def reference(day, indexes, navs, *, dual=False):
    if day not in opendate:
        return None
    end = opendate.index(day) + 1
    days = opendate[max(0, end - 500):end]
    if len(days) != 500:
        return None

    def moves(prices, size):
        return [prices[b] / prices[a] - 1 for a, b in zip(days[-size-1:-1], days[-size:])]

    universe = DUAL if dual else INDEXES
    levels, returns = {}, {}
    for symbol, name in universe.items():
        prices = indexes.get(symbol, {})
        if any(d not in prices for d in days):
            continue
        ma = fmean(prices[d] for d in days)
        gap = (prices[day] / ma - 1) * 100
        levels[symbol] = dict(name=name, close=prices[day], ma=round(ma, 2),
                              gap=round(gap, 2), multiple=multiplier(gap))
        returns[symbol] = moves(prices, 240)
    if not levels:
        return None
    missing = [name for symbol, name in universe.items() if symbol not in levels]
    matches = {}
    for code, nav in navs.items():
        tracked = None if dual else TRACKED.get(code)
        # A missing benchmark must never silently change the comparison universe.
        if (not tracked and missing) or (tracked and tracked not in levels):
            continue
        windows = [120] if dual else [60, 120]
        if not dual and all(d in nav for d in days[-241:]):
            windows.append(240)
        size = windows[-1]
        if any(d not in nav for d in days[-size-1:]):
            continue
        changes = moves(nav, size)
        try:
            scores = {s: {n: correlation(changes[-n:], returns[s][-n:]) for n in windows}
                      for s in ([tracked] if tracked else universe)}
        except StatisticsError:
            continue
        best = max(scores, key=lambda s: fmean(scores[s].values()))
        matches[code] = dict(symbol=best, tracked=bool(tracked),
                             correlations={n: round(v, 4) for n, v in scores[best].items()},
                             correlation=round(fmean(scores[best].values()), 4),
                             multiple=levels[best]["multiple"])
    return dict(day=day, levels=levels, matches=matches, missing=missing)
