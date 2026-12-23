"""Publish deterministic scenarios and loss-safe holding advice from confirmed public NAVs."""
import json
import math
import os
import re
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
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
        print(f"::warning::{code} 检测到分红/折算 {','.join(dividend_days)}，均线已按复权净值平滑处理")
    if len(rows) < 61 or rows[-1][0] < FIRST:
        raise ValueError(f"{code} 数据不足")
    expected = [d for d in opendate if rows[0][0] <= d <= rows[-1][0]]
    if [r[0] for r in rows] != expected:
        raise ValueError(f"{code} 与交易日历不符，请核对暂停申赎和数据缺失")
    return rows, full_rows


def rolling_ma_map(full_rows, window):
    result = {}
    running = 0.0
    for idx, row in enumerate(full_rows):
        nav = row[1]
        running += nav
        if idx >= window:
            running -= full_rows[idx - window][1]
        if idx >= window - 1:
            result[row[0]] = round(running / window, 6)
    return result


def compute_volatility(full_rows):
    """Rolling 60-day annualized volatility and regime label (inspired by WealthAgent RegimeDetector)."""
    navs = np.array([r[2] for r in full_rows], dtype=float)
    if len(navs) < 65:
        return dict(annVol60=None, regime="数据不足")
    rets = navs[1:] / navs[:-1] - 1.0
    vols = [float(np.std(rets[i - 60:i], ddof=1) * math.sqrt(252) * 100) for i in range(60, len(rets) + 1)]
    cur = vols[-1]
    med = float(np.median(vols))
    std = float(np.std(vols)) if len(vols) >= 20 else 0.0
    if cur >= 45.0 or (std > 1e-6 and cur > med + 1.0 * std):
        regime = "高波动"
    elif cur <= 20.0 or (std > 1e-6 and cur < med - 0.8 * std):
        regime = "低波动"
    else:
        regime = "正常波动"
    return dict(annVol60=round(cur, 1), regime=regime)


def evaluate_action(
    nav,
    ma20,
    ma60,
    prev_ma20,
    ma20_streak,
    full_streak,
    shares,
    extra_cash,
    return_pct=None,
    peak_nav=None,
    locked=False,
):
    """
    No-loss-cutting real-holding decision rules:
    - While in loss (return_pct < 0): never issue sell/cut-loss; guard against catching falling knives
      and detect right-side stabilization points for DCA averaging-down.
    - Once profitable (return_pct >= 0): arm profit protection (15% trailing drawdown trim-half + 20/60 exit).
    """
    up = ma20 > ma60
    above20 = nav > ma20
    if shares > 0:
        is_profit = return_pct is not None and return_pct >= 0
        if not is_profit:
            # Loss mode: never cut loss; focus on safe right-side DCA entries
            if up and above20 and full_streak >= 5:
                return dict(
                    action="趋势转强 · 积极补仓",
                    tone="add",
                    reason="20 日线高于 60 日线且连续 5 日站稳 20 日线上方，右侧趋势确立，可把攒下的定投打入加速解套",
                )
            if above20 and (ma20 >= prev_ma20 or ma20_streak >= 3):
                return dict(
                    action="企稳可补仓",
                    tone="buy",
                    reason=f"净值已站上 20 日线且短期趋势企稳（连续站上 {ma20_streak} 日），可分批补仓拉低成本，不再盲接飞刀",
                )
            if above20:
                return dict(
                    action="企稳观察 · 暂缓补",
                    tone="hold",
                    reason="净值刚站上 20 日线但均线仍向下，待连续站稳 3 日或 20 日线拐平后再补仓",
                )
            gap_pct = (ma20 / nav - 1) * 100
            return dict(
                action="躺平持有 · 严禁补仓",
                tone="wait",
                reason=f"当前亏损不割肉，但净值仍在 20 日线下方（差 +{gap_pct:.1f}% 站上），严禁半山腰抄底，随机定投先攒现金",
            )

        # Profitable mode: auto-arm 15% trailing drawdown trim + 20/60 exit
        if not up:
            return dict(
                action="趋势转弱 · 落袋清仓",
                tone="sell",
                reason="已回本转盈且 20 日线跌破 60 日线，按右侧趋势纪律落袋为安",
            )
        if peak_nav and peak_nav > 0:
            dd_pct = (nav / peak_nav - 1) * 100
            if dd_pct <= -15.0:
                return dict(
                    action="盈利回撤 · 止盈一半",
                    tone="reduce",
                    reason=f"已从盈利期高点回撤 {abs(dd_pct):.1f}%（触及 15% 保护线），先止盈一半锁住利润",
                )
        if not above20:
            return dict(
                action="持有观察",
                tone="hold",
                reason="盈利多头但净值暂回落至 20 日线下方，暂不加仓，盯紧 15% 回撤保护线与 20/60 均线",
            )
        if extra_cash > 0 and full_streak >= 5:
            return dict(
                action="建议加仓",
                tone="add",
                reason="盈利趋势健康且连续 5 日站稳 20 日线上方，可动用预留资金加仓",
            )
        return dict(
            action="继续持有",
            tone="hold",
            reason="已盈利且趋势多头站稳 20 日线，坐稳拿住主升浪",
        )

    # Empty position
    if up and above20 and not locked:
        return dict(
            action="建议买入",
            tone="buy",
            reason="20 日线高于 60 日线且净值站上 20 日线，可首次建仓半数预算",
        )
    if locked:
        return dict(
            action="观望不买",
            tone="wait",
            reason="刚完成赎回，处于等待期内暂不建仓",
        )
    return dict(
        action="观望不买",
        tone="wait",
        reason="尚未同时满足 20 日线高于 60 日线且净值站上 20 日线，继续观望",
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
        self.price = pd.DataFrame([(r[0], r[1], r[2]) for r in rows], columns=["date", "netvalue", "totvalue"])
        self.price.date = pd.to_datetime(self.price.date)
        self.price["comment"] = 0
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
    latest_day, latest_nav, _ = full_rows[-1]
    if not entry or entry.get("amount", 0) <= 0:
        return dict(
            asOf=as_of or latest_day,
            shares=0.0,
            cost=0.0,
            amount=0.0,
            profit=0.0,
            returnPct=None,
            breakevenPct=0.0,
            peakNav=latest_nav,
            extraCash=round(float(entry.get("extraCash", 0)), 2) if entry else 0.0,
        )
    nav_by_day = {r[0]: r[1] for r in full_rows}
    ref_nav = nav_by_day.get(as_of) or latest_nav
    base_amount = float(entry["amount"])
    base_ret = float(entry["returnPct"])
    shares = round(base_amount / ref_nav, 2)
    cost = round(base_amount / (1 + base_ret / 100), 2)
    amount = round(shares * latest_nav, 2)
    profit = round(amount - cost, 2)
    return_pct = round((amount / cost - 1) * 100, 2) if cost > 0 else None
    breakeven_pct = round((cost / amount - 1) * 100, 2) if amount > 0 and cost > amount else 0.0
    since_navs = [r[1] for r in full_rows if not as_of or r[0] >= as_of]
    peak_nav = max(since_navs) if since_navs else latest_nav
    return dict(
        asOf=as_of or latest_day,
        shares=shares,
        cost=cost,
        amount=amount,
        profit=profit,
        returnPct=return_pct,
        breakevenPct=breakeven_pct,
        peakNav=round(peak_nav, 6),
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
    ma20_streak = 0
    for r in reversed(series[-5:]):
        if not (r[1] > r[2]):
            break
        ma20_streak += 1
    full_streak = 0
    for r in reversed(series[-5:]):
        if not (r[1] > r[2] > r[3]):
            break
        full_streak += 1

    advice = evaluate_action(
        nav=latest_row[1],
        ma20=latest_row[2],
        ma60=latest_row[3],
        prev_ma20=prev_row[2],
        ma20_streak=ma20_streak,
        full_streak=full_streak,
        shares=holding["shares"],
        extra_cash=holding["extraCash"],
        return_pct=holding["returnPct"],
        peak_nav=holding["peakNav"],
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
        volatility=compute_volatility(full_rows),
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
    summary = ["## FundQuant · 无割肉解套与盈利保护决策", "", "|基金|净值日|现值(元)|持有收益|距回本需涨|今日操作建议|", "|---|---|---|---|---|---|"]
    for f in funds:
        h = f["holding"]
        ret = f'{h["returnPct"]:+.2f}%' if h["returnPct"] is not None else "空仓"
        be = f'+{h["breakevenPct"]:.1f}%' if h["breakevenPct"] > 0 else "已回本"
        state = f["advice"]["action"] if f["forDay"] >= NOW.date().isoformat() else f'{f["advice"]["action"]}（已过15:00）'
        summary.append(f'|{f["name"]}|{f["latest"]}|{h["amount"]:.2f}|{ret}|{be}|{state}|')
    print("\n".join(summary))
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf8") as log:
            print("\n".join(summary), file=log)
