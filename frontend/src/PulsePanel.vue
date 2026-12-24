<script setup lang="ts">
import { computed } from 'vue'
import { Clock3, SlidersHorizontal } from '@lucide/vue'
import { money, pct, signedMoney } from './report'
import type { DecisionRow, Market } from './conditions'

const props = defineProps<{
  rows: DecisionRow[]
  market: Market
  cashPool: number
  connected: boolean
}>()

defineEmits<{ edit: [] }>()

const summary = computed(() => {
  const rows = props.rows
  const dates = new Set(rows.map(r => r.fund.latest))
  const date = dates.size === 1 ? rows[0].fund.latest : '各基金最新'
  const referenceTotal = rows.reduce((sum, row) => sum + row.fund.referenceValue, 0)
  const totalAmount = rows.reduce((s, r) => s + r.holding.amount, 0)
  const totalCost = rows.reduce((s, r) => s + r.holding.cost, 0)
  const totalProfit = totalAmount - totalCost
  const totalRet = totalCost > 0 ? (totalAmount / totalCost - 1) * 100 : null
  const estDayProfit = rows.some(r => r.holding.shares > 0) && rows.every(r => !r.holding.shares || r.estDayProfit !== null)
    ? rows.reduce((s, r) => s + (r.estDayProfit ?? 0), 0)
    : null

  const buyRows = rows.filter(r => r.verdict === 'buy')
  const sellRows = rows.filter(r => r.verdict === 'sell')
  const pendingRows = rows.filter(r => r.verdict === 'pending')
  const holdCount = rows.filter(r => r.verdict === 'hold').length
  const totalBuyAmt = buyRows.reduce((s, r) => s + r.allocation.suggestedAmount, 0)
  const totalSellShares = sellRows.reduce((s, r) => s + r.sellSharesNow, 0)

  const parts: string[] = []
  if (sellRows.length) parts.push(`${sellRows.length} 只减仓`)
  if (buyRows.length) parts.push(`${buyRows.length} 只加仓`)
  if (pendingRows.length) parts.push(`${pendingRows.length} 只待定`)

  const core = parts.length ? parts.join(' · ') : '全部不动'
  const st = props.market.status
  const suffix = st === '已收盘' ? '（已过 15:00）' : st === '休市' ? '（今日休市）' : st === '尾盘' ? '（以快照截止时间为准）' : ''
  const headline = !props.connected ? money(referenceTotal) : `今天：${core}${suffix}`

  const nextLook = !props.connected ? '按 ' + rows[0].fund.referenceDate + ' 的市值折算固定份额，未计入盘中估算。' : st === '已收盘'
    ? '明天 14:45 看尾盘估算'
    : st === '休市'
      ? '下个交易日 14:45 看尾盘估算'
      : st === '尾盘'
        ? (props.market.live.length ? '仅在各基金快照有效期内参考' : '等待 14:45 尾盘刷新')
        : '今天 14:45 看尾盘估算再决定'

  return {
    date,
    totalAmount,
    totalProfit,
    totalRet,
    estDayProfit,
    buyCount: buyRows.length,
    sellCount: sellRows.length,
    pendingCount: pendingRows.length,
    holdCount,
    totalBuyAmt,
    totalSellShares,
    headline,
    nextLook,
  }
})

const timing = computed(() => {
  const { live, status, current } = props.market
  if (live.length) {
    const end = live.map(r => r.expires!).sort()[0]
    return `${live.length} 只估算有效 · 最早 ${end.slice(11, 19)} 到期`
  }
  if (current) return '点开单只查看原因与临界线'
  if (!props.connected) return '市值仅随正式净值更新'
  return summary.value.nextLook
})
</script>

<template>
  <section class="summary" aria-label="今日一句话结论与持仓概览">
    <svg viewBox="0 0 360 200" preserveAspectRatio="none" aria-hidden="true">
      <path v-for="n in 22" :key="n" :d="'M90 230 C235 ' + (210 - n * 5) + ' 265 ' + (270 - n * 9) + ' 385 ' + (12 - n * 3)" />
    </svg>
    <div class="meta">
      <span>{{ connected ? '本机持仓' : '基准总市值' }} · {{ summary.date }} 净值</span>
      <button class="edit-btn" @click="$emit('edit')">
        <SlidersHorizontal :size="13" />
        {{ connected ? '编辑持仓' : '导入持仓' }}
      </button>
    </div>

    <h1 :class="{ reference: !connected }">{{ summary.headline }}</h1>
    <p class="next-look">{{ summary.nextLook }}</p>

    <div v-if="connected" class="totals">
      <div>
        <b :class="{ mint: summary.buyCount }">{{ summary.buyCount }}</b> 只
        <span>加仓 · {{ cashPool > 0 ? money(summary.totalBuyAmt) : '暂无预算' }}</span>
      </div>
      <div>
        <b>{{ summary.holdCount + summary.pendingCount }}</b> 只
        <span>不动{{ summary.pendingCount ? `（含${summary.pendingCount}只待定）` : '' }}</span>
      </div>
      <div>
        <b :class="{ peach: summary.sellCount }">{{ summary.sellCount }}</b> 只
        <span>减仓{{ summary.totalSellShares > 0 ? ` · ${summary.totalSellShares.toFixed(2)}份` : '' }}</span>
      </div>
    </div>

    <div v-if="connected" class="asset-bar">
      <div class="asset-main">
        <span class="asset-label">本机市值 / 现金池 {{ money(cashPool) }}</span>
        <strong>{{ money(summary.totalAmount) }}</strong>
      </div>
      <div class="asset-sub">
        <span class="asset-label">估算累计盈亏</span>
        <b :class="summary.totalProfit >= 0 ? 'mint' : 'peach'">
          {{ signedMoney(summary.totalProfit) }}
          <small v-if="summary.totalRet !== null">{{ pct(summary.totalRet, 1) }}</small>
        </b>
      </div>
    </div>

    <p v-if="summary.estDayProfit !== null" class="est-day">
      盘中估算今日变动：<b :class="summary.estDayProfit >= 0 ? 'mint' : 'peach'">{{ signedMoney(summary.estDayProfit) }}</b>
    </p>
  </section>

  <div class="timing" :class="{ live: market.live.length }">
    <Clock3 :size="15" />
    <b>{{ market.status }}</b>
    <span>{{ timing }}</span>
  </div>
</template>

<style scoped>
.summary {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  padding: 18px 20px 16px;
  color: #f8fffd;
  background: linear-gradient(125deg, #0d3a33 8%, #105548 80%, #176f5a);
}
.summary svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: -1;
  fill: none;
  stroke: #a0eac6;
  stroke-width: .7;
  opacity: .18;
}
.meta, .totals, .timing, .asset-bar { display: flex; align-items: center; }
.meta { justify-content: space-between; gap: 8px; font-size: 12px; color: #cde6dd; }
.edit-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 550;
  color: #f3fff9;
  background: #ffffff1f;
  border: 1px solid #ffffff30;
}
.edit-btn:hover { background: #ffffff30; }
h1 {
  margin: 10px 0 3px;
  font-weight: 680;
  line-height: 1.28;
  font-size: clamp(20px, 5vw, 23px);
  letter-spacing: -.3px;
}
h1.reference { font-size: 32px; font-variant-numeric: tabular-nums; letter-spacing: -.7px; }
h1.reference + .next-look { margin-bottom: 0; }
.next-look {
  font-size: 12.5px;
  color: #bce4d6;
  margin-bottom: 14px;
}
.totals { font-size: 12px; color: #cee6dd; margin-bottom: 13px; }
.totals div { flex: 1; }
.totals div + div { border-left: 1px solid #ffffff2e; padding-left: 5%; }
.totals b { font: 650 26px/1.05 'Avenir Next', sans-serif; color: white; }
.mint { color: #9cf5b0; }
.peach { color: #ffd089; }
.totals span { display: block; margin-top: 3px; font-size: 11.5px; }
.asset-bar {
  justify-content: space-between;
  gap: 12px;
  padding: 10px 13px;
  border-radius: 12px;
  background: #0726214d;
  border: 1px solid #ffffff1c;
}
.asset-label { display: block; font-size: 11px; color: #b7dcd0; }
.asset-main strong { font: 650 18.5px/1.25 'Avenir Next', sans-serif; color: #ffffff; }
.asset-sub { text-align: right; }
.asset-sub b { font: 600 14.5px/1.25 'Avenir Next', sans-serif; }
.asset-sub small { margin-left: 4px; font-size: 12px; opacity: .92; }
.est-day { font-size: 12px; color: #d3eee3; margin-top: 8px; }
.timing {
  flex-wrap: wrap;
  gap: 6px;
  padding: 11px 18px;
  color: #48665d;
  font-size: 12px;
  background: #edf5f0;
  border-bottom: 1px solid #e0eae4;
}
.timing b { font-weight: 620; color: #19473d; }
.timing span { margin-left: auto; }
.live { color: #075548; background: #dbf6e3; }
@media (max-width: 520px) {
  .summary { padding: 12px 14px 12px; }
  h1 { margin: 7px 0 2px; font-size: 18px; }
  .next-look { font-size: 11.5px; margin-bottom: 10px; }
  .totals { margin-bottom: 10px; }
  .totals b { font-size: 21px; }
  .totals span { font-size: 11px; margin-top: 2px; }
  .asset-bar { padding: 8px 11px; }
  .asset-main strong { font-size: 16.5px; }
  .asset-sub b { font-size: 13.5px; }
  .timing { padding: 8px 13px; font-size: 11.5px; }
}
</style>
