"""Publish deterministic scenarios, 3-state fee-aware holding advice, and cash-pool allocation."""
import json
import math
import os
import re
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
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
FEE30_CODES = {"024481", "007491", "016874"}
FUNDS = {
    "024481": "财通品质甄选混合C",
    "020900": "天弘中证全指通信设备指数发起C",
    "017470": "嘉实上证科创板芯片ETF联接C",
    "007491": "南方信息创新混合C",
    "016874": "广发远见智选混合C",
}

# 3-state profit protection parameters (LOSS -> PENDING -> ARMED)
ARM_RETURN_PCT = 10.0       # Arm profit protection once fee-deducted return >= +10%
SAFE_FLOOR_PCT = 3.0        # Hard iron-rule floor: NEVER sell unless fee-deducted profit >= +3% of cost
FLOOR_BAND_HIGH_PCT = 6.0   # Breakeven lock band while ARMED & nav < MA20: +3% ~ +6%
HALF_PEAK_PCT = 20.0        # Require peak profit >= 20% of cost before half-profit trim
HALF_KEEP_RATIO = 0.50      # Trim half when profit falls to <= 50% of peak profit
DOWN_CONFIRM_DAYS = 2       # Consecutive MA20 <= MA60 days for trend exit while ARMED
STABLE_COOLDOWN_DAYS = 10   # Min trading days between two stabilized buys on the same fund


def load_holdings():
    if not HOLDINGS_FILE.exists():
        return {"asOf": None, "cashPool": 0.0, "poolDraws": [], "note": "", "funds": {}}
    return json.loads(HOLDINGS_FILE.read_text(encoding="utf8"))


def trading_days_between(start_day, end_day):
    if not start_day or not end_day or start_day >= end_day:
        return 0
    return sum(1 for d in opendate if start_day < d <= end_day)


def replay_arm(lots, full_rows, code, seed_armed, seed_peak, seed_half):
    """Automatically replay armed state & peakProfit over historical NAVs since latest lot confirmation."""
    if not lots:
        return False, 0.0, False
    cost = sum(max(0.0, float(l.get("cost", 0))) for l in lots)
    if cost <= 0:
        return False, 0.0, False
    latest_day = full_rows[-1][0]
    since = min(max(str(l.get("confirmDate") or "2020-01-01")[:10] for l in lots), latest_day)
    armed = bool(seed_armed)
    peak = float(seed_peak or 0.0)
    half_done = bool(seed_half)
    for day, nav, _ in full_rows:
        if day < since:
            continue
        net_val = sum(
            max(0.0, float(l.get("shares", 0))) * nav * (1.0 - lot_fee_rate(code, str(l.get("confirmDate") or "2020-01-01")[:10], day))
            for l in lots
        )
        p = net_val - cost
        if p < 0:
            # P1-1: automatically disarm if profit falls back into loss so DCA rules remain reachable
            armed, peak, half_done = False, 0.0, False
        elif p >= (ARM_RETURN_PCT / 100.0) * cost:
            armed = True
        if armed:
            peak = max(peak, p)
    return armed, round(peak, 2), half_done


def parse_iso_date(s):
    return datetime.strptime(s[:10], "%Y-%m-%d").date()


def lot_fee_rate(code, confirm_date_str, eval_date_str):
    days = (parse_iso_date(eval_date_str) - parse_iso_date(confirm_date_str)).days
    if days < 7:
        return 0.015
    if days < 30 and code in FEE30_CODES:
        return 0.005
    return 0.0


def analyze_lots(code, lots, nav, eval_date_str):
    """Split holding shares into fee tiers (0% / 0.5% / 1.5%) and compute exact fee-deducted net value."""
    free_sh = fee05_sh = fee15_sh = 0.0
    total_sh = total_cost = net_val = total_fee = 0.0
    earliest_unlock = None
    eval_d = parse_iso_date(eval_date_str)

    for lot in lots:
        sh = max(0.0, float(lot.get("shares", 0)))
        c = max(0.0, float(lot.get("cost", 0)))
        cd = str(lot.get("confirmDate") or "2020-01-01")[:10]
        if sh <= 0:
            continue
        fr = lot_fee_rate(code, cd, eval_date_str)
        gross = sh * nav
        fee = gross * fr
        total_sh += sh
        total_cost += c
        net_val += gross - fee
        total_fee += fee
        if fr >= 0.014:
            fee15_sh += sh
            unlock_d = parse_iso_date(cd) + timedelta(days=7)
            if unlock_d > eval_d and (earliest_unlock is None or unlock_d < earliest_unlock):
                earliest_unlock = unlock_d
        elif fr > 0:
            fee05_sh += sh
        else:
            free_sh += sh

    gross_val = round(total_sh * nav, 2)
    net_val = round(net_val, 2)
    total_cost = round(total_cost, 2)
    net_profit = round(net_val - total_cost, 2)
    gross_profit = round(gross_val - total_cost, 2)
    net_ret = round((net_val / total_cost - 1) * 100, 2) if total_sh > 0 and total_cost > 0 else None
    gross_ret = round((gross_val / total_cost - 1) * 100, 2) if total_sh > 0 and total_cost > 0 else None
    return dict(
        shares=round(total_sh, 2),
        cost=total_cost,
        amount=gross_val,
        netValue=net_val,
        estimatedFee=round(total_fee, 2),
        profit=gross_profit,
        netProfit=net_profit,
        returnPct=gross_ret,
        netReturnPct=net_ret,
        freeShares=round(free_sh, 2),
        fee05Shares=round(fee05_sh, 2),
        fee15Shares=round(fee15_sh, 2),
        fee15UnlockDate=earliest_unlock.isoformat() if earliest_unlock else None,
    )


def download(code):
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


def compute_volatility(full_rows):
    """Rolling 60d annualized volatility, 20d daily sigma, and regime label."""
    navs = np.array([r[2] for r in full_rows], dtype=float)
    if len(navs) < 65:
        return dict(annVol60=None, sigma20=None, regime="数据不足")
    rets = navs[1:] / navs[:-1] - 1.0
    sigma20 = float(np.std(rets[-20:], ddof=1) * 100)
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


def evaluate_action(
    nav,
    ma20,
    ma60,
    ma20_5d_ago,
    ma20_streak,
    full_streak,
    down_streak,
    sigma20_pct,
    vol_regime,
    shares,
    cost,
    net_profit,
    net_return_pct,
    armed,
    peak_profit,
    half_done,
    episode_id,
    saved_episode,
    eval_day,
    free_shares,
    fee05_shares,
    fee15_shares,
    fee15_unlock,
    extra_cash,
    locked=False,
):
    """
    3-State Hysteresis Decision Engine (LOSS -> PENDING -> ARMED):
    - Never outputs any loss-making sell (every sell requires fee-deducted net_profit >= +3% * cost).
    - Auto-disarms when net_profit < 0 so LOSS-mode DCA stays reachable.
    - Tightened right-side DCA (AND + 5d MA20 slope + 2*sigma20 deviation guard + episode & 10-trading-day cooldown).
    - 1.5% (<7d) lots are never sold on signal day.
    """
    up = ma20 > ma60
    above20 = nav > ma20
    dev20_pct = (nav / ma20 - 1) * 100
    max_dev_pct = max(2.0, 2.0 * (sigma20_pct or 2.5))
    dev_ok = dev20_pct <= max_dev_pct
    slope_ok = ma20 >= ma20_5d_ago

    ep_same = saved_episode and int(saved_episode.get("id", -1)) == episode_id
    ep_buys = int(saved_episode.get("buys", 0)) if ep_same else 0
    ep_add_done = bool(saved_episode.get("addDone", False)) if ep_same else False
    ep_last_nav = float(saved_episode.get("lastNav", 0)) if ep_same else 0.0
    last_buy_day = str(saved_episode.get("lastBuyDay") or "") if saved_episode else ""
    days_since_buy = trading_days_between(last_buy_day, eval_day) if last_buy_day else 999

    def sell_lot_note():
        parts = []
        if free_shares > 0:
            parts.append(f"免赎回费 {free_shares:.2f} 份")
        if fee05_shares > 0:
            parts.append(f"0.5%档 {fee05_shares:.2f} 份")
        if fee15_shares > 0:
            unlock_s = f"（{fee15_unlock} 满7天后再卖）" if fee15_unlock else "（满7天后再卖）"
            parts.append(f"1.5%档 {fee15_shares:.2f} 份暂不卖{unlock_s}")
        return "；".join(parts)

    if shares > 0:
        # P1-1: if fee-deducted profit drops below 0, disarm back to LOSS mode
        if net_profit < 0:
            effective_armed = False
            effective_peak = 0.0
        else:
            effective_armed = bool(armed) or (net_return_pct is not None and net_return_pct >= ARM_RETURN_PCT)
            effective_peak = max(float(peak_profit or 0.0), net_profit) if effective_armed else float(peak_profit or 0.0)
        safe_floor = (SAFE_FLOOR_PCT / 100.0) * cost
        floor_hi = (FLOOR_BAND_HIGH_PCT / 100.0) * cost
        half_peak_req = (HALF_PEAK_PCT / 100.0) * cost
        sellable_shares = free_shares + fee05_shares

        if effective_armed:
            state = "ARMED"
            # All exits strictly require fee-deducted net_profit >= +3% * cost AND sellable non-1.5% shares
            if net_profit >= safe_floor and sellable_shares > 0:
                if down_streak >= DOWN_CONFIRM_DAYS:
                    return dict(
                        state=state,
                        action="趋势转弱 · 落袋清仓",
                        tone="sell",
                        dcaTier=None,
                        reason=f"已武装且 20 日线连续 {down_streak} 日低于 60 日线，扣费净盈利 +¥{net_profit:.2f}（≥3%安全垫），落袋清仓。份额：{sell_lot_note()}",
                    )
                if net_profit <= floor_hi and not above20:
                    return dict(
                        state=state,
                        action="盈利保本 · 落袋清仓",
                        tone="sell",
                        dcaTier=None,
                        reason=f"盈利回落至保本保护带（扣费净利 +¥{net_profit:.2f}，占成本 {net_return_pct:.1f}%）且跌破 20 日线，趁仍盈利落袋清仓。份额：{sell_lot_note()}",
                    )
                if not half_done and effective_peak >= half_peak_req and net_profit <= HALF_KEEP_RATIO * effective_peak:
                    return dict(
                        state=state,
                        action="盈利回撤 · 止盈一半",
                        tone="reduce",
                        dcaTier=None,
                        reason=f"盈利自峰值 ¥{effective_peak:.0f} 回吐至 ¥{net_profit:.0f}（触及 50% 利润保护线），先止盈一半锁住利润。优先赎回免赎回费份额（{sell_lot_note()}）",
                    )
            elif net_profit < safe_floor:
                # Gap-down guard: NEVER sell at a loss or below +3% buffer!
                return dict(
                    state=state,
                    action="保本观察 · 暂不割肉",
                    tone="hold",
                    dcaTier=None,
                    reason=f"曾进入盈利保护，但当前扣费净利（{net_profit:+.2f}元）已低于 3% 安全垫，遵守铁律绝不带亏卖出，暂持有观察",
                )

            # Still healthy in ARMED
            if not above20:
                return dict(
                    state=state,
                    action="盈利持有观察",
                    tone="hold",
                    dcaTier=None,
                    reason=f"已武装（峰值利润 ¥{effective_peak:.0f}），净值暂回落至 20 日线下方，暂不加仓，盯紧保本线与 20/60 均线",
                )
            if up and full_streak >= 5 and extra_cash > 0 and net_profit >= safe_floor + 0.03 * cost and not ep_add_done:
                return dict(
                    state=state,
                    action="建议加仓",
                    tone="add",
                    dcaTier="strong",
                    reason="已盈利且远离保本线，连续 5 日站稳 20/60 均线上方，可按资金池计划加仓",
                )
            return dict(
                state=state,
                action="继续持有",
                tone="hold",
                dcaTier=None,
                reason=f"利润保护已武装（当前扣费净利 +¥{net_profit:.0f} / 峰值 ¥{effective_peak:.0f}），趋势健康继续持有",
            )

        # Not ARMED yet: PENDING (0% <= net_return < 10%) vs LOSS (net_return < 0%)
        if net_return_pct is not None and net_return_pct >= 0.0:
            return dict(
                state="PENDING",
                action="回本观察 · 暂不卖出",
                tone="hold",
                dcaTier=None,
                reason=f"已小幅回本（扣费净收益 +{net_return_pct:.2f}%），尚未达 +{ARM_RETURN_PCT:.0f}% 利润武装线，防止回本线附近来回抖动，先持有不动",
            )

        # LOSS state: strictly NO selling; tightened right-side DCA with episode cooling & deviation filter
        if not above20:
            gap_pct = (ma20 / nav - 1) * 100
            return dict(
                state="LOSS",
                action="躺平持有 · 严禁补仓",
                tone="wait",
                dcaTier=None,
                reason=f"亏损不割肉，净值仍在 20 日线下方（差 +{gap_pct:.1f}% 站上），严禁半山腰抄底，随机定投先入现金池",
            )

        # Above MA20 while in LOSS
        if up and full_streak >= 5:
            if ep_add_done:
                return dict(
                    state="LOSS",
                    action="本轮已加 · 持有等待",
                    tone="hold",
                    dcaTier=None,
                    reason="本轮站上周期的趋势转强补仓已执行过，遵守冷却纪律不再重复追补",
                )
            if ep_last_nav > 0 and nav < ep_last_nav:
                return dict(
                    state="LOSS",
                    action="企稳观察 · 暂缓补",
                    tone="hold",
                    dcaTier=None,
                    reason=f"当前净值低于本轮上次补仓净值（{ep_last_nav:.4f}），只在上涨确认中加仓",
                )
            if not dev_ok:
                return dict(
                    state="LOSS",
                    action="偏离过大 · 等回踩",
                    tone="hold",
                    dcaTier=None,
                    reason=f"趋势转强但净值高于 20 日线 {dev20_pct:.1f}%（超过 2σ20 阈值 {max_dev_pct:.1f}%），避免脉冲追高，等回踩再补",
                )
            vol_note = "（高波动状态，建议金额减半）" if vol_regime == "高波动" else ""
            return dict(
                state="LOSS",
                action="趋势转强 · 积极补仓",
                tone="add",
                dcaTier="strong",
                reason=f"20 日线高于 60 日线且连续 5 日站稳 20 日线上方，未过热偏离，可动用现金池 20% 加速解套{vol_note}",
            )

        if ma20_streak >= 3 and slope_ok:
            if ep_buys >= 1:
                return dict(
                    state="LOSS",
                    action="本轮已补 · 等趋势转强",
                    tone="hold",
                    dcaTier=None,
                    reason="本轮站上 20 日线周期的企稳补仓已用完，等 20/60 金叉连站 5 日再考虑二次加仓",
                )
            if days_since_buy < STABLE_COOLDOWN_DAYS:
                return dict(
                    state="LOSS",
                    action="冷却期内 · 暂缓补",
                    tone="hold",
                    dcaTier=None,
                    reason=f"距上次补仓（{last_buy_day}）仅 {days_since_buy} 个交易日，需间隔满 {STABLE_COOLDOWN_DAYS} 个交易日再补",
                )
            if not dev_ok:
                return dict(
                    state="LOSS",
                    action="偏离过大 · 等回踩",
                    tone="hold",
                    dcaTier=None,
                    reason=f"已连续站上 20 日线 {ma20_streak} 日，但偏离达 +{dev20_pct:.1f}%（超 2σ20 阈值 {max_dev_pct:.1f}%），防假反弹追高",
                )
            vol_note = "（高波动状态，建议金额减半）" if vol_regime == "高波动" else ""
            return dict(
                state="LOSS",
                action="企稳可补仓",
                tone="buy",
                dcaTier="stable",
                reason=f"净值连续 {ma20_streak} 日站上 20 日线且 20 日线 5 日斜率拐平向上、未过热偏离，可动用现金池 10% 试探补仓{vol_note}",
            )

        missing = []
        if ma20_streak < 3:
            missing.append(f"连站 20 日线仅 {ma20_streak}/3 日")
        if not slope_ok:
            missing.append("20 日线 5 日斜率仍向下")
        return dict(
            state="LOSS",
            action="企稳观察 · 暂缓补",
            tone="hold",
            dcaTier=None,
            reason=f"净值暂在 20 日线上方，但{'且'.join(missing)}，防死猫跳暂不补仓",
        )

    # Empty position
    if up and above20 and ma20_streak >= 3 and slope_ok and dev_ok and not locked:
        return dict(
            state="EMPTY",
            action="建议买入",
            tone="buy",
            dcaTier="stable",
            reason="趋势多头、连续 3 日站稳 20 日线且均线走平向上、未过热偏离，可首次建仓",
        )
    if locked:
        return dict(state="EMPTY", action="观望不买", tone="wait", dcaTier=None, reason="刚完成赎回，处于等待期内暂不建仓")
    return dict(state="EMPTY", action="观望不买", tone="wait", dcaTier=None, reason="尚未满足多头企稳入场条件，继续观望")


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


def resolve_holding(code, full_rows, holdings_cfg, eval_date_str):
    entry = holdings_cfg.get("funds", {}).get(code) or {}
    as_of = holdings_cfg.get("asOf")
    latest_day, latest_nav, _ = full_rows[-1]
    lots = entry.get("lots")
    if not lots:
        base_amount = float(entry.get("amount", 0))
        if base_amount > 0:
            nav_by_day = {r[0]: r[1] for r in full_rows}
            ref_nav = nav_by_day.get(as_of) or latest_nav
            base_ret = float(entry.get("returnPct", 0))
            denom = 1 + base_ret / 100 if 1 + base_ret / 100 > 0.01 else 1.0
            lots = [dict(confirmDate="2026-11-01", shares=round(base_amount / ref_nav, 2), cost=round(base_amount / denom, 2))]
        else:
            lots = []

    metrics = analyze_lots(code, lots, latest_nav, eval_date_str)
    breakeven_pct = (
        round((metrics["cost"] / metrics["netValue"] - 1) * 100, 2)
        if metrics["netValue"] > 0 and metrics["cost"] > metrics["netValue"]
        else 0.0
    )
    # P0-2 + P1-1: replay armed & peakProfit over historical NAVs so they update automatically without manual saves
    armed, peak_profit, half_done = replay_arm(
        lots,
        full_rows,
        code,
        bool(entry.get("armed", False)),
        float(entry.get("peakProfit", 0.0)),
        bool(entry.get("halfDone", False)),
    )
    return dict(
        asOf=as_of or latest_day,
        lots=lots,
        armed=armed,
        peakProfit=peak_profit,
        halfDone=half_done,
        episode=entry.get("episode") or dict(id=0, buys=0, addDone=False, lastNav=0, lastBuyDay=""),
        breakevenPct=breakeven_pct,
        extraCash=round(float(entry.get("extraCash", 0)), 2),
        **metrics,
    )


def assign_cash_pool_plan(funds, cash_pool, pool_draws, ref_day):
    """Rank DCA candidates by signal tier & 20d strength with 30% daily cap, 50% 20-day rolling cap, and post-buy 30% concentration cap."""
    total_cost = sum(f["holding"]["cost"] for f in funds)
    # P1-5: 20-trading-day rolling draw cap <= 50% of window-start pool balance
    pos = bisect_right(opendate, ref_day)
    win_start_day = opendate[max(0, pos - 20)]
    used_20d = sum(float(d.get("amount", 0)) for d in (pool_draws or []) if str(d.get("day", "")) >= win_start_day)
    start_pool = cash_pool + used_20d
    rem_20d_amt = max(0.0, 0.50 * start_pool - used_20d)
    daily_rem_amt = min(0.30 * cash_pool, rem_20d_amt) if cash_pool > 0 else 0.0

    candidates = []
    for f in funds:
        tier = f["advice"].get("dcaTier")
        cost_share = (f["holding"]["cost"] / total_cost) if total_cost > 0 else 0.0
        f["allocation"] = dict(
            priority=None,
            costSharePct=round(cost_share * 100, 1),
            cappedByConcentration=cost_share >= 0.30 and tier is not None,
            suggestedPct=0.0,
            suggestedAmount=0.0,
            mom20Pct=f["mom20Pct"],
            used20dAmount=round(used_20d, 2),
            rem20dAmount=round(rem_20d_amt, 2),
        )
        if tier and cost_share < 0.30:
            candidates.append(f)

    candidates.sort(
        key=lambda x: (
            1 if x["advice"]["dcaTier"] == "strong" else 0,
            x["mom20Pct"],
            -x["holding"]["breakevenPct"],
        ),
        reverse=True,
    )

    daily_rem_pct = 30.0
    for rank, f in enumerate(candidates, 1):
        base_pct = 20.0 if f["advice"]["dcaTier"] == "strong" else 10.0
        if f["volatility"].get("regime") == "高波动":
            base_pct *= 0.5
        alloc_pct = min(base_pct, daily_rem_pct)
        if cash_pool > 0:
            cand_amt = min(cash_pool * alloc_pct / 100.0, daily_rem_amt)
            # P2: post-buy concentration cap <= 30%: (cost + x) / (total_cost + x) <= 0.30 => x <= (0.30*total_cost - cost) / 0.70
            max_conc_amt = max(0.0, (0.30 * total_cost - f["holding"]["cost"]) / 0.70) if total_cost > 0 else cand_amt
            cand_amt = min(cand_amt, max_conc_amt)
            if cand_amt < 10.0:
                if max_conc_amt < 10.0:
                    f["allocation"]["cappedByConcentration"] = True
                continue
            actual_pct = (cand_amt / cash_pool) * 100.0
            daily_rem_amt = max(0.0, daily_rem_amt - cand_amt)
            daily_rem_pct = max(0.0, daily_rem_pct - actual_pct)
            total_cost += cand_amt
            f["allocation"]["priority"] = rank
            f["allocation"]["suggestedPct"] = round(actual_pct, 1)
            f["allocation"]["suggestedAmount"] = round(cand_amt, 2)
        else:
            daily_rem_pct = max(0.0, daily_rem_pct - alloc_pct)
            f["allocation"]["priority"] = rank
            f["allocation"]["suggestedPct"] = round(alloc_pct, 1)
            f["allocation"]["suggestedAmount"] = 0.0


def analyze(code, rows, full_rows, holdings_cfg):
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
    holding = resolve_holding(code, full_rows, holdings_cfg, day)
    vol = compute_volatility(full_rows)
    ep_id, _ = compute_episode_state(series)
    latest_row = series[-1]
    ma20_5d = series[-6][2] if len(series) >= 6 else series[0][2]
    mom20 = round((series[-1][1] / series[-21][1] - 1) * 100, 2) if len(series) >= 21 else 0.0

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
    down_streak = 0
    for r in reversed(series[-5:]):
        if not (r[2] <= r[3]):
            break
        down_streak += 1

    advice = evaluate_action(
        nav=latest_row[1],
        ma20=latest_row[2],
        ma60=latest_row[3],
        ma20_5d_ago=ma20_5d,
        ma20_streak=ma20_streak,
        full_streak=full_streak,
        down_streak=down_streak,
        sigma20_pct=vol.get("sigma20"),
        vol_regime=vol.get("regime"),
        shares=holding["shares"],
        cost=holding["cost"],
        net_profit=holding["netProfit"],
        net_return_pct=holding["netReturnPct"],
        armed=holding["armed"],
        peak_profit=holding["peakProfit"],
        half_done=holding["halfDone"],
        episode_id=ep_id,
        saved_episode=holding["episode"],
        eval_day=day,
        free_shares=holding["freeShares"],
        fee05_shares=holding["fee05Shares"],
        fee15_shares=holding["fee15Shares"],
        fee15_unlock=holding["fee15UnlockDate"],
        extra_cash=holding["extraCash"],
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
        holding=holding,
        advice=advice,
        triggers=compute_triggers(series),
        longMA=long_ma,
        volatility=vol,
    )


if __name__ == "__main__":
    holdings_cfg = load_holdings()
    cash_pool = round(float(holdings_cfg.get("cashPool", 0)), 2)
    pool_draws = holdings_cfg.get("poolDraws") or []
    with ThreadPoolExecutor(max_workers=5) as pool:
        records = list(pool.map(download, FUNDS))
    funds = [analyze(code, rows, full_rows, holdings_cfg) for code, (rows, full_rows) in zip(FUNDS, records)]
    assign_cash_pool_plan(funds, cash_pool, pool_draws, funds[0]["forDay"])
    report = dict(
        generated=NOW.isoformat(timespec="seconds"),
        engine=xa.__version__,
        start=FIRST,
        cashPool=cash_pool,
        poolDraws=pool_draws,
        holdingsNote=holdings_cfg.get("note", ""),
        funds=funds,
    )
    dest = ROOT / "frontend/public/report.json"
    dest.parent.mkdir(exist_ok=True)
    dest.write_text(json.dumps(report, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf8")
    summary = ["## FundQuant · 三态风控与无割肉解套决策", "", "|基金|净值日|现值(元)|扣费净收益|状态|今日操作建议|", "|---|---|---|---|---|---|"]
    for f in funds:
        h = f["holding"]
        ret = f'{h["netReturnPct"]:+.2f}%' if h["netReturnPct"] is not None else "空仓"
        state = f["advice"]["action"] if f["forDay"] >= NOW.date().isoformat() else f'{f["advice"]["action"]}（已过15:00）'
        summary.append(f'|{f["name"]}|{f["latest"]}|{h["amount"]:.2f}|{ret}|{f["advice"]["state"]}|{state}|')
    print("\n".join(summary))
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf8") as log:
            print("\n".join(summary), file=log)
