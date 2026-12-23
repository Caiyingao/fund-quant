# FundQuant · experimental

[打开场外基金观察台](https://caiyingao.github.io/fund-quant/) · [最新数据](https://caiyingao.github.io/fund-quant/report.json) · [云端运行记录](https://github.com/Caiyingao/fund-quant/actions/workflows/publish.yml)

Vue 3 与 ECharts 展示五只公开基金的真实持仓今日买卖决策、临界触发线、MA100/MA250 长期位置参考、策略曲线与模拟交易记录。GitHub Actions 运行 Python 3.11 和 xalpha 0.13.0，生成静态 JSON 并发布至 Pages。无需常驻服务器，无自动下单。

## 持仓接管与今日操作逻辑（绝不割肉 + 盈利后自动保护）

默认持仓位于 [backend/holdings.json](backend/holdings.json)（单一数据源，前端「持仓编辑」配置最小权限 GitHub Token 后可直接写入并触发 Actions 同步）。

- **亏损状态（现值 < 成本，绝不割肉）**：净值低于 MA20 → `躺平持有 · 严禁补仓`（随机定投先攒现金）；净值站上 MA20 且 MA20 拐平或连站 3 日 → `企稳可补仓`；MA20 > MA60 且连站 5 日 → `趋势转强 · 积极补仓`。页面内置「距回本还需涨」与「随机补仓降本测算」。
- **盈利状态（回本转盈后自动开启利润保护）**：趋势多头 → `继续持有`；从盈利期高点回撤 ≥ 15% → `盈利回撤 · 止盈一半`；MA20 ≤ MA60 → `趋势转弱 · 落袋清仓`。
- **空仓状态**：MA20 > MA60 且净值 > MA20 → `建议买入`；其余 → `观望不买`。

## 盘中估算与 40 日验证

- 2 只指数基金（`020900`、`017470`）使用单跟踪 ETF 60 日岭回归。
- 3 只主动混合基金自动拉取东方财富最新季报前十大重仓股及权重（含港股）与 7 只科技宽基 ETF 做**融合指数衰减加权岭回归**（半衰期 25 天，三源历史日线自动兜底），并监控近 15 日与前期残差检测风格漂移。
- 采用近 40 个交易日样本外向前验证（同时监控近 20 日防近期失真），P90 误差带上下扰动翻转结论时标记为「临界核对」。

## 基准回测模型

数据来自[天天基金](https://fund.eastmoney.com/)公开单位净值。2025-10-31 起预热（财通自首个连续净值日 2025-11-06 起），2026-02-02 起每只基金独立模拟 10000 元（与真实持仓分开展示），对比「分批趋势」「双均线」「买入持有」。按 T+1 确认估算分档赎回费（未满 7 天 1.5%，财通、南方、广发 7–30 天 0.5%，其余为 0）。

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
