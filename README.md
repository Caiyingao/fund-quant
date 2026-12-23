# FundQuant · experimental

[打开场外基金观察台](https://caiyingao.github.io/fund-quant/) · [持仓编辑](https://caiyingao.github.io/fund-quant/#holdings) · [最新数据](https://caiyingao.github.io/fund-quant/report.json) · [云端运行记录](https://github.com/Caiyingao/fund-quant/actions/workflows/publish.yml)

Vue 3 与 ECharts 展示五只场外 C 类基金的实盘每日操作建议（统一归为 **加仓 / 不动 / 减仓 / 待定** 四类）、四项实时指标卡、复权均线走势与盘中重仓融合估算。GitHub Actions 运行 Python 3.11 和 xalpha 0.13.0，生成静态 JSON 并发布至 Pages。无需常驻服务器，无自动下单。

## 实盘决策逻辑（三态滞回风控 · 绝不带亏卖出）

默认持仓与现金池位于 [backend/holdings.json](backend/holdings.json)（单一数据源；前端「持仓编辑」配置最小权限 GitHub Token 后可直接写入并自动触发 Actions 同步，支持随机定投记账与支付宝校准）。

- **LOSS 亏损解套期（扣费净收益 < 0%，绝不割肉）**：
  - 严格企稳条件：`净值 > MA20` **且** 连续 ≥ 3 日 **且** `MA20` 5 日斜率向上 **且** 偏离 ≤ `2σ20` → **加仓**（现金池 10%，高波动减半）；`MA20 > MA60` 且连站 5 日 → **积极加仓**（20%）。
  - 每轮站上周期最多补 1+1 次，单基两次企稳补仓至少间隔 10 个交易日；单日合计 ≤ 30% 现金池，近 20 个交易日累计 ≤ 50% 现金池，单只补后成本占比 ≤ 30%，按 20 日强弱排序。
- **PENDING 回本观察期（0% ≤ 扣费净收益 < +10%）**：不卖也不折腾，防回本线附近抖动。
- **ARMED 利润保护期（扣费净收益 ≥ +10% 自动武装，按净值历史自动回放峰值利润；若跌破 0 自动解除武装回到 LOSS）**：
  - 所有卖出强制要求**扣费净利润 ≥ +3% × 成本**，按加权平均成本分摊，且未满 7 天（1.5% 档）份额当天不卖：
  - 扣费净利回落至 `+3% ~ +6%` 且跌破 MA20 → **减仓（保本清仓）**；
  - 峰值利润 ≥ 20% 成本且回吐至 ≤ 50% 峰值 → **减仓（止盈一半）**；
  - `MA20 ≤ MA60` 连续 2 日 → **减仓（趋势转弱清仓）**。

## 盘中估算与 40 日防前视验证

- 2 只指数基金（`020900`、`017470`）使用单跟踪 ETF 60 日等权岭回归。
- 3 只主动混合基金拉取近两年东方财富季报前十大重仓股及权重（含港股 `hk06869`/`hk01888`），按法定公布日严格做时点对齐（防前视偏差；新季报公布后验证样本不足 20 日自动禁用融合），与 7 只科技宽基 ETF 做**融合指数衰减加权岭回归**（半衰期 25 天，三源历史日线自动兜底），并监测风格漂移。
- 保守扰动带 `band = max(0.3, P90_40, P90_20, P90_tail) × k`（港股收盘错配、风格漂移或季报超 60 个交易日乘以 `1.3`），上下扰动翻转结论时输出 **待定**。
- 所有均线（`MA20 / MA60 / MA100 / MA250`）均基于分红复权净值计算。

## 本地复现

需要 Python 3.11、Node 24 和 npm。在仓库根目录执行：

```sh
python3.11 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
.venv/bin/python backend/report.py
.venv/bin/python backend/intraday.py
cd frontend
npm ci
npm run build
npm run preview
```
