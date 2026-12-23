"""Publish deterministic daily scenarios and position-aware advice from confirmed public NAVs."""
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
HOLDINGS_FILE = Path(__file__).resolve().with_name("holdings.json")
FUNDS = {
    "024481": "财通品质甄选混合C",
    "020900": "天弘中证全指通信设备指数发起C",
    "017470": "嘉实上证科创板芯片ETF联接C",
    "007491": "南方信息创新混合C",
    "016874": "广发远见智选混合C",
}


def load_holdings():
    if not HOLDINGS_FILE.exists():
        return {"asOf": None, "note": "", "funds": {}}
    return json.loads(HOLDINGS_FILE.read_text(encoding="utf8"))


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
    full_rows = []
    rows = []
    for point in json.loads(match[1]):
        day = datetime.fromtimestamp(point["x"] / 1000, TZ).date().isoformat()
        nav = float(point["y"])
        if not math.isfinite(nav) or nav <= 0 or day > NOW.date().isoformat():
            if day >= warmup:
                raise ValueError(f"{code} {day} 净值异常")
            continue
        full_rows.append([day, nav])
        if day < warmup:
            continue
        if point.get("unitMoney"):
            raise ValueError(f"{code} {day} 分红或折算需要重新处理")
        rows.append([day, nav])
    if len(rows) < 61 or rows[-1][0] < FIRST:
        raise ValueError(f"{code} 数据不足")
    expected = [d for d in opendate if rows[0][0] <= d <= rows[-1][0]]
    if [r[0] for r in rows] != expected:
        raise ValueError(f"{code} 与交易日历不符，请核对暂停申赎和数据缺失")
    return rows, full_rows


def rolling_ma_map(full_rows, window):
    result = {}
    running = 0.0
    for idx, (day, nav) in enumerate(full_rows):
        running += nav
        if idx >= window:
            running -= full_rows[idx - window][1]
        if idx >= window - 1:
            result[day] = round(running / window, 6)
    return result


def evaluate_action(nav, ma20, ma60, prev_up, streak, shares, extra_cash, return_pct=None, locked=False):
    """Evaluate concrete buy/sell/hold action given current real holding state."""
    up = ma20 > ma60
    above20 = nav > ma20
    dev60 = (nav / ma60 - 1) * 100
    if shares > 0:
        if not up:
            if prev_up:
                return dict(
                    action="建议卖出",
                    tone="sell",
                    reason="20 日线刚下穿 60 日线，触发右侧趋势卖出",
                )
            oversold = dev60 <= -10 or (return_pct is not None and return_pct <= -20)
            if oversold:
                return dict(
                    action="严禁补仓 · 反弹减仓",
                    tone="reduce",
                    reason=f"趋势仍空头且已深跌超卖（低于 60 日线 {abs(dev60):.1f}%），严禁抄底补仓；等反弹靠近 20 日线或反抽无力时分批减仓",
                )
            return dict(
                action="建议卖出",
                tone="sell",
                reason=f"20 日线低于 60 日线（偏离 {dev60:.1f}%），趋势未修复按纪律退出",
            )
        if not above20:
            return dict(
                action="持有观察",
                tone="hold",
                reason="20 日线已高于 60 日线，但净值尚未站上 20 日线，暂不加仓",
            )
        if extra_cash > 0:
            if streak >= 5:
                return dict(
                    action="建议加仓",
                    tone="add",
                    reason="趋势多头且连续 5 个净值日站稳 20 日线上方，触发加仓",
                )
            return dict(
                action="持有待加",
                tone="hold",
                reason=f"趋势多头且站上 20 日线，加仓条件已连续满足 {streak} / 5 天",
            )
        return dict(
            action="继续持有",
            tone="hold",
            reason="20 日线高于 60 日线且净值站稳 20 日线上方，当前满仓继续持有",
        )
    # Empty position
    if not up:
        return dict(
            action="观望不买",
            tone="wait",
            reason="20 日线未高于 60 日线，空头趋势不入场",
        )
    if locked:
        return dict(
            action="观望不买",
            tone="wait",
            reason="刚完成赎回，处于等待期内暂不建仓",
        )
    if not above20:
        return dict(
            action="观望不买",
            tone="wait",
            reason="20 日线已高于 60 日线，等待净值站上 20 日线后首次建仓",
        )
    return dict(
        action="建议买入",
        tone="buy",
        reason="20 日线高于 60 日线且净值站上 20 日线，可首次建仓半数预算",
    )


def compute_triggers(series):
    """Exact single-day % moves required on the next trading day to stand on MA20 or cross MA20/MA60."""
    last_nav = series[-1][1]
    sum19 = sum(r[1] for r in series[-19:])
    sum59 = sum(r[1] for r in series[-59:])
    nav_ma20 = sum19 / 19
    stand_ma20_pct = round((nav_ma20 / last_nav - 1) * 100, 2)
    nav_cross = (sum59 - 3 * sum19) / 2
    cross_pct = round((nav_cross / last_nav - 1) * 100, 2) if nav_cross > 0 else None
    return dict(standMa20Pct=stand_ma20_pct, cross2060Pct=cross_pct)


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


def resolve_holding(code, full_rows, holdings_cfg):
    entry = holdings_cfg.get("funds", {}).get(code)
    as_of = holdings_cfg.get("asOf")
    latest_day, latest_nav = full_rows[-1]
    if not entry or entry.get("amount", 0) <= 0:
        return dict(
            asOf=as_of or latest_day,
            shares=0.0,
            cost=0.0,
            amount=0.0,
            profit=0.0,
            returnPct=None,
            extraCash=round(float(entry.get("extraCash", 0)), 2) if entry else 0.0,
        )
    nav_by_day = {d: v for d, v in full_rows}
    ref_nav = nav_by_day.get(as_of) or latest_nav
    base_amount = float(entry["amount"])
    base_ret = float(entry["returnPct"])
    shares = round(base_amount / ref_nav, 2)
    cost = round(base_amount / (1 + base_ret / 100), 2)
    amount = round(shares * latest_nav, 2)
    profit = round(amount - cost, 2)
    return_pct = round((amount / cost - 1) * 100, 2) if cost > 0 else None
    return dict(
        asOf=as_of or latest_day,
        shares=shares,
        cost=cost,
        amount=amount,
        profit=profit,
        returnPct=return_pct,
        extraCash=round(float(entry.get("extraCash", 0)), 2),
    )


def analyze(code, rows, full_rows, holdings_cfg):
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
    ma100_map = rolling_ma_map(full_rows, 100)
    ma250_map = rolling_ma_map(full_rows, 250)
    p = fund.price
    series = [
        [str(x.date.date()), x.netvalue, round(x.MA20, 6), round(x.MA60, 6),
         ma100_map.get(str(x.date.date())), ma250_map.get(str(x.date.date()))]
        for x in p.itertuples() if str(x.date.date()) >= FIRST
    ]
    holding = resolve_holding(code, full_rows, holdings_cfg)
    latest_row = series[-1]
    prev_row = series[-2]
    streak = 0
    for r in reversed(series[-5:]):
        if not (r[1] > r[2] > r[3]):
            break
        streak += 1
    advice = evaluate_action(
        nav=latest_row[1],
        ma20=latest_row[2],
        ma60=latest_row[3],
        prev_up=prev_row[2] > prev_row[3],
        streak=streak,
        shares=holding["shares"],
        extra_cash=holding["extraCash"],
        return_pct=holding["returnPct"],
        locked=len(rows) < strategy.unlock,
    )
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
        signal=signal,
        stage=strategy.stage,
        locked=len(rows) < strategy.unlock,
        series=series,
        runs=runs,
        change=round((rows[-1][1] / rows[-2][1] - 1) * 100, 2),
        holding=holding,
        advice=advice,
        triggers=compute_triggers(series),
        longMA=long_ma,
    )


if __name__ == "__main__":
    holdings_cfg = load_holdings()
    with ThreadPoolExecutor(max_workers=5) as pool:
        records = list(pool.map(download, FUNDS))
    funds = [analyze(code, rows, full_rows, holdings_cfg) for code, (rows, full_rows) in zip(FUNDS, records)]
    report = dict(
        generated=NOW.isoformat(timespec="seconds"),
        engine=xa.__version__,
        start=FIRST,
        holdingsNote=holdings_cfg.get("note", ""),
        funds=funds,
    )
    dest = ROOT / "frontend/public/report.json"
    dest.parent.mkdir(exist_ok=True)
    dest.write_text(json.dumps(report, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf8")
    summary = ["## FundQuant · 持仓决策与分批趋势", "", "|基金|净值日|现值(元)|持有收益|今日操作建议|", "|---|---|---|---|---|"]
    for f in funds:
        h = f["holding"]
        ret = f'{h["returnPct"]:+.2f}%' if h["returnPct"] is not None else "空仓"
        state = f["advice"]["action"] if f["forDay"] >= NOW.date().isoformat() else f'{f["advice"]["action"]}（已过15:00）'
        summary.append(f'|{f["name"]}|{f["latest"]}|{h["amount"]:.2f}|{ret}|{state}|')
    print("\n".join(summary))
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf8") as log:
            print("\n".join(summary), file=log)
