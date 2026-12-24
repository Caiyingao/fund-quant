"""Reference only. Use date-aligned closing prices, never the next trade's NAV."""
from statistics import fmean, correlation, StatisticsError
from xalpha.cons import opendate

INDEXES = {"sz399006": "创业板指", "sh000905": "中证500"}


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


def reference(day, indexes, navs):
    if day not in opendate:
        return None
    end = opendate.index(day) + 1
    days = opendate[max(0, end - 500):end]
    if len(days) != 500:
        return None

    def moves(prices):
        return [prices[b] / prices[a] - 1 for a, b in zip(days[-121:-1], days[-120:])]

    levels, returns = {}, {}
    for symbol, name in INDEXES.items():
        prices = indexes.get(symbol, {})
        if any(d not in prices for d in days):
            return None
        ma = fmean(prices[d] for d in days)
        gap = (prices[day] / ma - 1) * 100
        levels[symbol] = dict(name=name, close=prices[day], ma=round(ma, 2),
                              gap=round(gap, 2), multiple=multiplier(gap))
        returns[symbol] = moves(prices)
    matches = {}
    for code, nav in navs.items():
        if any(d not in nav for d in days[-121:]):
            continue
        changes = moves(nav)
        try:
            scores = {s: correlation(changes, x) for s, x in returns.items()}
        except StatisticsError:
            continue
        best = max(scores, key=scores.get)
        matches[code] = dict(symbol=best, correlation=round(scores[best], 4),
                             multiple=levels[best]["multiple"])
    return dict(day=day, levels=levels, matches=matches)
