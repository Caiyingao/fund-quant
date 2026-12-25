"""Publish NAVs, current portfolio values and benchmark simulations."""
import json
import math
import os
import time
import re
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import requests
import xalpha as xa
from xalpha.backtest import BTE
from xalpha.cons import opendate

ROOT = Path(__file__).resolve().parents[1]
TZ = ZoneInfo("Asia/Shanghai")
NOW = datetime.now(TZ)
FIRST = "2026-02-02"
FEE30_CODES = {"024481", "007491", "016874"}
FUNDS = {
    "024481": "财通品质甄选混合C",
    "020900": "天弘中证全指通信设备指数发起C",
    "017470": "嘉实上证科创板芯片ETF联接C",
    "007491": "南方信息创新混合C",
    "016874": "广发远见智选混合C",
}

def parse_iso_date(s):
    return datetime.strptime(s[:10], "%Y-%m-%d").date()


def download(code):
    for attempt in range(2):
        try:
            return fetch_nav(code)
        except requests.RequestException as exc:
            if attempt or (exc.response is not None and exc.response.status_code in (403, 429)):
                raise
            time.sleep(1)


def fetch_nav(code):
    url = f"https://fund.eastmoney.com/pingzhongdata/{code}.js"
    response = requests.get(url, timeout=18, headers={"User-Agent": "Mozilla/5.0"})
    response.raise_for_status()
    match = re.search(rb"Data_netWorthTrend\s*=\s*(\[.*?\]);", response.content, re.S)
    if not match or not re.search(rb'fS_code\s*=\s*"' + code.encode() + rb'"', response.content):
        raise ValueError(f"{code} 数据格式或代码不匹配")
    warmup = "2025-11-06" if code == "024481" else "2025-10-31"
    full_rows = []
    rows = []
    adj_factor = 1.0
    dividend_days = []
    for point in json.loads(match[1]):
        day = datetime.fromtimestamp(point["x"] / 1000, TZ).date().isoformat()
        nav = float(point["y"])
        if not math.isfinite(nav) or nav <= 0 or day > NOW.date().isoformat():
            if day >= warmup:
                raise ValueError(f"{code} {day} 净值异常")
            continue
        unit_money = point.get("unitMoney")
        if unit_money:
            m_div = re.search(r"(\d+(?:\.\d+)?)", str(unit_money))
            if m_div:
                div = float(m_div.group(1))
                if div > 0:
                    adj_factor *= (nav + div) / nav
                    if day >= warmup:
                        dividend_days.append(f"{day}({unit_money})")
        adj_nav = round(nav * adj_factor, 6)
        full_rows.append([day, nav, adj_nav])
        if day < warmup:
            continue
        rows.append([day, nav, adj_nav])
    if dividend_days:
        print(f"::warning::{code} 检测到分红/折算 {','.join(dividend_days)}，所有均线均已按复权净值计算")
    if len(rows) < 61 or rows[-1][0] < FIRST:
        raise ValueError(f"{code} 数据不足")
    expected = [d for d in opendate if rows[0][0] <= d <= rows[-1][0]]
    if [r[0] for r in rows] != expected:
        raise ValueError(f"{code} 与交易日历不符，请核对暂停申赎和数据缺失")
    return rows, full_rows


def rolling_adj_ma_map(full_rows, window):
    """Compute rolling simple moving average on dividend-adjusted NAV (row[2]), scaled to latest unit NAV."""
    if not full_rows:
        return {}
    latest_scale = full_rows[-1][1] / full_rows[-1][2]
    result = {}
    running = 0.0
    for idx, row in enumerate(full_rows):
        v = row[2]
        running += v
        if idx >= window:
            running -= full_rows[idx - window][2]
        if idx >= window - 1:
            result[row[0]] = round((running / window) * latest_scale, 6)
    return result


def compute_volatility(full_rows, past_vols=None):
    """Rolling 60d annualized volatility, 20d daily sigma, and regime label."""
    navs = np.array([r[2] for r in full_rows], dtype=float)
    if len(navs) < 65:
        return dict(annVol60=None, sigma20=None, regime="数据不足")
    rets = navs[1:] / navs[:-1] - 1.0
    sigma20 = float(np.std(rets[-20:], ddof=1) * 100)
    if past_vols is None:
        past_vols = []
    for i in range(60 + len(past_vols), len(rets) + 1):
        past_vols.append(float(np.std(rets[i - 60:i], ddof=1) * math.sqrt(252) * 100))
    vols = past_vols
    cur = vols[-1]
    med = float(np.median(vols))
    std = float(np.std(vols)) if len(vols) >= 20 else 0.0
    if cur >= 45.0 or (std > 1e-6 and cur > med + 1.0 * std):
        regime = "高波动"
    elif cur <= 20.0 or (std > 1e-6 and cur < med - 0.8 * std):
        regime = "低波动"
    else:
        regime = "正常波动"
    return dict(annVol60=round(cur, 1), sigma20=round(sigma20, 2), regime=regime)


def compute_episode_state(series):
    """Identify the current above-MA20 episode ID (monotonically counted from series start)."""
    ep_id = 0
    in_ep = False
    for r in series:
        above = r[1] > r[2]
        if above and not in_ep:
            ep_id += 1
            in_ep = True
        elif not above:
            in_ep = False
    return ep_id, in_ep


def compute_triggers(series):
    last_nav = series[-1][1]
    sum19 = sum(r[1] for r in series[-19:])
    sum59 = sum(r[1] for r in series[-59:])
    nav_ma20 = sum19 / 19
    stand_ma20_pct = round((nav_ma20 / last_nav - 1) * 100, 2)
    nav_cross = (sum59 - 3 * sum19) / 2
    cross_pct = round((nav_cross / last_nav - 1) * 100, 2) if nav_cross > 0 else None
    return dict(standMa20Pct=stand_ma20_pct, cross2060Pct=cross_pct)


class PublicFund(xa.fundinfo):
    """Supply dividend-adjusted NAV series for MA calculation while keeping unit NAV for reference."""
    def __init__(self, code, rows):
        self.code, self.name = code, FUNDS[code]
        latest_scale = rows[-1][1] / rows[-1][2]
        scaled_adj = [round(r[2] * latest_scale, 6) for r in rows]
        self.price = pd.DataFrame(
            [(r[0], adj, r[1]) for r, adj in zip(rows, scaled_adj)],
            columns=["date", "netvalue", "unitvalue"],
        )
        self.price.date = pd.to_datetime(self.price.date)
        self.price["comment"] = 0
        self.price["totvalue"] = self.price.netvalue
        self.round_label = self.rate = self.dividend_label = self.value_label = 0
        self.specialdate, self.zhesuandate, self.fenhongdate = [], [], []
        self.ma(20)
        self.ma(60)
        dates = list(self.price.date)
        following = opendate[bisect_right(opendate, rows[-1][0])]
        self.after = dict(zip(dates, dates[1:] + [pd.Timestamp(following)]))

    def shuhui(self, share, date, rem, value_label=None, fee=None):
        self.holding_days = {(date - d).days: (self.after[date] - self.after[d]).days for d, _ in rem}
        return super().shuhui(share, date, rem, value_label, fee)

    def feedecision(self, days):
        days = self.holding_days[days]
        if days < 7:
            return 1.5
        return 0.5 if days < 30 and self.code in FEE30_CODES else 0


class Scenario(BTE):
    def __init__(self, fund, mode):
        self.fund = fund
        self.mode = mode
        self.key = "F" + fund.code
        p = fund.price
        self.index = {day: i for i, day in enumerate(p.date)}
        self.nav = p.netvalue.to_numpy()
        self.up = (p.MA20 > p.MA60).to_numpy()
        self.good = self.up & (self.nav > p.MA20.to_numpy())
        super().__init__(start=FIRST, end=p.date.iat[-1], totmoney=10000)
        self.infos[self.key] = fund
        self.cash, self.units, self.stage, self.unlock = self.totmoney, 0, 0, 0
        self.orders, self.curve = [], []

    def target(self, i):
        if self.mode == "hold":
            return 2
        if not self.up[i - 1] or i < self.unlock:
            return 0
        if self.mode == "cross":
            return 2
        if self.stage == 0 and self.good[i - 1]:
            return 1
        if self.stage == 1 and self.good[i - 5:i].all():
            return 2
        return self.stage

    def run(self, date):
        i = self.index[date]
        target = self.target(i)
        if target != self.stage:
            if target == 0:
                self.sell(self.key, self.units, date)
                self.unlock = i + 3
            else:
                amount = self.cash if target == 2 else self.cash / 2
                self.buy(self.key, math.floor(amount * 100) / 100, date)
            row = self.trades[self.key].cftable.iloc[-1]
            self.units = round(self.units + row.share, 2)
            self.cash = round(self.cash + row.cash, 2)
            action = "赎回" if not target else ("加仓" if self.stage else "申购")
            self.orders.append(dict(day=str(date.date()), action=action, nav=self.nav[i],
                                    cash=abs(row.cash), units=abs(row.share)))
            self.stage = target
        self.curve.append(round(self.cash + self.units * self.nav[i], 2))

    def result(self):
        self.backtest()
        balance = pd.Series(self.curve)
        return dict(gain=round((self.curve[-1] / self.totmoney - 1) * 100, 2),
                    drawdown=round((balance / balance.cummax().clip(lower=self.totmoney) - 1).min() * 100, 2),
                    curve=[round(v / 100 - 100, 3) for v in self.curve], orders=self.orders)


def analyze(code, rows, full_rows):
    fund = PublicFund(code, rows)
    scenarios = {mode: Scenario(fund, mode) for mode in ("step", "cross", "hold")}
    runs = {k: s.result() for k, s in scenarios.items()}
    strategy = scenarios["step"]
    next_stage = strategy.target(len(rows))
    last = rows[-1][0]
    day_idx = bisect_right(opendate, last)
    day = opendate[day_idx]
    next_confirm_day = opendate[day_idx + 1]
    after15_confirm_day = opendate[day_idx + 2]
    if next_stage == strategy.stage:
        signal = "持有观察" if next_stage else "等待"
    else:
        signal = ["卖出预警", "买入观察", "加仓观察"][next_stage]
    ma100_map = rolling_adj_ma_map(full_rows, 100)
    ma250_map = rolling_adj_ma_map(full_rows, 250)
    p = fund.price
    # Note: p.netvalue is dividend-adjusted (scaled to latest unit NAV), so MA20/MA60/MA100/MA250 are all aligned!
    series = [
        [str(x.date.date()), round(float(x.netvalue), 6), round(float(x.MA20), 6), round(float(x.MA60), 6),
         ma100_map.get(str(x.date.date())), ma250_map.get(str(x.date.date()))]
        for x in p.itertuples() if str(x.date.date()) >= FIRST
    ]
    vol = compute_volatility(full_rows)
    ep_id, _ = compute_episode_state(series)
    latest_row = series[-1]
    mom20 = round((series[-1][1] / series[-21][1] - 1) * 100, 2) if len(series) >= 21 else 0.0

    ma100 = latest_row[4]
    ma250 = latest_row[5]
    long_ma = dict(
        ma100=ma100,
        ma250=ma250,
        dev100=round((latest_row[1] / ma100 - 1) * 100, 2) if ma100 else None,
        dev250=round((latest_row[1] / ma250 - 1) * 100, 2) if ma250 else None,
        historyDays=len(full_rows),
    )
    return dict(
        name=fund.name,
        code=code,
        latest=last,
        forDay=day,
        nextConfirmDay=next_confirm_day,
        after15ConfirmDay=after15_confirm_day,
        signal=signal,
        stage=strategy.stage,
        locked=len(rows) < strategy.unlock,
        series=series,
        runs=runs,
        change=round((rows[-1][2] / rows[-2][2] - 1) * 100, 2),
        mom20Pct=mom20,
        episodeId=ep_id,
        triggers=compute_triggers(series),
        longMA=long_ma,
        volatility=vol,
    )


def portfolio_snapshot(funds):
    """Revalue confirmed lots only. Do not post valuations back as transactions."""
    portfolio = json.loads(Path(__file__).with_name("holdings.json").read_text(encoding="utf8"))
    if set(portfolio["funds"]) != set(FUNDS):
        raise ValueError("持仓代码与基金列表不符")
    cents = Decimal("0.01")
    for fund in funds:
        entry = portfolio["funds"][fund["code"]]
        shares = sum(Decimal(str(lot["shares"])) for lot in entry["lots"])
        cost = sum(Decimal(str(lot["cost"])) for lot in entry["lots"])
        nav = Decimal(str(fund["series"][-1][1]))
        value = (shares * nav).quantize(cents, rounding=ROUND_HALF_UP)
        entry["amount"] = float(value)
        entry["returnPct"] = float(((value / cost - 1) * 100).quantize(cents, rounding=ROUND_HALF_UP)) if cost else 0
    return portfolio


def confirmed_records(cache, now=NOW, fetch=download):
    """Cache public NAV history only. Only a verified prior session may back a new live estimate."""
    trading_day = now.date().isoformat()
    prior = opendate[bisect_right(opendate, trading_day) - 1]
    if prior == trading_day and now.hour < 15:
        prior = opendate[opendate.index(prior) - 1]

    def load(code):
        stored = cache / f"{code}.json" if cache else None
        cached = None
        if stored and stored.exists():
            try:
                saved = json.loads(stored.read_text())
                old = saved["data"]
                if (saved["code"] == code and len(old[0]) >= 61 and old[0] == old[1][-len(old[0]):]
                        and [r[0] for r in old[0]] == [d for d in opendate if old[0][0][0] <= d <= prior]
                        and old[0][-1][0] == prior and all(math.isfinite(n) and n > 0
                           for _, a, b in old[1] for n in (a, b))):
                    cached = old
            except (ValueError, KeyError, TypeError, IndexError, OSError):
                print("::warning::忽略无效净值缓存", code)
        try:
            fresh = fetch(code)
        except (requests.RequestException, ValueError, TypeError, KeyError, IndexError):
            if cached is None:
                raise
            return cached, True
        last = fresh[0][-1][0]
        if last > prior:
            raise ValueError(f"{code} 出现尚未收盘的净值")
        if cached is not None and last < prior:
            return cached, True
        if stored:
            stored.write_text(json.dumps(dict(code=code, data=fresh), allow_nan=False))
        return fresh, False

    with ThreadPoolExecutor(max_workers=3) as pool:
        loaded = list(pool.map(load, FUNDS))
    return [v for v, _ in loaded], [c for c, (_, fallback) in zip(FUNDS, loaded) if fallback]


if __name__ == "__main__":
    cache = Path(os.environ["RUNNER_TEMP"]) / "fund-nav" if os.getenv("GITHUB_ACTIONS") else None
    if cache:
        cache.mkdir(exist_ok=True)
    records, fallback = confirmed_records(cache)
    if fallback:
        print("::warning::使用已核实同日净值缓存", fallback)
    funds = [analyze(code, rows, full_rows) for code, (rows, full_rows) in zip(FUNDS, records)]
    report = dict(
        generated=NOW.isoformat(timespec="seconds"),
        engine=xa.__version__,
        cachedNavs=fallback,
        start=FIRST,
        scope="portfolio",
        portfolio=portfolio_snapshot(funds),
        # Consumed by intraday.py only. Keep the trading strategy's series unchanged.
        benchmarkNavs={code: {r[0]: r[2] for r in full[-260:]}
                       for code, (_, full) in zip(FUNDS, records)},
        funds=funds,
    )
    dest = ROOT / "frontend/public/report.json"
    dest.parent.mkdir(exist_ok=True)
    dest.write_text(json.dumps(report, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf8")
    print("持仓、行情与基准回测生成完成", len(funds), "只基金")
