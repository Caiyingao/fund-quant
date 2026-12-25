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
const split = computed(() => period.value.attribution.strategy)
const labels: Record<string, string> = {
  fixedDca: '固定定投', indexDca: '双指数定投', multiDca: '五指数定投',
  base: '现有策略', blendDca: '策略＋双指数', multiBlend: '策略＋五指数',
}
</script>

<template>
  <section class="panel ma500">
    <h3>智能定投参考 · MA500</h3>
    <p>仅研究 · 倍率不改变今日建议、现金池或扣款。</p>
    <template v-if="reference && Array.isArray(reference.missing)">
      <p>{{ reference.day }} 正式净值 · 指数基金按跟踪标的，主动基金按走势匹配。</p>
      <p v-if="reference.missing.length">{{ reference.missing.join('、') }} 日线不全，暂停主动匹配和缺少标的的基金倍率。</p>
      <div class="grid"><span>基金</span><span>参考指数</span><span>依据</span><span>模拟倍率</span></div>
      <div v-for="r in matches" :key="r.code" class="grid">
        <b>{{ r.name.slice(0,4) }}</b>
        <span>{{ r.index ?? '—' }}</span>
        <span>{{ r.match ? (r.match.tracked ? '跟踪标的' : '动态匹配') : '数据不足' }}</span>
        <b>{{ r.match ? r.match.multiple + '×' : '—' }}</b>
      </div>
      <p>{{ eligible.length ? eligible.join('、') + '满足买入趋势条件' : '按正式净值看，五只均未满足买入趋势条件' }}。操作还需核对最新行情、持仓与预算。</p>
      <h4>五个指数离 500 日均线有多远？</h4>
      <div class="grid"><span>指数</span><span>收盘</span><span>均线</span><span>偏离</span></div>
      <div v-for="i in reference.levels" :key="i.name" class="grid">
        <span>{{ i.name }}</span>
        <span>{{ i.close.toFixed(2) }}</span>
        <span>{{ i.ma.toFixed(2) }}</span>
        <strong :class="i.gap < 0 ? 'down' : 'up'">{{ pct(i.gap) }}</strong>
      </div>
      <details>
        <summary>为什么选这个指数？</summary>
        <p>天弘跟踪中证全指通信设备指数，嘉实联接的 ETF 跟踪上证科创板芯片指数。其余三只在五个指数中选择日涨跌相关系数平均值最高的一个。至少需要连续 120 日收益，240 日数据不全时只用 60 和 120 日。</p>
        <div class="grid"><span>相关系数</span><span>60 日</span><span>120 日</span><span>240 日</span></div>
        <div v-for="r in matches" :key="r.code" class="grid">
          <span>{{ r.name.slice(0,4) }}</span>
          <span v-for="n in [60,120,240]" :key="n">{{ r.match?.correlations[n]?.toFixed(3) ?? '—' }}</span>
        </div>
        <p>低于均线超过 10%、20%、30% 分别模拟 1.2、1.5、2 倍。高于均线超过 10%、20% 分别为 0.7、0.5 倍，其余为 1 倍。偏离较大也可能继续下跌。</p>
      </details>
    </template>
    <p v-else>五指数报告尚未就绪，暂不提供倍率。下方保留带日期的历史结果。</p>
    <h4>六组同预算回测</h4>
    <p>双指数按 120 日相关性在创业板指、中证500 中选择。五指数加入科创50、科创芯片和通信设备，并区分跟踪标的与动态匹配。</p>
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
    <div class="explain">
      <b>五指数相对双指数，策略期末差额 {{ money(split.delta) }}</b>
      <p>仓位差异 {{ money(split.size) }} · 等额持仓的基金组合差异 {{ money(split.mix) }} · 费用及舍入 {{ money(split.other) }}</p>
      <details>
        <summary>如果投入一样多呢？</summary>
        <p>每天取两版较小的持仓市值，对比同等金额下两组基金的涨跌。多出部分的盈亏归入仓位差异。包含 {{ split.unmatched }} 天一方空仓。只作事后解释。</p>
        <p v-if="period.equalSpend !== null">另看只买不卖的定投。五指数原本比双指数相差 {{ money(period.attribution.dca.delta) }}。把两组追加总额统一至 {{ money(period.commonSpend) }}，按原交易比例缩放、不计份额舍入，五指数比双指数{{ period.equalSpend >= 0 ? '多' : '少' }} {{ money(Math.abs(period.equalSpend)) }}。</p>
      </details>
    </div>
    <p>每组 5 万元，各基金初始 8,000 元，另有 1 万元备用金。未投现金和赎回款计入期末资产。各段独立建账。投入金额不同也会影响收益和回撤。</p>
    <details>
      <summary>看投入节奏、卖出次数与平均仓位</summary>
      <p>前三组每 20 个交易日按剩余预算上限定投，只买不卖。固定组按计划次数平分 1 万元，均线组在此基础上调节。后三组沿用同一套买卖规则，最后两组只调整买入金额。按当时的收盘数据决策，下一交易日成交。</p>
      <div class="grid"><span>方案</span><span>卖出次数</span><span>平均仓位</span><span>期末资产</span></div>
      <div v-for="r in period.results" :key="r.mode" class="grid">
        <span>{{ labels[r.mode] }}</span><span>{{ r.sells }}</span><span>{{ r.exposure.toFixed(1) }}%</span><span>{{ money(r.value) }}</span>
      </div>
    </details>
  </section>
</template>

<style scoped>
.ma500 { padding: 16px; font-size: 13px; margin-bottom: 14px; }
.explain { margin-top: 10px; border-radius: 8px; background: var(--paper); padding: 10px; line-height: 1.5; }
h4 { margin: 16px 0 8px; }
p { font-size: 12px; line-height: 1.65; color: var(--soft); margin: 7px 0; }
.switcher { display: flex; gap: 8px; }
button { flex: 1; background: var(--paper); padding: 9px; border-radius: 8px; }
.grid { display: grid; grid-template-columns: 1.35fr 1fr 1fr 1.1fr; gap: 2px; text-align: right; font-size: 12px; font-variant-numeric: tabular-nums; border-bottom: 1px solid var(--line); padding: 8px 0; }
.grid > :first-child { text-align: left; }
summary { padding: 6px 0; color: var(--teal); }
button[aria-pressed=true] { color: white; background: var(--teal); }
@media(max-width: 390px) { .ma500 { padding: 11px; } .grid { font-size: 11px; } }
</style>
