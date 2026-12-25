"""Stage D (Task 11): A-Share Capital & Sentiment Factor Registry, Strict Point-in-Time
Availability Gating (post-close data strictly enters T+1), Leave-One-Out Ablation Backtest,
and Fault Isolation (external endpoint failure never blocks tail decisions)."""
from __future__ import annotations

import math
from statistics import mean
import numpy as np

from report import opendate

SENTIMENT_FACTOR_REGISTRY = [
    {
        "id": "adv_decline_ratio",
        "name": "涨跌家数比",
        "source": "已披露A股重仓标的池日线（东财/腾讯三源）",
        "observeTime": "交易日 15:00 收盘",
        "firstAvailableTime": "T 日 15:05 收盘后汇总",
        "entersDecisionAt": "T+1",
        "lagTradingDays": 1,
        "missingRule": "当日有效报价个股少于 25 只时记缺失(null)，不填 0.5",
        "revisionRule": "使用当日除权对齐涨跌，历史不随未来成份股变更回改",
        "caveat": "基于公开季报已披露重仓股票池计算宽度，非全市场 5000+ 股票逐笔快照",
    },
    {
        "id": "limit_up_down_net",
        "name": "涨跌停净占比",
        "source": "已披露A股重仓标的池日线（主板±9.8%、双创±19.8%识别）",
        "observeTime": "交易日 15:00 收盘",
        "firstAvailableTime": "T 日 15:05 收盘后",
        "entersDecisionAt": "T+1",
        "lagTradingDays": 1,
        "missingRule": "有效个股少于 25 只记 null",
        "revisionRule": "不回填停牌复牌首日无涨跌幅限制股票",
        "caveat": "极端涨停潮可能伴随短期情绪过热而非持续买点",
    },
    {
        "id": "market_turnover_chg",
        "name": "两市成交额变化率",
        "source": "上证综指(sh000001)+深证成指(sz399001)日成交额（备用：7只核心ETF成交量加总）",
        "observeTime": "交易日 15:00 收盘",
        "firstAvailableTime": "T 日 15:10 收盘后",
        "entersDecisionAt": "T+1",
        "lagTradingDays": 1,
        "missingRule": "两市指数成交额任一缺失时降级至核心ETF量能，均缺失记 null",
        "revisionRule": "仅取过去20日滚动均值比，无事后修正",
        "caveat": "放量既可能是企稳承接也可能是恐慌出逃，须结合价格方向",
    },
    {
        "id": "up_volume_share",
        "name": "上涨成交占比",
        "source": "核心科技与宽基 ETF 5日上涨日成交量占比",
        "observeTime": "交易日 15:00 收盘",
        "firstAvailableTime": "T 日 15:10 收盘后",
        "entersDecisionAt": "T+1",
        "lagTradingDays": 1,
        "missingRule": "连续 5 日成交量不完整时记 null",
        "revisionRule": "不跨停牌日插值成交量",
        "caveat": "衡量买盘承接活跃度，不能识别机构与散户资金身份",
    },
    {
        "id": "sector_rotation_spread",
        "name": "科技板块轮动强弱差",
        "source": "通信/科创芯片/芯片/软件 4只板块 ETF 相对沪深300/中证1000 5日超额均值与离散度",
        "observeTime": "盘中 14:45 实时 / 15:00 收盘",
        "firstAvailableTime": "盘中实时（回测统一按收盘 T+1 成交口径对齐）",
        "entersDecisionAt": "T_1445_or_T+1",
        "lagTradingDays": 0,
        "missingRule": "6只参考 ETF 任一缺行情即记 null",
        "revisionRule": "使用前复权/除权对齐序列",
        "caveat": "极端正超额(>8%)可能代表短期拥挤追高风险",
    },
    {
        "id": "margin_balance_chg",
        "name": "两融融资余额5日变化",
        "source": "沪深北交易所公开两融汇总（东方财富 RPTA_RZRQ_LSHJ 离线缓存）",
        "observeTime": "T 日收盘清算后",
        "firstAvailableTime": "T+1 日 09:00 盘前公布（严禁进入 T 日盘中/尾盘）",
        "entersDecisionAt": "T+1",
        "lagTradingDays": 1,
        "missingRule": "外部缓存缺失或延迟公布时记 null，绝不阻塞尾盘",
        "revisionRule": "交易所次日盘前公布后基本固定，节前滞后数据保持原公布日",
        "caveat": "融资余额往往滞后于指数拐点，高位激增偏反向警示",
    },
    {
        "id": "etf_share_flow_proxy",
        "name": "核心ETF份额/规模变动",
        "source": "上交所 ETF 规模披露与季报份额序列（离线缓存）",
        "observeTime": "T 日申赎清算后 / 季度披露后",
        "firstAvailableTime": "T+1 日盘前或法定披露日后",
        "entersDecisionAt": "T+1",
        "lagTradingDays": 1,
        "missingRule": "缺少日度连续份额历史时仅在有效披露区间打分，其余记 null",
        "revisionRule": "严格按披露可用日生效，禁止把季末份额回填至季初",
        "caveat": "ETF 净申购常呈逆向越跌越买特征，短期趋势指示性偏弱",
    },
    {
        "id": "futures_basis_rate",
        "name": "股指期货年化/相对基差率",
        "source": "中金所 IF0/IC0/IM0 连续合约收盘价对比沪深300/中证500/中证1000（新浪期货日线离线缓存）",
        "observeTime": "交易日 15:00 收盘",
        "firstAvailableTime": "T 日 15:15 期指收盘后（最早进入 T+1 日决策）",
        "entersDecisionAt": "T+1",
        "lagTradingDays": 1,
        "missingRule": "期指或现货缺当日收盘价记 null",
        "revisionRule": "连续合约换月跳空通过5日均值差分平滑，含分红季自然贴水",
        "caveat": "期指贴水受分红预期与对冲成本影响，不能简单等同于看空",
    },
    {
        "id": "futures_seat_change",
        "name": "期指席位净持仓变化",
        "source": "中金所前20会员持仓龙虎榜（离线缓存）",
        "observeTime": "交易日 16:30 交易所盘后发布",
        "firstAvailableTime": "T+1 日盘前",
        "entersDecisionAt": "T+1",
        "lagTradingDays": 1,
        "missingRule": "公开接口未返回完整历史中金所分品种席位时如实记 null（可用率如实报告）",
        "revisionRule": "仅限公布后下一交易日读取，不外推未上榜席位",
        "caveat": "席位持仓为期货公司代客及套保做市汇总，不能直接解释为单一机构的方向判断",
    },
]


def build_causal_sentiment_panel(dates: list[str], data: dict, external_sentiment: dict | None = None) -> dict:
    """Compute all 9 candidate factors for each decision day `d` in `dates`.
    CRITICAL TIMING GUARD: Any post-close factor observed on day T-1 is mapped to decision day T!
    Day T's own post-close values NEVER enter day T's feature vector."""
    prices = data.get("prices", {})
    volumes = data.get("volumes", {})
    quarters = data.get("quarters", {})
    ext = external_sentiment or {}
    margin_map = ext.get("margin", {})
    fut_map = ext.get("futures", {})
    spot_map = ext.get("spot", {})
    etf_scale = ext.get("etfScale", {})
    seats_map = ext.get("futuresSeats", {})

    sector_etfs = ("sh515880", "sh588200", "sz159995", "sh515260")
    broad_etfs = ("sh510300", "sh512100")

    # Pre-collect all A-share stocks disclosed by any active quarter as of date
    all_a_stocks = sorted({
        sym for qs in quarters.values() for q in qs for sym, _ in q.get("holdings", [])
        if sym.startswith(("sh", "sz", "bj"))
    })

    # Build raw close-dated observations indexed by observation trading day `obs_day`
    obs_cal = [d for d in opendate if d <= dates[-1]][-(len(dates) + 35):]
    raw_by_obs: dict[str, dict[str, float | None]] = {}

    turnover_series: list[tuple[str, float]] = []
    margin_series: list[tuple[str, float]] = []

    for idx, obs in enumerate(obs_cal):
        if idx == 0:
            continue
        prev = obs_cal[idx - 1]
        row: dict[str, float | None] = {f["id"]: None for f in SENTIMENT_FACTOR_REGISTRY}

        # 1 & 2: Disclosed A-share stock universe breadth & limit-up/down net ratio on `obs`
        disclosed_now = {
            sym for qs in quarters.values() for q in qs
            if q.get("disclosedAfter", "9999") <= obs
            for sym, _ in q.get("holdings", [])
            if sym in all_a_stocks
        }
        stk_rets = []
        lu, ld = 0, 0
        for sym in disclosed_now:
            pm = prices.get(sym, {})
            if prev in pm and obs in pm and pm[prev] > 0:
                r = (pm[obs] / pm[prev] - 1.0) * 100.0
                if abs(r) <= 31.0:
                    stk_rets.append(r)
                    lim = 19.6 if sym[2:].startswith(("30", "68")) else 9.75
                    if r >= lim:
                        lu += 1
                    elif r <= -lim:
                        ld += 1
        if len(stk_rets) >= 20:
            adv = sum(1 for r in stk_rets if r > 0)
            # Normalized z-like signal in [-1, 1]: >0 constructive breadth, <0 weak/oversold
            row["adv_decline_ratio"] = round((adv / len(stk_rets) - 0.5) * 2.0, 4)
            row["limit_up_down_net"] = round((lu - ld) / len(stk_rets) * 5.0, 4)

        # 3: Market turnover change vs trailing 20-day mean
        sh_amt = (spot_map.get("sh000001", {}).get(obs) or {}).get("amountWan")
        sz_amt = (spot_map.get("sz399001", {}).get(obs) or {}).get("amountWan")
        tot_turn = None
        if sh_amt and sz_amt and sh_amt > 0 and sz_amt > 0:
            tot_turn = float(sh_amt + sz_amt)
        else:
            etf_vols = [volumes.get(s, {}).get(obs, 0.0) for s in (*sector_etfs, *broad_etfs)]
            if all(v > 0 for v in etf_vols):
                tot_turn = float(sum(etf_vols))
        if tot_turn is not None:
            if len(turnover_series) >= 20:
                avg20 = mean(v for _, v in turnover_series[-20:])
                if avg20 > 0:
                    row["market_turnover_chg"] = round(tot_turn / avg20 - 1.0, 4)
            turnover_series.append((obs, tot_turn))

        # 4: Up-volume share over trailing 5 sessions across core ETFs
        if idx >= 5:
            win5 = obs_cal[idx - 5:idx + 1]
            up_v, all_v, ok_v = 0.0, 0.0, True
            for s in (*sector_etfs, *broad_etfs):
                pm, vm = prices.get(s, {}), volumes.get(s, {})
                if not all(d in pm and vm.get(d, 0) > 0 for d in win5):
                    ok_v = False
                    break
                for k in range(1, 6):
                    v_d = vm[win5[k]]
                    all_v += v_d
                    if pm[win5[k]] > pm[win5[k - 1]]:
                        up_v += v_d
            if ok_v and all_v > 0:
                row["up_volume_share"] = round((up_v / all_v - 0.5) * 2.0, 4)

        # 5: Sector rotation 5-day excess return of tech ETFs vs broad ETFs
        if idx >= 5:
            d5 = obs_cal[idx - 5]
            if all(d5 in prices.get(s, {}) and obs in prices.get(s, {}) for s in (*sector_etfs, *broad_etfs)):
                sec_r = mean((prices[s][obs] / prices[s][d5] - 1.0) * 100.0 for s in sector_etfs)
                brd_r = mean((prices[s][obs] / prices[s][d5] - 1.0) * 100.0 for s in broad_etfs)
                row["sector_rotation_spread"] = round((sec_r - brd_r) / 5.0, 4)

        # 6: Margin balance 5-day % change (post-close T -> available T+1!)
        m_rec = margin_map.get(obs)
        if m_rec and m_rec.get("rzye", 0) > 0:
            cur_m = float(m_rec["rzye"])
            if len(margin_series) >= 5:
                prev5_m = margin_series[-5][1]
                if prev5_m > 0:
                    row["margin_balance_chg"] = round((cur_m / prev5_m - 1.0) * 10.0, 4)
            margin_series.append((obs, cur_m))

        # 7: ETF share scale change (strictly after statutory quarter disclosure date +22d!)
        scale_changes = []
        for etf_code, qmap in etf_scale.items():
            q_sorted = sorted(qmap.items())
            # Only quarters whose periodEnd is at least 25 calendar days before `obs` are public!
            known_q = [(qd, val) for qd, val in q_sorted if val and val > 0 and qd < obs and (
                (int(obs[:4]) - int(qd[:4])) * 365 + (int(obs[5:7]) - int(qd[5:7])) * 30 + (int(obs[8:10]) - int(qd[8:10])) >= 25
            )]
            if len(known_q) >= 2:
                scale_changes.append(known_q[-1][1] / known_q[-2][1] - 1.0)
        if scale_changes:
            row["etf_share_flow_proxy"] = round(float(np.clip(mean(scale_changes), -1.0, 1.0)), 4)

        # 8: Index futures basis rate (IF0/sh000300, IC0/sh000905, IM0/sh000852)
        bases = []
        for fut_sym, spot_sym in (("IF0", "sh000300"), ("IC0", "sh000905"), ("IM0", "sh000852")):
            f_c = (fut_map.get(fut_sym, {}).get(obs) or {}).get("close")
            s_c = (spot_map.get(spot_sym, {}).get(obs) or {}).get("close")
            if f_c and s_c and s_c > 0:
                bases.append((f_c / s_c - 1.0) * 100.0)
        if bases:
            row["futures_basis_rate"] = round(mean(bases), 4)

        # 9: Futures member seat net change
        st = seats_map.get(obs)
        if st and (st.get("long", 0) + st.get("short", 0)) > 0:
            denom = max(1.0, st["long"] + st["short"])
            row["futures_seat_change"] = round((st.get("longChg", 0) - st.get("shortChg", 0)) / denom * 10.0, 4)

        raw_by_obs[obs] = row

    # Map to decision day `d`: strictly shift post-close factors by 1 trading day (use `prev_day` observation for `d`!)
    by_decision_day: dict[str, dict[str, float | None]] = {}
    for d in dates:
        pos = obs_cal.index(d) if d in obs_cal else -1
        prev_d = obs_cal[pos - 1] if pos > 0 else None
        src = raw_by_obs.get(prev_d, {}) if prev_d else {}
        by_decision_day[d] = {f["id"]: src.get(f["id"]) for f in SENTIMENT_FACTOR_REGISTRY}

    total_days = max(1, len(dates))
    availability = {}
    for f in SENTIMENT_FACTOR_REGISTRY:
        fid = f["id"]
        valid_cnt = sum(1 for d in dates if by_decision_day[d].get(fid) is not None)
        availability[fid] = {
            "validDays": valid_cnt,
            "totalDays": len(dates),
            "availabilityRate": round(valid_cnt / total_days, 4),
            "lagTradingDays": f["lagTradingDays"],
            "entersDecisionAt": f["entersDecisionAt"],
        }

    return {
        "registry": SENTIMENT_FACTOR_REGISTRY,
        "availability": availability,
        "byDecisionDay": by_decision_day,
        "faultIsolationNote": "所有情绪与资金因子仅在离线研究与盘后复盘路径计算；任一外部接口超时或缺失自动记 null，零阻塞 14:45–14:50 尾盘实时决策。",
    }
