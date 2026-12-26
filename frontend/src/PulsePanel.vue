<script setup lang="ts">
import { computed } from 'vue'
import { Clock3, ShieldCheck, SlidersHorizontal } from '@lucide/vue'
import { money, pct, signedMoney, type Pulse } from './report'
import type { ZoneMap } from './zones'
import type { DecisionRow, Market } from './conditions'

const props = defineProps<{
  bands: ZoneMap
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
  const closed = marked.some(r => r.dayView?.source === '收盘估算')
  const estimated = marked.some(r => r.dayView?.source !== '正式净值')

  const buyRows = rows.filter(r => r.verdict === 'buy')
  const sellRows = rows.filter(r => r.verdict === 'sell')
  const references = rows.filter(r => r.guide)
  const onlyReference = references.length === rows.length
  const watchBuy = references.filter(r => r.guide?.label === '关注加仓').length
  const watchSell = references.filter(r => r.guide?.label === '关注减仓').length
  const allHold = rows.every(r => r.guide?.label === '持有观察')
  const actions = [...sellRows, ...buyRows.sort((a, b) => (a.allocation.priority ?? 99) - (b.allocation.priority ?? 99))]

  const parts: string[] = []
  if (sellRows.length) parts.push(`${sellRows.length} 只减仓`)
  if (buyRows.length) parts.push(`${buyRows.length} 只加仓`)
  if (references.length) parts.push(`${references.length} 只仅参考`)

  const core = parts.length ? parts.join(' · ') : '全部不动'
  const watch = [watchBuy && watchBuy + ' 只关注加仓', watchSell && watchSell + ' 只关注减仓'].filter(Boolean)
  const st = props.market.status
  const suffix = st === '已收盘' ? '（已过 15:00）' : st === '休市' ? '（今日休市）' : st === '尾盘' ? '（以快照截止为准）' : ''
  const headline = onlyReference
    ? allHold ? `${rows.length} 只持有观察，暂不加减仓` : watch.join(' · ') || '暂不操作，查看各基金条件'
    : `${core}${suffix}`
  const nextLook = onlyReference
    ? st === '读取失败' ? '刷新失败，以下按上次正式净值参考'
    : st === '午休' ? '午休期间仅供参考，13:00 后刷新再看'
    : closed ? '涨跌按收盘行情估算，建议参考正式净值'
    : st === '已收盘' && date !== props.market.day ? '参考最近净值，正式净值公布后再更新'
    : st === '已收盘' || st === '休市' ? '按正式净值复盘，下个交易日 14:45 核对尾盘'
    : props.market.live.length && props.market.bookStatus ? props.market.bookStatus + '，先按正式净值参考'
    : '按正式净值观察，等盘中行情确认后再操作'
    : st === '尾盘' ? '请留意每只估算的快照有效时间' : '今天 14:45 看尾盘估算再决定'

  return {
    date,
    totalAmount,
    totalProfit,
    totalRet,
    estDayProfit, estimated, closed, covered: marked.length, held: invested.length,
    actions,
    headline, onlyReference,
    buyTotal: buyRows.reduce((sum,r) => sum + r.allocation.suggestedAmount, 0),
    dips: rows.filter(r => props.bands[r.fund.code]?.signal.dip).length,
    turns: rows.filter(r => props.bands[r.fund.code]?.signal.turn).length,
    coveredZones: rows.filter(r => props.bands[r.fund.code]).length,
    nextLook,
    segments: rows
      .filter(r => r.holding.amount > 0 && totalAmount > 0)
      .map((r, i) => ({
        code: r.fund.code,
        name: r.name.slice(0, 2),
        pct: Math.round((r.holding.amount / totalAmount) * 1000) / 10,
        color: ['#6ee7b7', '#99f6e4', '#fde68a', '#bae6fd', '#e2e8f0'][i % 5],
      })),
  }
})

const timing = computed(() => {
  const { live, current } = props.market
  if (live.length) {
    const end = live.map(r => r.expires!).sort()[0]
    return `${live.length} 只估算有效 · 最早 ${end.slice(11, 19)} 到期`
  }
  if (props.rows.every(r => r.fund.latest === props.market.day)) return '已切换到正式净值'
  if (props.rows.some(r => r.dayView?.source === '午间估算')) return '上午收盘行情估算，下午开盘后可刷新'
  if (summary.value.closed) return '收盘估算仅供参考，待正式净值确认'
  if (props.rows.some(r => r.snapshot?.reference)) return '上次估算仅供查看，不能用于操作'
  if (current) return '点开单只基金查看原因与临界线'
  return '点开单只基金查看加仓门槛与减仓条件'
})
</script>

<template>
  <article class="vault-card" aria-label="今日一句话结论与总资产概览">
    <section class="hero-surface">
      <svg class="hero-mesh" viewBox="0 0 360 220" preserveAspectRatio="none" aria-hidden="true">
        <path v-for="n in 16" :key="n" :d="'M70 240 C220 ' + (215 - n * 6) + ' 265 ' + (270 - n * 10) + ' 390 ' + (16 - n * 4)" />
      </svg>

      <div class="hero-meta">
        <span class="meta-tag">
          <ShieldCheck :size="13" />
          净值日 {{ summary.date }}
        </span>
        <button type="button" class="edit-btn" @click="$emit('edit')">
          <SlidersHorizontal :size="13" />
          持仓记账
        </button>
      </div>

      <!-- Glass Decision Summary Box -->
      <div class="decision-glass">
        <div class="dg-head">
          <div class="action-meta">
            <span>{{ market.status }} · {{ summary.onlyReference ? '操作参考' : '今日操作' }}</span>
            <b v-if="!summary.onlyReference">合计加仓 {{ money(summary.buyTotal) }}</b>
          </div>
          <h1>{{ summary.headline }}</h1>
          <p v-if="summary.coveredZones === rows.length" class="zone-count">净值观察 · {{ summary.dips }} 只超跌 / {{ summary.turns }} 只止跌 · 仅模拟</p>
          <p class="next-look">{{ summary.nextLook }}</p>
          <p v-if="market.live.length" class="next-look">{{ timing }}</p>
        </div>

        <div v-if="summary.actions.length" class="action-lines">
          <div v-for="r in summary.actions" :key="r.fund.code" class="action-item">
            <b>{{ r.name }}</b>
            <span>{{ r.verdict === 'sell' ? '减仓 ' + r.sellSharesNow.toFixed(2) + ' 份' : '加仓 ' + money(r.allocation.suggestedAmount) }}</span>
          </div>
        </div>
      </div>

      <!-- Primary Wealth Numbers -->
      <div class="wealth-row">
        <div class="wealth-primary">
          <span class="w-label">已确认持仓市值（元）</span>
          <strong class="w-amount">{{ money(summary.totalAmount) }}</strong>
          <span class="w-pool">可用现金池 {{ money(cashPool) }}</span>
        </div>
        <div class="wealth-metrics">
          <div class="wm-item">
            <span>持仓盈亏</span>
            <b :class="summary.totalProfit > 0 ? 'hero-up' : summary.totalProfit < 0 ? 'hero-down' : ''">
              {{ signedMoney(summary.totalProfit) }}
              <small v-if="summary.totalRet !== null">({{ pct(summary.totalRet, 1) }})</small>
            </b>
          </div>
          <div v-if="summary.estDayProfit !== null" class="wm-item">
            <span>{{ summary.estimated ? '今日预估盈亏' : '今日持仓变动' }}</span>
            <b :class="summary.estDayProfit > 0 ? 'hero-up' : summary.estDayProfit < 0 ? 'hero-down' : ''">
              {{ signedMoney(summary.estDayProfit) }}
            </b>
          </div>
          <div v-else-if="summary.covered" class="wm-item">
            <span>今日估值覆盖</span>
            <b>{{ summary.covered }}/{{ summary.held }} 只</b>
          </div>
        </div>
      </div>

      <!-- Subtle Portfolio Weight Strip -->
      <div v-if="summary.segments.length" class="mix-strip" aria-label="五只基金市值占比分布">
        <div class="mix-bar">
          <i v-for="seg in summary.segments" :key="seg.code" :style="{ width: seg.pct + '%', background: seg.color }" />
        </div>
        <div class="mix-legend">
          <span v-for="seg in summary.segments" :key="seg.code">
            <i :style="{ background: seg.color }" />{{ seg.name }} {{ seg.pct.toFixed(0) }}%
          </span>
        </div>
      </div>
    </section>

    <details v-if="pulse" class="freshness">
      <summary>
        <span class="timing-status"><Clock3 :size="14" />{{ pulse.source === 'browser' ? '本机估算' : '云端快照' }} · {{ pulse.generated.slice(5, 10) }} {{ pulse.generated.slice(11, 19) }}</span>
        <small>查看明细</small>
      </summary>
      <div class="fresh-body">
        <p v-if="!market.live.length">{{ timing }}</p>
        <p v-if="pulse.source === 'browser'">浏览器直连行情，按买卖模型计算信号，休市期间仅供复盘。</p>
        <p>{{ market.bookStatus || '已核对最新 GitHub 持仓' }} · 当前有效信号 {{ rows.filter(r => r.isLiveDecision && r.verdict !== 'pending').length }}/5 只</p>
        <p v-if="pulse.attempts === 2">尾盘已执行二次补采，锁定同批次行情。</p>
        <p v-if="cachedNavs?.length">部分基金使用已核实的同日净值缓存，盘中行情仍独立校验。</p>
        <div v-for="r in rows" :key="r.fund.code" class="fresh-row">
          <b>{{ r.name.slice(0, 4) }}</b>
          <span>{{ r.fund.latest.slice(5) }}{{ cachedNavs?.includes(r.fund.code) ? ' 缓存' : ' 净值' }}</span>
          <span>{{ r.verdict === 'pending' ? r.reason : (r.snapshot?.asOf?.slice(11, 19) ?? '') + ' 行情有效' }}</span>
        </div>
      </div>
    </details>
  </article>
</template>

<style scoped>
.vault-card {
  border-radius: var(--radius-xl);
  overflow: hidden;
  background: var(--surface);
  box-shadow: var(--shadow-hero);
  border: 1px solid rgba(10, 70, 59, 0.14);
}

.hero-surface {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  padding: 18px 18px 15px;
  color: #f5fffc;
  background: var(--hero-gradient);
}

.hero-mesh {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: -1;
  fill: none;
  stroke: #99f6e4;
  stroke-width: 0.65;
  opacity: 0.18;
}

.hero-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.meta-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 560;
  color: rgba(226, 248, 240, 0.85);
}

.edit-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  color: #f0fdfa;
  background: rgba(255, 255, 255, 0.13);
  border: 1px solid rgba(255, 255, 255, 0.22);
  backdrop-filter: blur(8px);
}
.edit-btn:hover {
  background: rgba(255, 255, 255, 0.22);
}

.wealth-row {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 12px;
  margin: 16px 0 18px;
}

.w-label {
  display: block;
  font-size: 11.5px;
  color: rgba(209, 242, 231, 0.78);
}

.w-amount {
  display: block;
  font-family: var(--font-num);
  font-size: clamp(27px, 8vw, 35px);
  font-weight: 760;
  line-height: 1.15;
  letter-spacing: -0.02em;
  color: #ffffff;
  margin-top: 2px;
}

.w-pool {
  display: inline-block;
  margin-top: 4px;
  font-size: 11.5px;
  color: rgba(209, 242, 231, 0.8);
}

.wealth-metrics {
  display: grid;
  gap: 6px;
  text-align: right;
}

.wm-item span {
  display: block;
  font-size: 11px;
  color: rgba(209, 242, 231, 0.74);
}

.wm-item b {
  font-family: var(--font-num);
  font-size: 16px;
  font-weight: 680;
  color: #ffffff;
}

.wm-item small {
  font-size: 11.5px;
  color: inherit;
  opacity: 0.92;
  margin-left: 2px;
}

/* Consistent A-share Red-Up / Green-Down on dark hero */
.hero-up {
  color: #fda4af !important;
}
.hero-down {
  color: #6ee7b7 !important;
}

.action-meta { display:flex; flex-wrap:wrap; gap:4px; justify-content:space-between; font-size:12px; color:#a6f3da; margin-bottom:6px }
.zone-count { font-size:12px; margin:6px 0 2px; color:#c1efe1 }
.decision-glass {
  margin-top:12px;
  padding: 13px 14px;
  border-radius: 16px;
  background: rgba(4, 28, 24, 0.36);
  border: 1px solid rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(10px);
}

h1 {
  font-size: clamp(19px, 5.4vw, 23px);
  font-weight: 720;
  line-height: 1.32;
  letter-spacing: -0.015em;
  color: #ffffff;
}

.next-look {
  font-size: 12px;
  color: rgba(209, 242, 231, 0.84);
  margin-top: 3px;
}

.action-lines {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.14);
  font-size: 12.5px;
  display: grid;
  gap: 5px;
}

.action-item {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}

.mix-strip {
  margin-top: 12px;
  display: grid;
  gap: 6px;
}

.mix-bar {
  display: flex;
  gap: 2px;
  height: 5px;
  border-radius: 999px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.12);
}

.mix-bar i {
  display: block;
  height: 100%;
  border-radius: 999px;
}

.mix-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 11px;
  color: rgba(214, 245, 234, 0.84);
}

.mix-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}

.mix-legend i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  display: inline-block;
}

.timing-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.freshness {
  padding: 0 16px;
  font-size: 12px;
  color: var(--soft);
  background: var(--surface);
}

.freshness summary {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 9px 0;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--soft);
  list-style: none;
}
.freshness summary::-webkit-details-marker {
  display: none;
}
.freshness summary small {
  color: var(--brand);
  font-weight: 620;
}

.fresh-body {
  padding-bottom: 12px;
  line-height: 1.6;
}

.fresh-body p {
  margin: 4px 0 8px;
}

.fresh-row {
  display: grid;
  grid-template-columns: 4.2em 5.8em minmax(0, 1fr);
  gap: 6px;
  padding: 6px 0;
  border-top: 1px solid var(--line);
}

@media (max-width: 420px) {
  .hero-surface {
    padding: 15px 14px 14px;
  }
  .freshness {
    padding: 0 14px;
  }
}
@media (max-width: 360px) {
  .wm-item b { font-size: 13.5px; }
  .wealth-row { gap: 6px; }
  .decision-glass { padding: 11px; }
  .wm-item small { font-size: 11px; }
}
</style>
