<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ChevronRight, Calculator, Sparkles } from '@lucide/vue'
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
const presets = [500, 1000, 2000, 5000] as const
const limit = computed(() => parseBudget(input.value))
const plan = computed(() => limit.value === null ? null : planBuys(props.rows, props.portfolio, props.market, limit.value))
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
      <div class="field">
        <span class="yen">¥</span>
        <input
          id="day-budget"
          v-model="input"
          type="text"
          inputmode="decimal"
          autocomplete="off"
          placeholder="输入今日最多投入金额"
          aria-label="今日加仓总预算（元）"
          :aria-invalid="!!input && limit === null"
        />
      </div>
      <div class="presets" role="group" aria-label="快捷预算金额">
        <button
          v-for="v in presets"
          :key="v"
          type="button"
          class="preset"
          :aria-pressed="limit === v"
          @click="input = String(v)"
        >
          ¥{{ v }}
        </button>
      </div>
    </div>

    <p v-if="input && !plan" class="invalid" role="alert">请输入大于 0 的金额，最多保留两位小数。</p>

    <div v-if="!input && standalone" class="empty-guide">
      <Sparkles :size="16" class="eg-icon" />
      <div>
        <b>点选上方快捷金额立即试算</b>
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

      <details v-if="!plan.blocked && allocatorPlans.length" class="fold-box" :open="standalone">
        <summary>比较 {{ allocatorPlans.length }} 种分配方案和压力情景</summary>
        <div class="fold-content">
          <div v-for="ap in allocatorPlans" :key="ap.method" class="alt-row">
            <b>{{ ap.label.replace(/（.*）/, '') }}</b>
            <span>投 {{ money(ap.totalAllocated) }} · 留 {{ money(ap.remainingCash) }}<template v-if="ap.afterRisk"> · 波动 {{ ap.afterRisk.annVolPct.toFixed(1) }}%</template></span>
          </div>
          <template v-if="extremeStress">
            <p class="disc">{{ extremeStress.disclaimer }}</p>
            <div v-for="sc in extremeStress.scenarios" :key="sc.id" class="alt-row">
              <span>{{ sc.label }}</span>
              <span class="num">{{ signedMoney(sc.beforeLossYuan) }} → {{ signedMoney(sc.afterLossYuan) }}</span>
            </div>
          </template>
        </div>
      </details>
    </template>

    <details v-if="grouped || stress" class="fold-box">
      <summary>历史压力与同向集中度<template v-if="stress"> · 最差 6 天均值 {{ signedMoney(stress.current.mean) }}</template></summary>
      <div class="fold-content">
        <template v-if="stress">
          <p>按当前持仓重放截至 {{ stress.end }} 的 120 个交易日，最差单日为 {{ stress.current.day }}（{{ signedMoney(stress.current.worst) }}）。</p>
          <p v-if="plan?.total">按试算金额加仓后，最差 6 天均值 {{ signedMoney(stress.after.mean) }}，最差单日 {{ signedMoney(stress.after.worst) }}。</p>
        </template>
        <template v-if="grouped">
          <b class="sub-hd">同向指数集中度（{{ grouped.day }}）</b>
          <div v-for="g in grouped.groups" :key="g.name" class="alt-row">
            <b>{{ g.name }} · {{ g.codes.length }} 只</b>
            <span>{{ g.current }}%<template v-if="plan?.total"> → {{ g.after }}%</template> · 同跌5%约 {{ money(g.shockLoss) }}</span>
          </div>
        </template>
      </div>
    </details>

    <details class="fold-box">
      <summary>试算金额与限额规则</summary>
      <div class="fold-content">
        <p>输入今日总上限（含已有现金池）。先看趋势转强（20%），再看初步企稳（10%），高波动自动减半；单日总额 ≤30%，近 20 日 ≤50%，单只成本占比 ≤30%，单笔 ≥10 元。仅作本地试算，不改变 14:50 提醒或自动下单。</p>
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

.field {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 44px;
  padding: 0 12px;
  border-radius: 12px;
  background: var(--surface);
  border: 1px solid var(--line-strong);
}

.field:focus-within {
  border-color: var(--brand);
  box-shadow: 0 0 0 3px rgba(11, 110, 91, 0.12);
}

.yen {
  font-family: var(--font-num);
  font-size: 18px;
  font-weight: 700;
  color: var(--ink-secondary);
}

input {
  width: 100%;
  min-width: 0;
  border: 0;
  padding: 0;
  background: transparent;
  font-family: var(--font-num);
  font-size: 18px;
  font-weight: 700;
  color: var(--ink);
  outline: none;
}

input::placeholder {
  font-family: var(--font-sans);
  font-size: 13.5px;
  font-weight: 450;
  color: var(--muted);
}

.presets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 7px;
  margin-top: 10px;
}

.preset {
  height: 36px;
  border-radius: 10px;
  background: var(--surface);
  border: 1px solid var(--line);
  font-family: var(--font-num);
  font-size: 13px;
  font-weight: 680;
  color: var(--ink-secondary);
}

.preset[aria-pressed='true'] {
  background: var(--brand);
  border-color: var(--brand);
  color: #fff;
  box-shadow: 0 3px 10px rgba(11, 110, 91, 0.22);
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

.fold-box {
  margin-top: 10px;
  border-top: 1px solid var(--line);
  padding-top: 4px;
}

.fold-box summary {
  font-size: 12.5px;
  font-weight: 640;
  color: var(--brand);
  padding: 8px 0;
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

.disc {
  margin: 6px 0;
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--warn-bg);
  color: #92400e;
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
