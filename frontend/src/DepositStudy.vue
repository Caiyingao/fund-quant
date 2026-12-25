<script setup lang="ts">
import { computed, ref } from 'vue'
import { money, pct, signedMoney } from './report'
import study from './research.json'

const { full, stress, blocks } = study.deposits
const cases = [full, stress, ...blocks]
const selected = ref(0)
const period = computed(() => cases[selected.value])
const labels: Record<string, string> = {
  hold: '持有不动', depositDca: '到账平分', base: '原规则', limited: '同向限额', half: '每笔减半',
}
</script>

<template>
  <section class="panel deposits">
    <h3>不定期加钱，怎么分配？</h3>
    <p>固定五只基金，模拟起始浮亏 25%。按 24 种到账安排重复同一段行情。下面展示各项中位数，仅供研究。</p>
    <div class="periods">
      <button v-for="(p,i) in cases" :key="i" :aria-pressed="selected === i" @click="selected = i">
        {{ i === 0 ? '全程' : i === 1 ? '加费用' : '第 ' + (i-1) + ' 段' }}
      </button>
    </div>
    <p>{{ period.start }} 至 {{ period.end }}</p>
    <div class="line"><span>方案</span><span>收益</span><span>最大回撤</span><span>追加投入</span></div>
    <div v-for="r in period.results" :key="r.label" class="line">
      <b>{{ labels[r.label] }}</b><span>{{ pct(r.gain) }}</span>
      <span>{{ pct(r.drawdown) }}</span><span>{{ money(r.spent) }}</span>
    </div>
    <div class="compare">
      <b>限制同向加仓后，期末资产差多少？</b>
      <div>对比原规则 <strong>{{ signedMoney(period.medianDelta) }}</strong></div>
      <div>对比每笔减半 <strong>{{ signedMoney(period.vsHalf) }}</strong></div>
    </div>
    <details>
      <summary>看限制规则和对照条件</summary>
      <p>原规则按每日可用资金评估。同向限额按信号日的参考指数分组，限制新增买入后该组不超过基金市值的 55%。超额留现金，不卖已有份额。每笔减半组只把每次原定买入金额减半，仍需满 10 元。</p>
      <p>每次重置为五只各 8,000 元市值，另有 1 万元等待分十次到账，未到账的钱计入总资产且不可用。到账平分组将每笔钱平分给五只，不卖出。收盘决策，下一交易日按净值成交。加费用场景每笔另扣 0.2%。</p>
      <p>相对原规则，同向限额在 {{ period.wins }} 种安排下期末更高，{{ period.ties }} 种相同，{{ period.shallower }} 种回撤更小。差额先按相同到账安排配对再取中位数。各段独立建账，不能把 24 种安排当作未来胜率。</p>
    </details>
  </section>
</template>

<style scoped>
.deposits { padding: 14px; font-size: 13px; margin-bottom: 14px; }
p { color: var(--soft); font-size: 12px; line-height: 1.65; margin: 8px 0; }
.periods { display: flex; flex-wrap: wrap; gap: 5px; }
button { flex: 1; min-width: 50px; background: var(--paper); padding: 10px 0; border-radius: 8px; font-size: 12px; }
button[aria-pressed=true] { color: white; background: var(--teal); }
.line { display: grid; grid-template-columns: 1.05fr 1fr 1fr 1.35fr; font-size: clamp(11px, 3vw, 12px); padding: 8px 0; border-bottom: 1px solid var(--line); font-variant-numeric: tabular-nums; text-align: right; }
.line :first-child { text-align: left; }
.compare { background: var(--paper); border-radius: 9px; margin: 12px 0 4px; padding: 10px; font-size: 12px; }
.compare div { display: flex; justify-content: space-between; gap: 6px; padding-top: 7px; }
summary { padding: 8px 0; color: var(--teal); }
</style>
