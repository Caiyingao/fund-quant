<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ChevronRight, Calculator, Sparkles } from '@lucide/vue'
import { ladderLimits, priceZone } from './zones'
import { budgetRule } from './ruleText'
import BudgetAmount from './BudgetAmount.vue'
import { parseBudget, planBuys, type DecisionRow, type Market } from './conditions'
import type { HoldingsFile } from './portfolio'
import { money, signedMoney, type Ma500 } from './report'
import { referenceRisk, historicalStress } from './portfolioRisk'
import { compareAllocators } from './allocator'
import { runExtremeStressTest } from './stress'

const props = defineProps<{
  rows: DecisionRow[]
  portfolio: HoldingsFile
  market: Market
  ma500?: Ma500 | null
  standalone?: boolean
}>()
defineEmits<{ select: [code: string] }>()

const input = shallowRef('')
const limit = computed(() => parseBudget(input.value))
const plan = computed(() => limit.value === null ? null : planBuys(props.rows, props.portfolio, props.market, limit.value))
const ladders = computed(() => {
  const trial = plan.value
  if (!trial || trial.blocked) return []
  const cost = props.rows.reduce((sum, r) => sum + r.holding.cost, 0)
  return props.rows.map(r => {
    const entry = props.portfolio.funds[r.fund.code]
    const eligible = entry && !entry.pending && r.holding.shares > 0 && r.holding.cost > 0 &&
      r.fund.forDay >= props.market.day && (trial.preview || (r.isLiveDecision && r.verdict !== 'pending')) &&
      !['sell','reduce','pause'].includes((trial.preview ? r.confirmedAdvice : r).tone)
    const cap = eligible ? Math.min(trial.remaining, trial.ceiling - trial.total) : 0
    const zone = priceZone(r)
    const limits = ladderLimits(r, cost, trial.cashPool, cap)
    const advice = trial.preview ? r.confirmedAdvice : r
    const loss = advice.state === 'LOSS'
    const allocated = trial.items.some(i => i.code === r.fund.code && i.amount > 0)
    return { name:r.name,
      probe: loss && zone && !zone.cooldown && !allocated ? limits.probe : 0,
      stable: loss && zone && !zone.stableUsed && !zone.cooldown && !allocated ? limits.stable : 0,
      strong: zone && !zone.strongUsed && !allocated && (loss || advice.dcaTier === 'strong') ? limits.strong : 0 }

  })
})
const allocatorPlans = computed(() => limit.value === null ? [] : compareAllocators(props.rows, props.portfolio, props.market, limit.value))
const extremeStress = computed(() => {
  if (!props.rows.length) return null
  const cashBase = Math.max(props.portfolio.cashPool ?? 0, limit.value ?? 0)
  const adds = plan.value && !plan.value.blocked ? plan.value.items.filter(i => i.amount > 0).map(i => ({ code: i.code, amount: i.amount })) : []
  return runExtremeStressTest(props.rows, cashBase, adds, props.ma500)
})
const grouped = computed(() => referenceRisk(props.ma500, props.rows,
  plan.value && !plan.value.blocked ? plan.value.items : []))
const stress = computed(() => historicalStress(props.rows, plan.value?.items))
const dates = computed(() => [...new Set(props.rows.map(r => r.fund.latest))].join('、'))
</script>

<template>
  <section class="panel planner" :class="{ standalone }" aria-labelledby="plan-title">
    <div class="plan-top">
      <label id="plan-title" for="day-budget">
        <span class="calc-badge"><Calculator :size="15" /></span>
        <span>{{ standalone ? '可用预算（元）' : '今日加仓试算' }}</span>
      </label>
      <button v-if="input" type="button" class="clear" @click="input = ''">清空</button>
      <span v-else-if="!standalone" class="tag-hint">只试算 · 不改账本</span>
    </div>

    <div class="amount-card">
      <BudgetAmount id="day-budget" v-model="input" label="今日加仓总预算（元）" />
    </div>

    <div v-if="!input && standalone" class="empty-guide">
      <Sparkles :size="16" class="eg-icon" />
      <div>
        <b>选择档位或输入自定义金额</b>
        <p>只给符合加仓条件的基金分配金额，剩余资金保留为现金。账面现金池为 {{ money(portfolio.cashPool ?? 0) }}。</p>
      </div>
    </div>

    <template v-if="plan">
      <div class="result" aria-live="polite">
        <div class="plan-top">
          <b>{{ plan.blocked ? '暂停试算' : plan.preview ? '净值预案 · 仅供参考' : '盘中有效试算' }}</b>
          <span v-if="plan.expires">有效至 {{ plan.expires.slice(11, 19) }}</span>
          <span v-else>{{ market.status }}</span>
        </div>
        <strong v-if="plan.blocked">{{ plan.blocked }}</strong>
        <strong v-else-if="plan.committed >= (limit ?? 0)">今日额度已用完</strong>
        <strong v-else-if="plan.total">拟分配 {{ money(plan.total) }} · 留存现金 {{ money(plan.remaining) }}</strong>
        <strong v-else>本次不加仓 · 留存 {{ money(plan.remaining) }}</strong>
        <div v-if="!plan.blocked && plan.ceiling > 0" class="cap-meter" aria-label="单日风控额度使用率">
          <div class="r-bar-track">
            <div class="r-bar-fill" :style="{ width: Math.min(100, (plan.total / plan.ceiling) * 100) + '%' }" />
          </div>
          <small>已用单日上限 {{ Math.min(100, (plan.total / plan.ceiling) * 100).toFixed(0) }}%</small>
        </div>
        <p v-if="plan.committed">已从现金池扣除及待确认买入共 {{ money(plan.committed) }}。</p>
        <p v-if="plan.preview && !plan.blocked">依据 {{ dates }} 正式净值推演，交易时段请核对盘中行情。</p>
        <p v-if="plan.total && plan.cashPool > (portfolio.cashPool ?? 0)">含假设新增资金 {{ money(plan.cashPool - (portfolio.cashPool ?? 0)) }}，不与原方案叠加。</p>
        <p v-if="!plan.blocked">按试算资金池 {{ money(plan.cashPool) }} 测算，单日风控上限 {{ money(plan.ceiling) }}。</p>
      </div>

      <p v-if="plan.total && stress" class="stress-delta">
        历史最差 6 天平均变动：<b>{{ signedMoney(stress.current.mean) }} → {{ signedMoney(stress.after.mean) }}</b>
      </p>
      <p v-if="plan.total && grouped && grouped.groups[0].after > 50" class="invalid">
        试算后，{{ grouped.groups[0].name }}同向组占 {{ grouped.groups[0].after }}%，组内同跌 5% 约冲击 {{ money(grouped.groups[0].shockLoss) }}。
      </p>

      <details v-if="ladders.length" class="r-fold">
        <summary class="r-fold-sum">阶梯试算 · 如果下一档达标</summary>
        <div class="r-fold-body">
          <p class="r-note">按剩余额度单独试算每只、每档上限（元）。止跌和联动共用一次模拟试探，不累加。高波动时额度减半。已分配的基金不重复试算。</p>
          <div class="r-tbl-row r-cols-4"><b>基金</b><span>模拟试探</span><span>企稳</span><span>转强</span></div>
          <div v-for="item in ladders" :key="item.name" class="r-tbl-row r-cols-4">
            <b>{{ item.name.slice(0,2) }}</b><span>{{ item.probe }}</span><span>{{ item.stable }}</span><span>{{ item.strong }}</span>
          </div>
        </div>
      </details>
      <div v-if="!plan.blocked" class="choices">
        <button
          v-for="(item, i) in plan.items"
          :key="item.code"
          type="button"
          class="choice-card"
          :class="{ picked: item.amount > 0 }"
          @click="$emit('select', item.code)"
        >
          <span class="choice">
            <b>{{ item.amount ? (i + 1) + '. ' : '' }}{{ item.name }}</b>
            <small>{{ item.reason }}</small>
          </span>
          <b class="choice-amt">{{ item.amount ? money(item.amount) : '暂不加' }}</b>
          <ChevronRight :size="15" class="choice-arrow" />
        </button>
      </div>

      <details v-if="!plan.blocked && allocatorPlans.length" class="r-fold" :open="standalone">
        <summary class="r-fold-sum">比较 {{ allocatorPlans.length }} 种分配方案和压力情景</summary>
        <div class="r-fold-body">
          <div v-for="ap in allocatorPlans" :key="ap.method" class="alt-row">
            <b>{{ ap.label.replace(/（.*）/, '') }}</b>
            <span class="num">投 {{ money(ap.totalAllocated) }} · 留 {{ money(ap.remainingCash) }}<template v-if="ap.afterRisk"> · 波动 {{ ap.afterRisk.annVolPct.toFixed(1) }}%</template></span>
          </div>
          <template v-if="extremeStress">
            <p class="r-disclaimer">{{ extremeStress.disclaimer }}</p>
            <div v-for="sc in extremeStress.scenarios" :key="sc.id" class="alt-row">
              <span>{{ sc.label }}</span>
              <span class="num">{{ signedMoney(sc.beforeLossYuan) }} → {{ signedMoney(sc.afterLossYuan) }}</span>
            </div>
          </template>
        </div>
      </details>
    </template>

    <details v-if="grouped || stress" class="r-fold">
      <summary class="r-fold-sum">历史压力与同向集中度<template v-if="stress"> · 最差 6 天均值 {{ signedMoney(stress.current.mean) }}</template></summary>
      <div class="r-fold-body fold-content">
        <template v-if="stress">
          <p>按当前持仓重放截至 {{ stress.end }} 的 120 个交易日，最差单日为 {{ stress.current.day }}（{{ signedMoney(stress.current.worst) }}）。</p>
          <p v-if="plan?.total">按试算金额加仓后，最差 6 天均值 {{ signedMoney(stress.after.mean) }}，最差单日 {{ signedMoney(stress.after.worst) }}。</p>
        </template>
        <template v-if="grouped">
          <b class="sub-hd">同向指数集中度（{{ grouped.day }}）</b>
          <div v-for="g in grouped.groups" :key="g.name" class="alt-row">
            <b>{{ g.name }} · {{ g.codes.length }} 只</b>
            <span class="num">{{ g.current }}%<template v-if="plan?.total"> → {{ g.after }}%</template> · 同跌5%约 {{ money(g.shockLoss) }}</span>
          </div>
        </template>
      </div>
    </details>

    <details class="r-fold">
      <summary class="r-fold-sum">试算金额与限额规则</summary>
      <div class="r-fold-body fold-content">
        <p>输入今日总上限（含已有现金池）。{{ budgetRule }}仅作本地试算，不改变 14:50 提醒或自动下单。</p>
      </div>
    </details>
  </section>
</template>

<style scoped>
.planner {
  padding: 16px;
  font-size: 13px;
}

.planner.standalone {
  padding: 18px 16px;
}

.plan-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  font-size: 15px;
  color: var(--ink);
}

.calc-badge {
  width: 28px;
  height: 28px;
  border-radius: 9px;
  background: var(--brand-soft);
  color: var(--brand);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.tag-hint {
  font-size: 11.5px;
  color: var(--soft);
}

.clear {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--brand);
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--brand-soft);
}

.amount-card {
  margin-top: 12px;
  padding: 12px;
  border-radius: 15px;
  background: var(--surface-subtle);
  border: 1px solid var(--line);
}

.empty-guide {
  margin-top: 12px;
  padding: 13px 14px;
  border-radius: 14px;
  background: var(--surface-tinted);
  border: 1px solid var(--brand-border);
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.eg-icon {
  color: var(--brand);
  flex-shrink: 0;
  margin-top: 2px;
}

.empty-guide b {
  display: block;
  font-size: 13px;
  color: var(--brand-dark);
}

.empty-guide p {
  margin-top: 3px;
  font-size: 12px;
  color: var(--ink-secondary);
  line-height: 1.55;
}

.result {
  margin-top: 12px;
  padding: 13px 14px;
  border-radius: 15px;
  background: linear-gradient(145deg, #ecf9f4 0%, #e4f5ef 100%);
  border: 1px solid var(--brand-border);
  color: var(--brand-dark);
}

.result strong {
  display: block;
  font-size: 16.5px;
  font-weight: 740;
  margin: 6px 0 4px;
  overflow-wrap: anywhere;
}

.result p {
  font-size: 12px;
  color: var(--ink-secondary);
  margin-top: 4px;
}

.cap-meter {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  margin: 8px 0 4px;
}

.cap-meter small {
  font-size: 11px;
  font-weight: 620;
  color: var(--brand);
  white-space: nowrap;
}

.stress-delta {
  margin-top: 9px;
  font-size: 12px;
  color: var(--soft);
}

.invalid {
  margin-top: 8px;
  padding: 8px 11px;
  border-radius: 10px;
  background: var(--up-bg);
  border: 1px solid var(--up-border);
  color: #b91c1c;
  font-size: 12px;
}

.choices {
  margin-top: 10px;
  display: grid;
  gap: 7px;
}

.choice-card {
  width: 100%;
  text-align: left;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 12px;
  border-radius: 13px;
  background: var(--surface-subtle);
  border: 1px solid var(--line);
}

.choice-card.picked {
  background: #fff7f7;
  border-color: var(--up-border);
}

.choice {
  flex: 1;
  min-width: 0;
}

.choice b {
  font-size: 13.5px;
  color: var(--ink);
}

.choice small {
  display: block;
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--soft);
}

.choice-amt {
  font-family: var(--font-num);
  font-size: 13.5px;
  color: var(--soft);
  white-space: nowrap;
}

.choice-card.picked .choice-amt {
  color: var(--up);
  font-weight: 740;
}

.choice-arrow {
  color: var(--muted);
  flex-shrink: 0;
}

.fold-content {
  padding-bottom: 6px;
  font-size: 12px;
  color: var(--soft);
  line-height: 1.6;
}

.fold-content p + p {
  margin-top: 6px;
}

.sub-hd {
  display: block;
  margin-top: 8px;
  color: var(--ink);
}

.alt-row {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 0;
  border-top: 1px dashed var(--line);
  font-size: 12px;
}

.alt-row b {
  color: var(--ink);
}
</style>
