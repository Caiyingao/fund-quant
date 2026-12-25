<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import studyData from './research.json'
import { compareAllocators, type AllocatorMethod } from './allocator'
import { runExtremeStressTest } from './stress'
import BudgetAmount from './BudgetAmount.vue'
import { parseBudget, type DecisionRow, type Market } from './conditions'
import type { HoldingsFile } from './portfolio'
import { money, pct, signedMoney, type Ma500 } from './report'

const props = defineProps<{
  rows: DecisionRow[]
  portfolio?: HoldingsFile | null
  market: Market
  ma500?: Ma500 | null
}>()

const budgetInput = shallowRef('2000')
const trialBudget = computed(() => parseBudget(budgetInput.value))
const selectedMethod = shallowRef<AllocatorMethod>('current_rank')

const livePlans = computed(() =>
  props.portfolio && props.rows.length === 5 && trialBudget.value !== null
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
  if (!props.rows.length || trialBudget.value === null) return null
  const cashBase = Math.max(props.portfolio?.cashPool ?? 0, trialBudget.value)
  return runExtremeStressTest(props.rows, cashBase, activeAdditions.value, props.ma500)
})

const backtestAllocators = computed(() => studyData.allocators)
const oppCost = computed(() => studyData.opportunityCost)
</script>

<template>
  <section class="panel r-card cap-panel">
    <div class="r-head">
      <div>
        <span class="r-kicker">五种分配器 · 六情景去重压力 · 机会成本</span>
        <h3 class="r-title">组合资金分配与极端压力分析</h3>
      </div>
      <span class="r-badge neutral">仅试算研究</span>
    </div>

    <div v-if="portfolio && rows.length === 5" class="r-box">
      <label for="research-budget" class="b-label">试算预算（元）</label>
      <BudgetAmount id="research-budget" v-model="budgetInput" label="试算预算（元）" />

      <div v-if="livePlans.length" class="plan-results">
        <div class="r-tbl-row r-tbl-head alloc-grid">
          <span>分配方法</span>
          <span>拟投入</span>
          <span>留现金</span>
          <span>加后波动</span>
        </div>
        <button
          v-for="p in livePlans"
          :key="p.method"
          type="button"
          class="r-tbl-row alloc-grid interactive"
          :class="{ picked: selectedMethod === p.method }"
          :aria-pressed="selectedMethod === p.method"
          @click="selectedMethod = p.method"
        >
          <span class="r-cell-stack">
            <b>{{ p.label.replace(/（.*）/, '') }}</b>
            <small v-if="p.isApprovedDefault" class="def-chip">正式</small>
          </span>
          <span>{{ money(p.totalAllocated) }}</span>
          <span>{{ money(p.remainingCash) }}</span>
          <span>{{ p.afterRisk ? p.afterRisk.annVolPct.toFixed(1) + '%' : '—' }}</span>
        </button>

        <div v-if="activePlan" class="alloc-detail">
          <p class="r-note">
            {{ activePlan.preview ? '按最新正式净值预案试算' : '按当前有效盘中行情试算' }} · 风控上限 {{ money(activePlan.ceiling) }}
            <template v-if="activePlan.beforeRisk && activePlan.afterRisk">
              · 组合年化波动 {{ activePlan.beforeRisk.annVolPct.toFixed(1) }}% → {{ activePlan.afterRisk.annVolPct.toFixed(1) }}%
              （最大风险贡献 {{ activePlan.afterRisk.maxRiskContribPct.toFixed(1) }}%）
            </template>
          </p>
          <div v-for="item in activePlan.items" :key="item.code" class="fund-line">
            <span class="r-cell-stack">
              <b>{{ item.name }}</b>
              <small>{{ item.reason }}</small>
            </span>
            <b class="amt">{{ item.amount > 0 ? money(item.amount) : '不加' }}</b>
          </div>
        </div>
      </div>
    </div>

    <details v-if="backtestAllocators" class="r-fold">
      <summary class="r-fold-sum">24 组不定额到账历史对照（{{ backtestAllocators.start }} 至 {{ backtestAllocators.end }}）</summary>
      <div class="r-fold-body">
        <div class="r-tbl-row r-tbl-head r-cols-4">
          <span>分配器</span>
          <span>中位收益</span>
          <span>中位回撤</span>
          <span>相对现行(元)</span>
        </div>
        <div v-for="m in backtestAllocators.methods" :key="m.id" class="r-tbl-row r-cols-4">
          <span>{{ m.label.replace(/（.*）/, '') }}</span>
          <span :class="m.medianGainPct > 0 ? 'up' : m.medianGainPct < 0 ? 'down' : ''">{{ pct(m.medianGainPct, 2) }}</span>
          <span>{{ pct(m.medianDrawdownPct, 2) }}</span>
          <span :class="m.medianDeltaVsRankYuan > 0 ? 'up' : m.medianDeltaVsRankYuan < 0 ? 'down' : ''">{{ signedMoney(m.medianDeltaVsRankYuan) }}</span>
        </div>
      </div>
    </details>

    <details v-if="liveStress" class="r-fold" open>
      <summary class="r-fold-sum">极端行情去重压力测试与历史 VaR / CVaR</summary>
      <div class="r-fold-body">
        <p class="r-disclaimer">{{ liveStress.disclaimer }} 留存现金缓冲 {{ money(liveStress.cashAfterYuan) }}。</p>
        <div class="r-tbl-row r-tbl-head stress-grid">
          <span>假设情景</span>
          <span>加前损失</span>
          <span>加后损失</span>
          <span>占总资产</span>
        </div>
        <div v-for="sc in liveStress.scenarios" :key="sc.id" class="r-tbl-row stress-grid">
          <span class="r-cell-stack">
            <b>{{ sc.label }}</b>
            <small>{{ sc.transmissionMethod }}</small>
          </span>
          <span class="down">{{ signedMoney(sc.beforeLossYuan) }}</span>
          <span class="down">{{ signedMoney(sc.afterLossYuan) }}</span>
          <span>{{ pct(sc.afterLossPctTotal, 2) }}</span>
        </div>

        <div v-if="liveStress.varTable.length" class="var-box">
          <div class="r-tbl-row r-tbl-head var-grid">
            <span>历史尾部</span>
            <span>样本</span>
            <span>加后VaR</span>
            <span>加后CVaR</span>
          </div>
          <div v-for="v in liveStress.varTable" :key="v.horizonDays + '-' + v.confidence" class="r-tbl-row var-grid">
            <span>{{ v.horizonDays }}日 {{ Math.round(v.confidence * 100) }}%</span>
            <span>{{ v.tailSampleCount }}/{{ v.windowSessions }}{{ v.reliable ? '' : '少' }}</span>
            <span class="down">{{ signedMoney(v.afterVarYuan) }}</span>
            <span class="down">{{ signedMoney(v.afterCvarYuan) }}</span>
          </div>
        </div>
      </div>
    </details>

    <details v-if="oppCost" class="r-fold">
      <summary class="r-fold-sum">加仓机会成本：立即投入 vs 等待 vs 分批（{{ oppCost.sampleCount }} 次样本）</summary>
      <div class="r-fold-body">
        <p class="r-note">{{ oppCost.cashYieldAssumption }}。{{ oppCost.rankingBasis }}</p>
        <div class="r-tbl-row r-tbl-head opp-grid">
          <span>执行方案</span>
          <span>均投金额</span>
          <span>20日价值</span>
          <span>择时 / 少投</span>
        </div>
        <div v-for="p in oppCost.plans" :key="p.id" class="r-tbl-row opp-grid">
          <span>{{ p.label }}</span>
          <span>{{ money(p.avgInvestedYuan) }}</span>
          <span>{{ money(p.medianValue20d ?? 0) }}</span>
          <span class="opp-stack">
            <b :class="(p.timingAlpha20dMedianYuan ?? 0) > 0 ? 'up' : (p.timingAlpha20dMedianYuan ?? 0) < 0 ? 'down' : ''">择 {{ signedMoney(p.timingAlpha20dMedianYuan ?? 0) }}</b>
            <small :class="(p.lessInvestedEffect20dMedianYuan ?? 0) > 0 ? 'up' : (p.lessInvestedEffect20dMedianYuan ?? 0) < 0 ? 'down' : ''">少 {{ signedMoney(p.lessInvestedEffect20dMedianYuan ?? 0) }}</small>
          </span>
        </div>
        <p class="r-note">结论：{{ oppCost.recommendedAction }}</p>
      </div>
    </details>
  </section>
</template>

<style scoped>
.b-label {
  display: block;
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 680;
  color: var(--ink);
}

.plan-results {
  margin-top: 10px;
}

.alloc-grid {
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.95fr) minmax(0, 0.95fr) minmax(0, 0.85fr);
}

.stress-grid {
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.95fr) minmax(0, 0.95fr) minmax(0, 0.78fr);
}

.var-grid {
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.78fr) minmax(0, 1fr) minmax(0, 1fr);
}

/* Generous 4th column so stacked 择时/少投 never clips even at 360px */
.opp-grid {
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.82fr) minmax(0, 0.95fr) minmax(0, 1.05fr);
}

.opp-stack {
  display: grid;
  justify-items: end;
  gap: 1px;
  line-height: 1.25;
}

.opp-stack b,
.opp-stack small {
  font-size: 10.5px;
  font-weight: 620;
  white-space: nowrap;
}

.def-chip {
  display: inline-block;
  width: fit-content;
  font-size: 10px;
  font-weight: 680;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--brand);
  color: #ffffff;
  margin-top: 2px;
}

.alloc-detail {
  margin-top: 8px;
  border-top: 1px dashed var(--line-strong);
  padding-top: 6px;
}

.fund-line {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 0;
  border-top: 1px solid var(--line);
}

.amt {
  font-family: var(--font-num);
  white-space: nowrap;
  color: var(--brand);
}

.var-box {
  margin-top: 10px;
  padding-top: 6px;
  border-top: 1px dashed var(--line-strong);
}
</style>
