<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import studyData from './research.json'
import { compareAllocators, type AllocatorMethod } from './allocator'
import { runExtremeStressTest } from './stress'
import type { DecisionRow, Market } from './conditions'
import type { HoldingsFile } from './portfolio'
import { money, pct, signedMoney, type Ma500 } from './report'

const props = defineProps<{
  rows: DecisionRow[]
  portfolio?: HoldingsFile | null
  market: Market
  ma500?: Ma500 | null
}>()

const trialBudget = shallowRef(2000)
const selectedMethod = shallowRef<AllocatorMethod>('current_rank')
const budgetPresets = [1000, 2000, 5000] as const

const livePlans = computed(() =>
  props.portfolio && props.rows.length === 5
    ? compareAllocators(props.rows, props.portfolio, props.market, trialBudget.value)
    : [],
)

const activePlan = computed(() =>
  livePlans.value.find(p => p.method === selectedMethod.value) ?? livePlans.value[0] ?? null,
)

const activeAdditions = computed(() =>
  activePlan.value && !activePlan.value.blocked
    ? activePlan.value.items.filter(i => i.amount > 0).map(i => ({ code: i.code, amount: i.amount }))
    : [],
)

const liveStress = computed(() => {
  if (!props.rows.length) return null
  const cashBase = Math.max(props.portfolio?.cashPool ?? 0, trialBudget.value)
  return runExtremeStressTest(props.rows, cashBase, activeAdditions.value, props.ma500)
})

const backtestAllocators = computed(() => studyData.allocators)
const oppCost = computed(() => studyData.opportunityCost)
</script>

<template>
  <section class="panel cap-panel">
    <div class="cap-head">
      <div>
        <span class="cap-kicker">五种分配器 · 六情景去重压力 · 机会成本</span>
        <h3 class="cap-title">组合资金分配与极端压力分析</h3>
      </div>
      <span class="cap-tag">仅试算研究</span>
    </div>

    <div v-if="livePlans.length" class="sub-box">
      <div class="budget-bar">
        <span class="b-label">试算预算</span>
        <div class="b-btns">
          <button
            v-for="b in budgetPresets"
            :key="b"
            class="b-btn"
            :class="{ active: trialBudget === b }"
            @click="trialBudget = b"
          >
            ¥{{ b }}
          </button>
        </div>
      </div>

      <div class="grid-table four-col">
        <span class="th">分配方法</span>
        <span class="th">拟投入</span>
        <span class="th">留现金</span>
        <span class="th">加后波动</span>
      </div>
      <button
        v-for="p in livePlans"
        :key="p.method"
        class="grid-table four-col pick-row"
        :class="{ picked: selectedMethod === p.method }"
        @click="selectedMethod = p.method"
      >
        <span class="cell-left">
          <b>{{ p.label.replace(/（.*）/, '') }}</b>
          <small v-if="p.isApprovedDefault" class="def-chip">正式</small>
        </span>
        <span>{{ money(p.totalAllocated) }}</span>
        <span>{{ money(p.remainingCash) }}</span>
        <span>{{ p.afterRisk ? p.afterRisk.annVolPct.toFixed(1) + '%' : '—' }}</span>
      </button>

      <div v-if="activePlan" class="alloc-detail">
        <p class="tiny-note">
          {{ activePlan.preview ? '按最新正式净值预案试算' : '按当前有效盘中行情试算' }} · 风控上限 {{ money(activePlan.ceiling) }}
          <template v-if="activePlan.beforeRisk && activePlan.afterRisk">
            · 组合年化波动 {{ activePlan.beforeRisk.annVolPct.toFixed(1) }}% → {{ activePlan.afterRisk.annVolPct.toFixed(1) }}%
            （最大风险贡献占比 {{ activePlan.afterRisk.maxRiskContribPct.toFixed(1) }}%）
          </template>
        </p>
        <div v-for="item in activePlan.items" :key="item.code" class="fund-line">
          <span><b>{{ item.name }}</b><small class="item-note">{{ item.reason }}</small></span>
          <b class="amt">{{ item.amount > 0 ? money(item.amount) : '不加' }}</b>
        </div>
      </div>
    </div>

    <details v-if="backtestAllocators" class="fold">
      <summary class="fold-sum">24 组不定额到账历史对照（{{ backtestAllocators.start }} 至 {{ backtestAllocators.end }}）</summary>
      <div class="grid-table four-col">
        <span class="th">分配器</span>
        <span class="th">中位收益</span>
        <span class="th">中位回撤</span>
        <span class="th">相对现行(元)</span>
      </div>
      <div v-for="m in backtestAllocators.methods" :key="m.id" class="grid-table four-col row-item">
        <span>{{ m.label.replace(/（.*）/, '') }}</span>
        <span>{{ pct(m.medianGainPct, 2) }}</span>
        <span>{{ pct(m.medianDrawdownPct, 2) }}</span>
        <span>{{ signedMoney(m.medianDeltaVsRankYuan) }}</span>
      </div>
    </details>

    <details v-if="liveStress" class="fold" open>
      <summary class="fold-sum">极端行情去重压力测试与历史 VaR / CVaR</summary>
      <p class="warn-disclaimer">{{ liveStress.disclaimer }} 留存现金缓冲 {{ money(liveStress.cashAfterYuan) }}。</p>
      <div class="grid-table four-col">
        <span class="th">假设情景</span>
        <span class="th">加前损失</span>
        <span class="th">加后损失</span>
        <span class="th">占总资产</span>
      </div>
      <div v-for="sc in liveStress.scenarios" :key="sc.id" class="grid-table four-col row-item">
        <span class="cell-left">
          <b>{{ sc.label }}</b>
          <small class="item-note">{{ sc.transmissionMethod }}</small>
        </span>
        <span>{{ signedMoney(sc.beforeLossYuan) }}</span>
        <span>{{ signedMoney(sc.afterLossYuan) }}</span>
        <span>{{ pct(sc.afterLossPctTotal, 2) }}</span>
      </div>

      <div v-if="liveStress.varTable.length" class="var-box">
        <div class="grid-table four-col">
          <span class="th">历史尾部</span>
          <span class="th">尾部样本</span>
          <span class="th">加后VaR</span>
          <span class="th">加后CVaR</span>
        </div>
        <div v-for="v in liveStress.varTable" :key="v.horizonDays + '-' + v.confidence" class="grid-table four-col row-item">
          <span>{{ v.horizonDays }}日 {{ Math.round(v.confidence * 100) }}%</span>
          <span>{{ v.tailSampleCount }}/{{ v.windowSessions }}{{ v.reliable ? '' : '(少)' }}</span>
          <span>{{ signedMoney(v.afterVarYuan) }}</span>
          <span>{{ signedMoney(v.afterCvarYuan) }}</span>
        </div>
      </div>
    </details>

    <details v-if="oppCost" class="fold">
      <summary class="fold-sum">加仓机会成本：立即投入 vs 等待 vs 分批（{{ oppCost.sampleCount }} 次样本）</summary>
      <p class="tiny-note">{{ oppCost.cashYieldAssumption }}。{{ oppCost.rankingBasis }}</p>
      <div class="grid-table four-col">
        <span class="th">执行方案</span>
        <span class="th">均投金额</span>
        <span class="th">20日价值</span>
        <span class="th">择时/少投(元)</span>
      </div>
      <div v-for="p in oppCost.plans" :key="p.id" class="grid-table four-col row-item">
        <span>{{ p.label }}</span>
        <span>{{ money(p.avgInvestedYuan) }}</span>
        <span>{{ money(p.medianValue20d ?? 0) }}</span>
        <span>{{ signedMoney(p.timingAlpha20dMedianYuan ?? 0) }} / {{ signedMoney(p.lessInvestedEffect20dMedianYuan ?? 0) }}</span>
      </div>
      <p class="tiny-note">结论：{{ oppCost.recommendedAction }}</p>
    </details>
  </section>
</template>

<style scoped>
.cap-panel { padding: 15px; font-size: 13px; }
.cap-head, .budget-bar, .fund-line { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.cap-kicker { display: block; font-size: 11px; color: var(--soft); }
.cap-title { font-size: 16px; margin-top: 2px; }
.cap-tag { font-size: 11px; padding: 3px 8px; border-radius: 6px; background: var(--paper); color: var(--soft); }
.sub-box { background: var(--paper); border: 1px solid var(--line); border-radius: 10px; padding: 10px; margin-top: 10px; }
.b-label { font-size: 12px; font-weight: 600; }
.b-btns { display: flex; gap: 5px; }
.b-btn { padding: 4px 9px; border-radius: 6px; background: #fff; border: 1px solid var(--line); font-size: 12px; font-weight: 600; }
.b-btn.active { background: var(--teal); color: #fff; border-color: var(--teal); }
.grid-table { display: grid; gap: 4px; align-items: center; padding: 6px 0; font-size: 12px; text-align: right; width: 100%; }
.four-col { grid-template-columns: minmax(0, 1.35fr) repeat(3, minmax(0, 0.88fr)); }
.grid-table > :first-child { text-align: left; min-width: 0; }
.th { color: var(--soft); font-size: 11px; font-weight: 600; }
.row-item, .pick-row { border-top: 1px solid var(--line); font-variant-numeric: tabular-nums; }
.pick-row { cursor: pointer; border-radius: 6px; padding-left: 4px; padding-right: 4px; }
.pick-row.picked { background: #e6f3ee; color: #0f5143; }
.cell-left { display: grid; min-width: 0; }
.def-chip { display: inline-block; width: fit-content; font-size: 10px; padding: 0 5px; border-radius: 4px; background: var(--teal); color: #fff; margin-top: 2px; }
.alloc-detail { margin-top: 8px; border-top: 1px dashed var(--line); padding-top: 6px; }
.fund-line { padding: 5px 0; border-top: 1px solid #edf2ef; align-items: flex-start; }
.item-note { display: block; font-size: 11px; color: var(--soft); overflow-wrap: anywhere; font-weight: 400; }
.amt { white-space: nowrap; color: var(--teal); }
.tiny-note { color: var(--soft); font-size: 12px; line-height: 1.55; margin: 6px 0; }
.warn-disclaimer { color: #8b4513; background: #fdf6ec; padding: 6px 8px; border-radius: 6px; font-size: 11.5px; line-height: 1.5; margin: 6px 0; }
.var-box { margin-top: 8px; padding-top: 6px; border-top: 1px dashed var(--line); }
.fold { border-top: 1px solid var(--line); margin-top: 10px; padding-top: 4px; }
.fold-sum { color: var(--teal); font-weight: 600; padding: 7px 0; cursor: pointer; }
@media (max-width: 400px) {
  .cap-panel { padding: 12px; }
  .grid-table { font-size: 11px; }
}
</style>
