<script setup lang="ts">
import { computed } from 'vue'
import { Clock3, SlidersHorizontal } from '@lucide/vue'
import { money, pct, signedMoney, type Pulse } from './report'
import type { DecisionRow, Market } from './conditions'

const props = defineProps<{
  rows: DecisionRow[]
  market: Market
  cashPool: number
  pulse?: Pulse
  cachedNavs?: string[]
}>()

defineEmits<{ edit: [] }>()

const summary = computed(() => {
  const rows = props.rows
  const dates = new Set(rows.map(r => r.fund.latest))
  const date = dates.size === 1 ? rows[0].fund.latest : '各基金最新'
  const totalAmount = rows.reduce((s, r) => s + r.holding.amount, 0)
  const totalCost = rows.reduce((s, r) => s + r.holding.cost, 0)
  const totalProfit = totalAmount - totalCost
  const totalRet = totalCost > 0 ? (totalAmount / totalCost - 1) * 100 : null
  const invested = rows.filter(r => r.holding.shares > 0)
  const marked = invested.filter(r => r.dayView)
  const complete = invested.length > 0 && marked.length === invested.length
  const estDayProfit = complete ? marked.reduce((s, r) => s + r.dayView!.profit, 0) : null
  const markedAmount = marked.reduce((s, r) => s + r.dayView!.amount, 0)
  const closed = marked.some(r => r.dayView?.source === '收盘估算')
  const estimated = marked.some(r => r.dayView?.source !== '正式净值')

  const buyRows = rows.filter(r => r.verdict === 'buy')
  const sellRows = rows.filter(r => r.verdict === 'sell')
  const references = rows.filter(r => r.guide)
  const onlyReference = references.length === rows.length
  const watchBuy = references.filter(r => r.guide?.label === '关注加仓').length
  const watchSell = references.filter(r => r.guide?.label === '关注减仓').length
  const allHold = rows.every(r => r.guide?.label === '持有观察')
  const holdCount = rows.filter(r => r.verdict === 'hold').length
  const totalBuyAmt = buyRows.reduce((s, r) => s + r.allocation.suggestedAmount, 0)
  const actions = [...sellRows, ...buyRows.sort((a, b) => (a.allocation.priority ?? 99) - (b.allocation.priority ?? 99))]

  const parts: string[] = []
  if (sellRows.length) parts.push(`${sellRows.length} 只减仓`)
  if (buyRows.length) parts.push(`${buyRows.length} 只加仓`)
  if (references.length) parts.push(`${references.length} 只仅参考`)

  const core = parts.length ? parts.join(' · ') : '全部不动'
  const st = props.market.status
  const suffix = st === '已收盘' ? '（已过 15:00）' : st === '休市' ? '（今日休市）' : st === '尾盘' ? '（以快照截止时间为准）' : ''
  const headline = onlyReference
    ? allHold ? `${rows.length} 只持有观察，暂不加减仓` : '持仓建议 · 下一步看什么'
    : `今天：${core}${suffix}`
  const nextLook = onlyReference
    ? st === '读取失败' ? '刷新失败，以下按上次正式净值参考'
    : st === '午休' ? '午休期间仅供参考，13:00 后刷新再看'
    : closed ? '今日涨跌按收盘行情估算，持仓建议仍按正式净值'
    : st === '已收盘' && date !== props.market.day ? '参考最近净值，正式净值公布后再更新'
    : st === '已收盘' || st === '休市' ? '按正式净值复盘，下个交易日再核对行情'
    : props.market.live.length && props.market.bookStatus ? props.market.bookStatus + '，先按正式净值参考'
    : '按正式净值观察，等盘中行情确认后再操作'
    : st === '尾盘' ? '请留意每只估算的到期时间' : '今天 14:45 看尾盘估算再决定'

  return {
    onlyReference, watchBuy, watchSell,
    date,
    totalAmount,
    totalProfit,
    totalRet,
    estDayProfit, markedAmount, estimated, closed, covered: marked.length, held: invested.length,
    buyCount: buyRows.length,
    sellCount: sellRows.length,
    referenceCount: references.length,
    holdCount,
    totalBuyAmt,
    actions,
    headline,
    nextLook,
  }
})

const timing = computed(() => {
  const { live, current } = props.market
  if (live.length) {
    const end = live.map(r => r.expires!).sort()[0]
    return `${live.length} 只估算有效 · 最早 ${end.slice(11, 19)} 到期`
  }
  if (props.rows.every(r => r.fund.latest === props.market.day)) return '已切换到正式净值'
  if (props.rows.some(r => r.dayView?.source === '午间估算')) return '上午收盘行情估算，下午开盘后可重新刷新'
  if (summary.value.closed) return '收盘估算仅供参考，待正式净值确认'
  if (props.rows.some(r => r.snapshot?.reference)) return '上次估算仅供查看，不能用于操作'
  if (current) return '点开单只查看原因与临界线'
  return '点开基金查看加仓门槛和减仓条件'
})
</script>

<template>
  <section class="summary" aria-label="今日一句话结论与持仓概览">
    <svg viewBox="0 0 360 200" preserveAspectRatio="none" aria-hidden="true">
      <path v-for="n in 22" :key="n" :d="'M90 230 C235 ' + (210 - n * 5) + ' 265 ' + (270 - n * 9) + ' 385 ' + (12 - n * 3)" />
    </svg>
    <div class="meta">
      <span>我的持仓 · {{ summary.date }} 净值</span>
      <button class="edit-btn" @click="$emit('edit')">
        <SlidersHorizontal :size="13" />
        编辑持仓
      </button>
    </div>

    <h1>{{ summary.headline }}</h1>
    <p class="next-look">{{ summary.nextLook }}</p>

    <div v-if="summary.onlyReference" class="totals">
      <div><b>{{ summary.watchBuy }}</b> 只<span>关注加仓</span></div>
      <div><b>{{ rows.length - summary.watchBuy - summary.watchSell }}</b> 只<span>暂不操作</span></div>
      <div><b>{{ summary.watchSell }}</b> 只<span>关注减仓</span></div>
    </div>
    <div v-else class="totals">
      <div>
        <b :class="{ mint: summary.buyCount }">{{ summary.buyCount }}</b> 只
        <span>加仓 · {{ cashPool > 0 ? money(summary.totalBuyAmt) : '暂无预算' }}</span>
      </div>
      <div>
        <b>{{ summary.holdCount }}</b> 只
        <span>不动{{ summary.referenceCount ? ` · 另有${summary.referenceCount}只仅参考` : '' }}</span>
      </div>
      <div>
        <b :class="{ peach: summary.sellCount }">{{ summary.sellCount }}</b> 只
        <span>减仓</span>
      </div>
    </div>

    <div v-if="summary.actions.length" class="action-lines">
      <div v-for="r in summary.actions" :key="r.fund.code"><b>{{ r.name }}</b>
        <span>{{ r.verdict === 'sell' ? '减仓 ' + r.sellSharesNow.toFixed(2) + ' 份' : '加仓 ' + money(r.allocation.suggestedAmount) }}</span>
      </div>
    </div>
    <div class="asset-bar">
      <div class="asset-main">
        <span class="asset-label">持仓市值 / 现金池 {{ money(cashPool) }}</span>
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
      {{ summary.estimated ? '今日预计盈亏' : '今日持仓变动' }} <b :class="summary.estDayProfit >= 0 ? 'mint' : 'peach'">{{ signedMoney(summary.estDayProfit) }}</b>
      <span v-if="summary.estimated">预计市值 {{ money(summary.markedAmount) }}</span>
    </p>
    <p v-else-if="summary.covered" class="est-day">今日数据已覆盖 {{ summary.covered }}/{{ summary.held }} 只持仓，暂不合计</p>
  </section>

  <div class="timing" :class="{ live: market.live.length }">
    <Clock3 :size="15" />
    <b>{{ market.status }}</b>
    <span>{{ timing }}</span>
  </div>
  <details v-if="pulse" class="freshness">
    <summary>{{ pulse.source === 'browser' ? '本机重算' : '定时报告' }} · {{ pulse.generated.slice(5,10) }} {{ pulse.generated.slice(11,19) }} 生成</summary>
    <p v-if="pulse.source === 'browser'">浏览器取行情，使用已发布的模型估算。下拉或点右上角刷新可重新计算，休市期间仅供参考。</p>
    <p>{{ market.bookStatus || '已核对最新持仓' }} · 当前可用于判断 {{ rows.filter(r => r.isLiveDecision && r.verdict !== 'pending').length }}/5 只</p>
    <p v-if="pulse.attempts === 2">尾盘已补采一次，使用单一批次行情。</p>
    <p v-if="cachedNavs?.length">以下使用已核实的同日净值缓存，行情仍单独校验。</p>
    <div v-for="r in rows" :key="r.fund.code">
      <b>{{ r.name.slice(0,4) }}</b>
      <span>{{ r.fund.latest.slice(5) }}{{ cachedNavs?.includes(r.fund.code) ? ' 缓存' : ' 净值' }}</span>
      <span>{{ r.verdict === 'pending' ? r.reason : (r.snapshot?.asOf?.slice(11,19) ?? '') + ' 行情有效' }}</span>
    </div>
  </details>
</template>

<style scoped>
.action-lines { font-size: 13px; border-top: 1px solid #ffffff40; margin-top: 10px; }
.action-lines div { display: flex; justify-content: space-between; gap: 8px; padding-top: 8px; }
.freshness { padding: 0 16px 9px; color: var(--soft); font-size: 12px; border-bottom: 1px solid var(--line); line-height: 1.6; }
.freshness summary { color: var(--teal); padding: 5px 0; }
.freshness div { display: grid; grid-template-columns: 4.2em 6.2em 1fr; gap: 5px; padding: 6px 0; border-top: 1px solid var(--line); }
.freshness p { margin: 4px 0 8px; }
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
.est-day { display: flex; flex-wrap: wrap; gap: 4px 8px; font-size: 12px; color: #d3eee3; margin-top: 8px; }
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
