<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronRight, Calculator } from '@lucide/vue'
import { parseBudget, planBuys, type DecisionRow, type Market } from './conditions'
import type { HoldingsFile } from './portfolio'
import { money } from './report'

const props = defineProps<{ rows: DecisionRow[]; portfolio: HoldingsFile; market: Market }>()
defineEmits<{ select: [code: string] }>()
const input = ref('')
const limit = computed(() => parseBudget(input.value))
const plan = computed(() => limit.value === null ? null : planBuys(props.rows, props.portfolio, props.market, limit.value))
const dates = computed(() => [...new Set(props.rows.map(r => r.fund.latest))].join('、'))
</script>

<template>
  <section class="planner" aria-labelledby="plan-title">
    <div class="plan-top">
      <label id="plan-title" for="day-budget"><Calculator :size="16" />今日加仓试算</label>
      <button v-if="input" class="clear" @click="input = ''">清空</button>
      <span v-else>只试算，不记账</span>
    </div>
    <div class="inputs">
      <div class="field">
        <span>¥</span>
        <input id="day-budget" v-model="input" type="text" inputmode="decimal" autocomplete="off"
          placeholder="今天最多加多少" aria-label="今日加仓总预算（元）" :aria-invalid="!!input && limit === null" />
      </div>
      <button v-for="v in [500, 1000, 2000]" :key="v" class="preset" :aria-pressed="limit === v"
        @click="input = String(v)">{{ v }}</button>
    </div>
    <p v-if="input && !plan" class="invalid" role="alert">请输入大于 0 的金额，最多两位小数。</p>
    <template v-if="plan">
      <div class="result" aria-live="polite">
        <div class="plan-top">
          <b>{{ plan.blocked ? '暂停试算' : plan.preview ? '净值预案 · 仅供参考' : '盘中试算' }}</b>
          <span v-if="plan.expires">有效至 {{ plan.expires.slice(11, 19) }}</span>
          <span v-else>{{ market.status }}</span>
        </div>
        <strong v-if="plan.blocked">{{ plan.blocked }}</strong>
        <strong v-else-if="plan.committed >= (limit ?? 0)">今日额度已用完</strong>
        <strong v-else-if="plan.total">可分配 {{ money(plan.total) }} · 留存 {{ money(plan.remaining) }}</strong>
        <strong v-else>暂不加仓 · 留存 {{ money(plan.remaining) }}</strong>
        <p v-if="plan.committed">已从现金池扣除及待确认买入共 {{ money(plan.committed) }}。</p>
        <p v-if="plan.preview && !plan.blocked">依据 {{ dates }} 正式净值。交易时段请重新核对行情。</p>
        <p v-if="plan.total && plan.cashPool > (portfolio.cashPool ?? 0)">含假设资金 {{ money(plan.cashPool - (portfolio.cashPool ?? 0)) }}，不与原方案叠加。</p>
        <p v-if="!plan.blocked">按资金池 {{ money(plan.cashPool) }} 试算，风控上限 {{ money(plan.ceiling) }}。</p>
      </div>
      <div v-if="!plan.blocked" class="choices">
        <button v-for="(item, i) in plan.items" :key="item.code" :class="{ picked: item.amount > 0 }"
          @click="$emit('select', item.code)">
          <span class="choice">
            <b>{{ item.amount ? (i + 1) + '. ' : '' }}{{ item.name }}</b>
            <small>{{ item.reason }}</small>
          </span>
          <b>{{ item.amount ? money(item.amount) : '暂不加' }}</b>
          <ChevronRight :size="14" />
        </button>
      </div>
      <details>
        <summary>金额怎么算？</summary>
        <p>输入今天的总上限，包含已有现金池。现金池不够时，差额只作假设资金，不修改持仓。已用现金池和待确认买入占用额度，未登记的买入请自行从预算扣除。</p>
        <p>先看趋势转强，再看初步企稳，同档优先近 20 日表现更强的基金。按试算资金池的 20% 或 10% 分配，高波动减半。单日总额不超过 30%，近 20 个交易日不超过 50%，加仓后单只成本占比不超过 30%，单笔至少 10 元。</p>
        <p>试算和原现金池方案不能相加。金额仅在本页使用，不会改变 14:50 提醒或自动下单。</p>
      </details>
    </template>
  </section>
</template>

<style scoped>
.planner { padding: 13px 16px; border-bottom: 1px solid var(--line); font-size: 13px; }
.plan-top, label, .inputs, .field, .choices button { display: flex; gap: 6px; align-items: center; }
.plan-top { justify-content: space-between; flex-wrap: wrap; }
.plan-top span, p, small { font-size: 12px; color: var(--soft); }
label { font-weight: 650; font-size: 14px; }
label svg, .clear, summary, .picked > b { color: var(--teal); }
.inputs { margin-top: 9px; }
.field { flex: 1; min-width: 0; height: 40px; border: 1px solid #cadbd4; border-radius: 9px; padding: 0 9px; }
.field:focus-within { border-color: var(--teal); box-shadow: 0 0 0 2px #14796719; }
input { padding: 0; min-width: 0; width: 100%; border: 0; color: var(--ink); font: inherit; font-size: 16px; outline: none; }
input::placeholder { font-size: 13px; }
.preset { padding: 0 10px; height: 40px; background: var(--paper); border-radius: 8px; font-weight: 600; }
.preset[aria-pressed=true] { color: white; background: var(--teal); }
.result { padding: 10px 12px; background: #ecf6ef; color: #175745; margin-top: 10px; border-radius: 10px; }
.result strong { display: block; font-size: 16px; margin: 5px 0; overflow-wrap: anywhere; }
.invalid { color: #963527; margin-top: 6px; }
.choices button { width: 100%; text-align: left; padding: 10px 0; border-bottom: 1px solid var(--line); }
.choice { flex: 1; min-width: 0; }
.choices button > b { max-width: 40%; overflow-wrap: anywhere; }
small { display: block; margin-top: 2px; }
summary { margin-top: 9px; cursor: pointer; }
details p { margin-top: 6px; }
@media (max-width: 400px) {
  .planner { padding: 11px; }
  .preset { padding: 0 7px; font-size: 12px; }
  .inputs { gap: 4px; }
  .field { padding: 0 5px; gap: 3px; }
  input::placeholder { font-size: 11.5px; }
}
</style>
