<script setup lang="ts">
import { computed, ref } from 'vue'
import { money, pct, type Ma500 } from './report'
import type { DecisionRow } from './conditions'
import study from './research.json'

const props = defineProps<{ reference?: Ma500 | null; rows: DecisionRow[] }>()
const matches = computed(() => props.rows.map(r => {
  const match = props.reference?.matches[r.fund.code]
  const candidate = ['add', 'buy'].includes(r.confirmedAdvice.tone)
  return { code: r.fund.code, name: r.name, match, candidate,
    index: match && props.reference?.levels[match.symbol]?.name }
}))
const eligible = computed(() => matches.value.filter(r => r.candidate).map(r => r.name.slice(0, 4)))
const cases = [study.dca, ...study.dca.blocks]
const selected = ref(0)
const period = computed(() => cases[selected.value])
const labels: Record<string, string> = {
  fixedDca: '固定定投', indexDca: '均线定投', base: '现有策略', blendDca: '现有＋均线',
}
</script>

<template>
  <section class="panel ma500">
    <h3>智能定投参考 · MA500</h3>
    <p>仅研究 · 倍率不改变今日建议、现金池或扣款。</p>
    <template v-if="reference">
      <p>{{ reference.day }} 收盘 · 偏离为指数相对过去 500 个交易日均值的涨跌。</p>
      <div class="indices">
        <div v-for="i in reference.levels" :key="i.name">
          <b>{{ i.name }}</b>
          <strong :class="i.gap < 0 ? 'down' : 'up'">{{ pct(i.gap) }}</strong>
          <span>收盘 {{ i.close.toFixed(2) }}</span>
          <span>均线 {{ i.ma.toFixed(2) }}</span>
        </div>
      </div>
      <div class="grid"><span>基金</span><span>参考指数</span><span>相关性</span><span>倍率</span></div>
      <div v-for="r in matches" :key="r.code" class="grid">
        <span>{{ r.name.slice(0,4) }}</span>
        <span>{{ r.index ?? '—' }}</span>
        <span>{{ r.match?.correlation.toFixed(3) ?? '—' }}</span>
        <b>{{ r.match ? r.match.multiple + '×' : '—' }}</b>
      </div>
      <p>{{ eligible.length ? eligible.join('、') + '满足买入趋势条件' : '按正式净值看，五只均未满足买入趋势条件' }}。操作还需核对最新行情、持仓与预算。</p>
      <details>
        <summary>为什么选这个指数？</summary>
        <p>逐只比较最近 120 个交易日基金和两个指数的日涨跌，选相关性更高的一个。低于均线超过 10%、20%、30% 分别模拟 1.2、1.5、2 倍。高于均线超过 10%、20% 分别为 0.7、0.5 倍，其余为 1 倍。偏离较大也可能继续下跌。</p>
      </details>
    </template>
    <p v-else>指数日线暂未对齐，今日不提供倍率。下方保留带日期的历史结果。</p>
    <h4>四组同预算回测</h4>
    <div class="switcher">
      <button v-for="(c, i) in cases" :key="c.start + c.end" :aria-pressed="selected === i" @click="selected = i">
        {{ i ? '第 ' + i + ' 段' : '全区间' }}
      </button>
    </div>
    <p>{{ period.start }} 至 {{ period.end }} · {{ period.sessions }} 个交易日区间</p>
    <div class="grid"><span>方案</span><span>收益</span><span>最大回撤</span><span>投入备用金</span></div>
    <div v-for="r in period.results" :key="r.mode" class="grid">
      <b>{{ labels[r.mode] }}</b><span>{{ pct(r.gain) }}</span><span>{{ pct(r.drawdown) }}</span><span>{{ money(r.spent) }}</span>
    </div>
    <p>每组 5 万元，各基金初始 8,000 元，另有 1 万元备用金。未投现金和赎回款计入期末资产。各段独立建账。</p>
    <details>
      <summary>看投入节奏、卖出次数与平均仓位</summary>
      <p>前两组每 20 个交易日按剩余预算上限定投，只买不卖。固定组按计划次数平分 1 万元，均线组在此基础上调节。后两组沿用同一套买卖规则，最后一组只调整买入金额。按当时的收盘数据决策，下一交易日成交。</p>
      <div class="grid"><span>方案</span><span>卖出次数</span><span>平均仓位</span><span>期末资产</span></div>
      <div v-for="r in period.results" :key="r.mode" class="grid">
        <span>{{ labels[r.mode] }}</span><span>{{ r.sells }}</span><span>{{ r.exposure.toFixed(1) }}%</span><span>{{ money(r.value) }}</span>
      </div>
    </details>
  </section>
</template>

<style scoped>
.ma500 { padding: 16px; font-size: 13px; margin-bottom: 14px; }
h4 { margin: 16px 0 8px; }
p { font-size: 12px; line-height: 1.65; color: var(--soft); margin: 7px 0; }
.indices, .switcher { display: flex; gap: 8px; }
.indices > div, button { flex: 1; background: var(--paper); padding: 9px; border-radius: 8px; }
.indices strong { display: block; font-size: 20px; margin: 3px 0; }
.indices span { display: block; color: var(--soft); font-size: 12px; }
.grid { display: grid; grid-template-columns: 1.15fr 1fr 1fr 1.25fr; gap: 2px; text-align: right; font-size: 12px; font-variant-numeric: tabular-nums; border-bottom: 1px solid var(--line); padding: 8px 0; }
.grid > :first-child { text-align: left; }
summary { padding: 6px 0; color: var(--teal); }
button[aria-pressed=true] { color: white; background: var(--teal); }
@media(max-width: 390px) { .ma500 { padding: 11px; } .grid { font-size: 10.5px; } }
</style>
