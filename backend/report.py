"""Publish deterministic daily scenarios from confirmed public NAVs only."""
import json
import math
import os
import re
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd
import requests
import xalpha as xa
from xalpha.backtest import BTE
from xalpha.cons import opendate

ROOT = Path(__file__).resolve().parents[1]
TZ = ZoneInfo("Asia/Shanghai")
NOW = datetime.now(TZ)
FIRST = "2026-02-02"
FUNDS = {
    "024481": "财通品质甄选混合C",
    "020900": "天弘中证全指通信设备指数发起C",
    "017470": "嘉实上证科创板芯片ETF联接C",
    "007491": "南方信息创新混合C",
    "016874": "广发远见智选混合C",
}


def download(code):
    url = f"https://fund.eastmoney.com/pingzhongdata/{code}.js"
    response = requests.get(url, timeout=18, headers={"User-Agent": "Mozilla/5.0"})
    response.raise_for_status()
    # Only extract JSON. Never evaluate downloaded JavaScript.
    match = re.search(rb"Data_netWorthTrend\s*=\s*(\[.*?\]);", response.content, re.S)
    if not match or not re.search(rb'fS_code\s*=\s*"' + code.encode() + rb'"', response.content):
        raise ValueError(f"{code} 数据格式或代码不匹配")
    # Five consecutive MA60 observations require four extra pre-roll sessions.
    warmup = "2025-11-06" if code == "024481" else "2025-10-31"
    rows = []
    for point in json.loads(match[1]):
        day = datetime.fromtimestamp(point["x"] / 1000, TZ).date().isoformat()
        if day < warmup:
            continue
        if point.get("unitMoney"):
            raise ValueError(f"{code} {day} 分红或折算需要重新处理")
        nav = float(point["y"])
        if not math.isfinite(nav) or nav <= 0 or day > NOW.date().isoformat():
            raise ValueError(f"{code} {day} 净值异常")
        rows.append([day, nav])
    if len(rows) < 61 or rows[-1][0] < FIRST:
        raise ValueError(f"{code} 数据不足")
    expected = [d for d in opendate if rows[0][0] <= d <= rows[-1][0]]
    if [r[0] for r in rows] != expected:
        raise ValueError(f"{code} 与交易日历不符，请核对暂停申赎和数据缺失")
    return rows


class PublicFund(xa.fundinfo):
    """Supply the NAV series directly to xalpha without a second network request."""
    def __init__(self, code, rows):
        self.code, self.name = code, FUNDS[code]
        self.price = pd.DataFrame(rows, columns=["date", "netvalue"])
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
        # Fee tiers are applied per lot on T+1 confirmation dates.
        self.holding_days = {(date - d).days: (self.after[date] - self.after[d]).days for d, _ in rem}
        return super().shuhui(share, date, rem, value_label, fee)

    def feedecision(self, days):
        days = self.holding_days[days]
        if days < 7:
            return 1.5
        return 0.5 if days < 30 and self.code in {"024481", "007491", "016874"} else 0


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
        # i is the execution day. Only data through i-1 may produce an order.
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


def analyze(code, rows):
    fund = PublicFund(code, rows)
    scenarios = {mode: Scenario(fund, mode) for mode in ("step", "cross", "hold")}
    runs = {k: s.result() for k, s in scenarios.items()}
    strategy = scenarios["step"]
    next_stage = strategy.target(len(rows))
    last = rows[-1][0]
    day = opendate[bisect_right(opendate, last)]
    if next_stage == strategy.stage:
        signal = "持有观察" if next_stage else "等待"
    else:
        signal = ["卖出预警", "买入观察", "加仓观察"][next_stage]
    p = fund.price
    series = [[str(x.date.date()), x.netvalue, round(x.MA20, 6), round(x.MA60, 6)]
              for x in p.itertuples() if str(x.date.date()) >= FIRST]
    return dict(name=fund.name, code=code, latest=last, forDay=day,
                signal=signal, stage=strategy.stage, locked=len(rows) < strategy.unlock,
                series=series, runs=runs,
                change=round((rows[-1][1]/rows[-2][1] - 1)*100, 2))


if __name__ == "__main__":
    with ThreadPoolExecutor(max_workers=5) as pool:
        records = list(pool.map(download, FUNDS))
    funds = [analyze(code, rows) for code, rows in zip(FUNDS, records)]
    report = dict(generated=NOW.isoformat(timespec="seconds"), engine=xa.__version__,
                  start=FIRST, funds=funds)
    dest = ROOT / "frontend/public/report.json"
    dest.parent.mkdir(exist_ok=True)
    dest.write_text(json.dumps(report, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf8")
    summary = ["## FundQuant · 分批趋势", "", "|基金|净值日|信号适用日|模拟信号|", "|---|---|---|---|"]
    for f in funds:
        state = f["signal"] if f["forDay"] >= NOW.date().isoformat() else "已过期"
        summary.append(f'|{f["name"]}|{f["latest"]}|{f["forDay"]}|{state}|')
    print("\n".join(summary))
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf8") as log:
            print("\n".join(summary), file=log)
