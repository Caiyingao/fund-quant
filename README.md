# FundQuant · experimental

[打开场外基金观察台](https://caiyingao.github.io/fund-quant/) · [最新数据](https://caiyingao.github.io/fund-quant/report.json) · [云端运行记录](https://github.com/Caiyingao/fund-quant/actions/workflows/publish.yml)

Vue 3 与 ECharts 展示五只公开基金的净值、模拟信号、策略曲线与交易记录。GitHub Actions 运行 Python 3.11 和 xalpha 0.13.0，生成静态 JSON 并发布至 Pages。无需常驻服务器。没有真实账户接入、交易授权或个人仓位数据。

## 运行时间

北京时间周一至周五 08:17、13:47、22:17 触发。也可在 Actions 中选择 Run workflow。GitHub 定时调度可能延迟。页面每五分钟检查新报告。数据过期时只供复盘。抓取、交易日历或构建失败会保留上次成功部署。页面本身不主动发送消息。

## 模型

数据来自[天天基金](https://fund.eastmoney.com/)公开单位净值。2025-10-31 起预热（财通自首个连续净值日 2025-11-06 起），2026-02-02 起每只基金独立模拟 10000 元。以交易日收盘后披露的净值计算下个交易日信号，下个交易日单位净值模拟成交，不用未公布的估值。信号以 xalpha 内置交易日历为准，请核实实际开放状态。

- 分批趋势。20 日均线高于 60 日均线且净值在 20 日均线上方时投入半数。已有一档且上述条件连续满足 5 个净值日时投入余款。20 日均线不高于 60 日均线时退出。
- 双均线。20 日均线高于 60 日均线时全额模拟，反之退出。
- 买入持有。起始日全额模拟买入，此后不动。

赎回后第 3 个交易日起可再入。假设 T+1 确认、零申购费、不计现金利息，按每笔持有期估算赎回费用。未满 7 天按 1.5%，财通、南方、广发满 7 天未满 30 天按 0.5%，其余按零。费率变更、分红、折算、暂停申赎和限购需人工核对；发现分红或净值缺失时停止更新。历史收益和最大回撤反映模拟路径，不能据此推断未来收益。

## 本地复现

需要 Python 3.11、Node 24 和 npm。在仓库根目录执行

```sh
python3.11 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
.venv/bin/python backend/report.py
cd frontend
npm ci
npm run build
npm run preview
```

在浏览器打开终端显示的地址。切勿提交个人交易文件、凭证或持仓截图。
