<script setup lang="ts">
import { computed } from 'vue'
import { Clock3, SlidersHorizontal } from '@lucide/vue'
import { money, pct, signedMoney } from './report'
import type { DecisionRow, Market } from './conditions'

const props = defineProps<{
  rows: DecisionRow[]
  market: Market
  connected: boolean
}>()

defineEmits<{ edit: [] }>()

const summary = computed(() => {
  const rows = props.rows
  const dates = new Set(rows.map(r => r.fund.latest))
  const date = dates.size === 1 ? rows[0].fund.latest.slice(5).replace('-', '/') : '分日'
  const totalAmount = rows.reduce((s, r) => s + r.holding.amount, 0)
  const totalCost = rows.reduce((s, r) => s + r.holding.cost, 0)
  const totalProfit = totalAmount - totalCost
  const totalRet = totalCost > 0 ? (totalAmount / totalCost - 1) * 100 : null
  const estDayProfit = rows.some(r => r.estDayProfit !== null)
    ? rows.reduce((s, r) => s + (r.estDayProfit ?? 0), 0)
    : null

  const buyCount = rows.filter(r => r.tone === 'buy' || r.tone === 'add').length
  const waitCount = rows.filter(r => r.tone === 'wait' || r.tone === 'hold').length
  const takeProfitCount = rows.filter(r => r.tone === 'sell' || r.tone === 'reduce').length
  const checkCount = rows.filter(r => r.tone === 'pause').length

  const headline = checkCount
    ? `${checkCount} 只处于临界，需人工核对`
    : takeProfitCount
      ? `${takeProfitCount} 只触发盈利保护止盈`
      : buyCount
        ? `${buyCount} 只已企稳，可补仓拉低成本`
        : '全部未企稳 · 躺平拿住严禁补仓'

  return { date, totalAmount, totalCost, totalProfit, totalRet, estDayProfit, buyCount, waitCount, takeProfitCount, headline }
})

const timing = computed(() => {
  const { live, status, current } = props.market
  if (live.length) {
    const end = live.map(r => r.expires!).sort()[0]
    return `${live.length} 只估算有效 · 最早 ${end.slice(11, 19)} 到期`
  }
  if (current) return '点开单只基金查看暂停原因与临界值'
  if (status === '尾盘') return '14:45 尾盘报告更新前先看净值与企稳线'
  if (status === '读取失败') return '请点击右上角刷新重试'
  return '交易日 14:45 尾盘自动更新重仓+ETF 估算'
})
</script>

<template>
  <section class="summary" aria-label="持仓与今日操作概览">
    <svg viewBox="0 0 360 200" preserveAspectRatio="none" aria-hidden="true">
      <path v-for="n in 22" :key="n" :d="'M90 230 C235 ' + (210 - n * 5) + ' 265 ' + (270 - n * 9) + ' 385 ' + (12 - n * 3)" />
    </svg>
    <div class="meta">
      <span>{{ market.hasActive ? market.status + '决策 · 重仓+ETF 估算' : summary.date + ' 净值 · 绝不割肉模式' }}</span>
      <button class="edit-btn" @click="$emit('edit')">
        <SlidersHorizontal :size="13" />
        {{ connected ? '编辑持仓 · 已直连' : '编辑持仓' }}
      </button>
    </div>

    <h1>{{ summary.headline }}</h1>

    <div class="asset-bar">
      <div class="asset-main">
        <span class="asset-label">当前持仓市值</span>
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
      盘中重仓+ETF 估算今日变动：<b :class="summary.estDayProfit >= 0 ? 'mint' : 'peach'">{{ signedMoney(summary.estDayProfit) }}</b>
    </p>

    <div class="totals">
      <div><b :class="{ mint: summary.buyCount }">{{ summary.buyCount }}</b> 只<span>企稳可补 / 买</span></div>
      <div><b>{{ summary.waitCount }}</b> 只<span>躺平禁补 / 持有</span></div>
      <div><b :class="{ peach: summary.takeProfitCount }">{{ summary.takeProfitCount }}</b> 只<span>盈利止盈保护</span></div>
    </div>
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
  padding: 18px 20px 18px;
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
  margin: 10px 0 12px;
  font-weight: 650;
  line-height: 1.28;
  font-size: clamp(19px, 4.8vw, 23px);
  letter-spacing: -.3px;
}
.asset-bar {
  justify-content: space-between;
  gap: 12px;
  padding: 11px 13px;
  border-radius: 12px;
  background: #0726214d;
  border: 1px solid #ffffff1c;
  margin-bottom: 12px;
}
.asset-label { display: block; font-size: 11px; color: #b7dcd0; }
.asset-main strong { font: 650 20px/1.25 'Avenir Next', sans-serif; color: #ffffff; }
.asset-sub { text-align: right; }
.asset-sub b { font: 600 15px/1.25 'Avenir Next', sans-serif; }
.asset-sub small { margin-left: 4px; font-size: 12px; opacity: .92; }
.est-day { font-size: 12px; color: #d3eee3; margin: -4px 0 10px; }
.totals { font-size: 12px; color: #cee6dd; padding-top: 2px; }
.totals div { flex: 1; }
.totals div + div { border-left: 1px solid #ffffff2e; padding-left: 5%; }
.totals b { font: 600 26px/1.05 'Avenir Next', sans-serif; color: white; }
.mint { color: #9cf5b0; }
.peach { color: #ffd089; }
.totals span { display: block; margin-top: 3px; font-size: 11.5px; }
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
@media (max-width: 480px) {
  .summary { padding: 15px 15px 16px; }
  .asset-main strong { font-size: 18px; }
  .totals b { font-size: 24px; }
  .timing { padding: 10px 13px; }
}
</style>
