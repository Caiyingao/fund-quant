<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import {
  ArrowUpRight,
  Download,
  ArrowUp,
  SlidersHorizontal,
  ShieldAlert,
  TrendingUp,
  Eye,
  Compass,
  Gauge,
  Calculator,
  AlertTriangle,
} from '@lucide/vue'
import { labels, modes, colors, price, pct, money, signedMoney, type Mode } from './report'
import type { DecisionRow, Market } from './conditions'
import FundChart from './FundChart.vue'

const props = defineProps<{
  row: DecisionRow
  market: Market
  expired: boolean
  start: string
}>()

defineEmits<{ edit: [] }>()

const fund = computed(() => props.row.fund)
const snapshot = computed(() => props.row.snapshot)
const compare = shallowRef(false)
const period = shallowRef(120)
const mode = shallowRef<Mode>('step')
const showLongMA = shallowRef(true)
const simAddAmount = ref('2000')
const orders = computed(() => fund.value.runs[mode.value].orders.slice().reverse())

const simAddResult = computed(() => {
  const add = Math.max(0, Number(simAddAmount.value) || 0)
  const h = props.row.holding
  if (!add || h.shares <= 0 || h.amount <= 0) return null
  const newAmount = h.amount + add
  const newCost = h.cost + add
  const newRet = (newAmount / newCost - 1) * 100
  const newBreakeven = newCost > newAmount ? (newCost / newAmount - 1) * 100 : 0
  const savedGain = Math.max(0, h.breakevenPct - newBreakeven)
  return { add, newAmount, newCost, newRet, newBreakeven, savedGain }
})

const chartKeys = computed(() => {
  if (compare.value) return modes.map((k, i) => ({ label: labels[k], color: colors[i] }))
  const base = [
    { label: '单位净值', color: colors[0] },
    { label: 'MA20 ' + price(props.row.fast), color: colors[1] },
    { label: 'MA60 ' + price(props.row.slow), color: colors[2] },
  ]
  if (showLongMA.value) {
    if (fund.value.longMA.ma100 !== null) base.push({ label: 'MA100 ' + price(fund.value.longMA.ma100), color: '#8a5a9e' })
    if (fund.value.longMA.ma250 !== null) base.push({ label: 'MA250 ' + price(fund.value.longMA.ma250), color: '#c45b4d' })
  }
  return base
})

function download() {
  const csv = [
    '净值日,模拟操作,成交净值,金额(元),份额',
    ...orders.value.map(o => [o.day, o.action, o.nav, o.cash, o.units].join(',')),
  ]
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob(['\ufeff' + csv.join('\r\n')], { type: 'text/csv;charset=utf-8' }))
  link.download = fund.value.code + '-' + labels[mode.value] + '.csv'
  link.click()
  URL.revokeObjectURL(link.href)
}
</script>

<template>
  <article>
    <section class="panel detail">
      <div class="heading">
        <small>{{ fund.code }} · {{ fund.latest }} 确认净值 · 适用交易日 {{ fund.forDay }}</small>
        <a class="return" href="#home"><ArrowUp :size="14" />返回列表</a>
      </div>
      <div class="title-bar">
        <h2>
          <a :href="'https://fund.eastmoney.com/' + fund.code + '.html'" target="_blank" rel="noopener">
            {{ fund.name }} <ArrowUpRight :size="17" />
          </a>
        </h2>
        <span v-if="fund.volatility?.annVol60" class="vol-pill" :class="{ high: fund.volatility.regime === '高波动' }">
          {{ fund.volatility.regime }} · 年化 {{ fund.volatility.annVol60 }}%
        </span>
      </div>

      <!-- Hero Decision Banner -->
      <section class="decision-card" :class="'card-' + row.tone">
        <div class="decision-top">
          <span class="decision-kicker">
            <ShieldAlert v-if="row.tone === 'sell' || row.tone === 'reduce'" :size="16" />
            <TrendingUp v-else-if="row.tone === 'buy' || row.tone === 'add'" :size="16" />
            <Eye v-else :size="16" />
            今日操作结论 · {{ row.sourceTag }}
          </span>
          <span v-if="row.isLiveDecision && snapshot?.asOf" class="decision-time">
            行情 {{ snapshot.asOf.slice(11, 19) }} · 有效至 {{ snapshot.expires?.slice(11, 19) }}
          </span>
          <span v-else class="decision-time">
            {{ expired ? '已过 15:00 仅复盘' : '15:00 前下单参考' }}
          </span>
        </div>

        <div class="decision-main">
          <strong class="decision-title">{{ row.action }}</strong>
          <span v-if="row.estMove !== null" class="live-move" :class="row.estMove >= 0 ? 'up' : 'down'">
            重仓+ETF 估算 {{ pct(row.estMove) }}
            <small v-if="snapshot?.band">（±{{ snapshot.band.toFixed(2) }}%）</small>
          </span>
        </div>

        <p class="decision-reason">{{ row.reason }}</p>
        <p v-if="row.allocation.priority !== null" class="alloc-note">
          资金池分配优先级 #{{ row.allocation.priority }}（按 20 日强弱 {{ pct(row.allocation.mom20Pct, 1) }} 排序，成本占比 {{ row.allocation.costSharePct }}%）· 建议动用现金池 <b>{{ row.allocation.suggestedPct }}%</b>
          <template v-if="row.allocation.suggestedAmount > 0">（约 <b>{{ money(row.allocation.suggestedAmount) }}</b>）</template>
        </p>
        <p v-else-if="row.allocation.cappedByConcentration" class="alloc-note">
          当前成本占比已达 {{ row.allocation.costSharePct }}%（≥ 30% 单只上限），本轮跳过补仓。
        </p>
        <p v-if="snapshot?.styleDrift && snapshot.driftNote" class="drift-warn">
          <AlertTriangle :size="14" />{{ snapshot.driftNote }}
        </p>
        <p v-if="!row.isLiveDecision && market.current && snapshot" class="decision-sub">
          盘中估算当前暂停：{{ snapshot.reason }}（下方企稳临界线可直接对照实时行情判断）。
        </p>
      </section>

      <!-- Real Holding Strip -->
      <section class="holding-box">
        <div class="holding-head">
          <span>{{ row.holdingLabel }}</span>
          <button class="inline-edit" @click="$emit('edit')">
            <SlidersHorizontal :size="13" />记定投 / 改持仓
          </button>
        </div>
        <div v-if="row.holding.shares > 0" class="holding-grid">
          <div>
            <span>当前现值</span>
            <b>{{ money(row.holding.amount) }}</b>
          </div>
          <div>
            <span>估算成本</span>
            <b>{{ money(row.holding.cost) }}</b>
          </div>
          <div>
            <span>累计盈亏</span>
            <b :class="row.holding.profit >= 0 ? 'up' : 'down'">
              {{ signedMoney(row.holding.profit) }}
              <small v-if="row.holding.returnPct !== null">{{ pct(row.holding.returnPct, 2) }}</small>
            </b>
          </div>
          <div>
            <span>{{ row.isLossMode ? '距回本还需涨' : row.state === 'ARMED' ? '峰值利润保护' : '距 +10% 武装线' }}</span>
            <b v-if="row.isLossMode" class="be-num">+{{ row.holding.breakevenPct.toFixed(1) }}%</b>
            <b v-else-if="row.state === 'ARMED'" class="up">{{ money(row.holding.peakProfit) }}</b>
            <b v-else class="be-num">待达 +10%</b>
          </div>
        </div>
        <p v-else class="empty-note">
          当前设置为空仓{{ row.holding.extraCash > 0 ? `，预留建仓资金 ${money(row.holding.extraCash)}` : '' }}。趋势转强站上 20 日线时将提示建仓。
        </p>
        <p class="fee-note">
          分批份额：免赎回费 <b>{{ row.holding.freeShares.toFixed(2) }}</b> 份 · 0.5%档 <b>{{ row.holding.fee05Shares.toFixed(2) }}</b> 份 · 1.5%档 <b>{{ row.holding.fee15Shares.toFixed(2) }}</b> 份{{ row.holding.fee15UnlockDate ? `（${row.holding.fee15UnlockDate} 满7天）` : '' }}。扣费后估算净值 {{ money(row.holding.netValue) }}（净利 {{ signedMoney(row.holding.netProfit) }}）。
        </p>
      </section>

      <!-- DCA Cost-Down Simulator (shown while in loss) -->
      <section v-if="row.isLossMode" class="sim-box">
        <div class="sim-head">
          <span><Calculator :size="15" />随机补仓降本测算（看看补多少钱能少涨多少回本）</span>
          <div class="sim-presets">
            <button v-for="amt in ['500', '1000', '2000', '5000']" :key="amt" :class="{ active: simAddAmount === amt }" @click="simAddAmount = amt">
              ¥{{ amt }}
            </button>
            <input v-model="simAddAmount" type="number" step="100" min="0" inputmode="decimal" aria-label="计划补仓金额" />
          </div>
        </div>
        <p v-if="simAddResult" class="sim-result">
          若补仓 <b>{{ money(simAddResult.add) }}</b>：收益率从 <b>{{ pct(row.holding.returnPct!, 1) }}</b> 摊薄至
          <b>{{ pct(simAddResult.newRet, 1) }}</b>，回本所需涨幅从
          <b>+{{ row.holding.breakevenPct.toFixed(1) }}%</b> 降至
          <b class="down">+{{ simAddResult.newBreakeven.toFixed(1) }}%</b>（少涨 <b>{{ simAddResult.savedGain.toFixed(1) }}</b> 个百分点）。
          <span class="sim-guard">
            {{ row.tone === 'buy' || row.tone === 'add' ? '✓ 当前已满足企稳补仓条件，可按计划执行。' : '⚠ 当前仍在 20 日线下方，建议先把这笔钱攒着，等站上 20 日线企稳再打入。' }}
          </span>
        </p>
      </section>

      <!-- Price & Key Moving Averages -->
      <div class="prices">
        <span>单位净值<b>{{ price(row.nav) }}</b><em :class="fund.change > 0 ? 'up' : 'down'">{{ pct(fund.change) }}</em></span>
        <span>20 日线<b>{{ price(row.fast) }}</b><em>{{ pct((row.nav / row.fast - 1) * 100, 1) }}</em></span>
        <span>60 日线<b>{{ price(row.slow) }}</b><em>{{ pct((row.nav / row.slow - 1) * 100, 1) }}</em></span>
      </div>

      <!-- Today Trigger Thresholds & Long-MA Reference -->
      <div class="cards-two">
        <div class="info-card">
          <div class="info-head"><Compass :size="15" />今日企稳 / 转强临界线（14:45 对照）</div>
          <ul>
            <li><b>企稳门槛（严格 AND）：</b>{{ row.ma20Hint }}，且需连站 ≥3 日 + MA20 五日斜率向上 + 偏离 ≤ 2σ20（{{ fund.volatility?.sigma20 ? (2 * fund.volatility.sigma20).toFixed(1) + '%' : '—' }}）</li>
            <li><b>中线趋势（20/60 线）：</b>{{ row.crossHint }}</li>
            <li><b>站上 20 日线进度：</b>已连续 {{ row.ma20Streak }} / 3 日 · 20 日涨幅 {{ pct(fund.mom20Pct ?? 0, 1) }}</li>
          </ul>
        </div>

        <div class="info-card">
          <div class="info-head">
            <Gauge :size="15" />长均线位置参考（对比支付宝定投视角）
          </div>
          <div class="long-ma-pills">
            <span class="pill" :class="'pill-' + row.longMaTone">{{ row.longMaLabel }}</span>
            <span class="pill pill-muted">历史净值 {{ fund.longMA.historyDays }} 天</span>
          </div>
          <ul>
            <li>
              <b>MA100（约半年）：</b>
              <template v-if="fund.longMA.ma100 !== null">{{ price(fund.longMA.ma100) }}（偏离 {{ pct(fund.longMA.dev100!, 1) }}）</template>
              <template v-else>数据不足 100 天</template>
            </li>
            <li>
              <b>MA250（年线）：</b>
              <template v-if="fund.longMA.ma250 !== null">{{ price(fund.longMA.ma250) }}（偏离 {{ pct(fund.longMA.dev250!, 1) }}）</template>
              <template v-else>数据不足 250 天</template>
            </li>
          </ul>
        </div>
      </div>

      <!-- Hybrid Proxy Diagnostics -->
      <details v-if="snapshot" class="metrics">
        <summary>
          盘中估算精度 · 拟合质量「{{ snapshot.quality }}」· 40 日 MAE {{ snapshot.closeMAE?.toFixed(3) ?? '—' }}% · 误差带 ±{{ snapshot.band?.toFixed(2) ?? '—' }}%
        </summary>
        <p>估算模型：<b>{{ snapshot.method ?? (snapshot.weighted ? '7 只 ETF 指数衰减加权' : '单跟踪 ETF 岭回归') }}</b>。</p>
        <p>
          近 {{ snapshot.valDays ?? 40 }} 日收盘平均绝对误差 {{ snapshot.closeMAE?.toFixed(3) ?? '—' }} 个百分点，近 20 日误差 {{ snapshot.recentMAE?.toFixed(3) ?? '—' }} 个百分点，保守扰动带 ±{{ snapshot.band?.toFixed(3) ?? '—' }} 个百分点（安全系数 k={{ snapshot.bandMultiplier ?? 1 }}）。
        </p>
        <p v-if="snapshot.tailMAE !== null">
          实测尾盘平均误差 {{ snapshot.tailMAE.toFixed(3) }} 个百分点（共 {{ snapshot.history.length }} 次）。
        </p>
        <p v-else>真实尾盘复盘样本尚未积累（交易日 14:45 首次有效快照后开始记录）。</p>
        <p v-if="snapshot.pending.length">待确认净值日：{{ snapshot.pending.join('、') }}</p>
        <p v-for="point in snapshot.history.slice().reverse()" :key="point.day">
          {{ point.day }}　实测尾盘误差 {{ point.error.toFixed(3) }} 个百分点
        </p>
      </details>
    </section>

    <!-- Chart -->
    <section class="panel detail chart">
      <div class="toolbar">
        <div class="tabs">
          <button :class="{ active: !compare }" @click="compare = false">净值与均线</button>
          <button :class="{ active: compare }" @click="compare = true">策略收益对比</button>
        </div>
        <div class="ranges">
          <button v-if="!compare" class="toggle-long" :class="{ active: showLongMA }" @click="showLongMA = !showLongMA">
            MA100/250
          </button>
          <button v-for="n in [30, 60, 120, 0]" :key="n" :class="{ active: period === n }" @click="period = n">
            {{ n ? n + '日' : '全部' }}
          </button>
        </div>
      </div>
      <div class="keys">
        <span v-for="item in chartKeys" :key="item.label">
          <i :style="{ background: item.color }" />{{ item.label }}
        </span>
      </div>
      <FundChart :fund="fund" :compare="compare" :period="period" :show-long-m-a="showLongMA" />
      <div class="caption">
        {{ compare ? '策略曲线以 1 万元独立模拟为基准，与上方你的真实持仓分开计算。' : '实线为净值与 MA20，虚线为 MA60，点线为 MA100 / MA250 长期位置参考。' }}
      </div>
    </section>

    <!-- Strategy Benchmark Backtest -->
    <section class="panel stats">
      <div class="heading">
        <h3>策略基准回测（独立模拟 1 万元）</h3>
        <span>{{ start }} — {{ fund.latest }}</span>
      </div>
      <table>
        <thead>
          <tr><th>策略</th><th>累计收益</th><th>最大回撤</th><th>交易数</th></tr>
        </thead>
        <tbody>
          <tr v-for="(m, i) in modes" :key="m">
            <td><i :style="{ background: colors[i] }" />{{ labels[m] }}</td>
            <td :class="fund.runs[m].gain > 0 ? 'up' : 'down'">{{ pct(fund.runs[m].gain) }}</td>
            <td>{{ pct(fund.runs[m].drawdown) }}</td>
            <td>{{ fund.runs[m].orders.length }}</td>
          </tr>
        </tbody>
      </table>
      <div class="heading ledger">
        <h3>模拟交易明细</h3>
        <select v-model="mode" aria-label="交易策略">
          <option v-for="m in modes" :key="m" :value="m">{{ labels[m] }}</option>
        </select>
        <button class="icon" title="导出 CSV" aria-label="导出交易 CSV" @click="download">
          <Download :size="16" />
        </button>
      </div>
      <table>
        <thead>
          <tr><th>成交净值日</th><th>动作</th><th>净值</th><th>金额 / 元</th></tr>
        </thead>
        <tbody>
          <tr v-for="o in orders" :key="o.day + o.action">
            <td>{{ o.day }}</td>
            <td>{{ o.action }}</td>
            <td>{{ price(o.nav) }}</td>
            <td>{{ o.cash.toFixed(2) }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="!orders.length" class="empty-note">该区间没有模拟交易。</p>
    </section>
  </article>
</template>
