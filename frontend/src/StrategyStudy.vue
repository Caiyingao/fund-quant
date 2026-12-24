<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import study from './research.json'
import { pct, money } from './report'

const cases = {
  full: '完整区间', early: '前段', late: '后段重启', noCash: '满仓起步',
  loss: '初始亏损 25%', reuse: '赎回款复投', slow: '低频调仓', stress: '费用压力',
}
const strategies = [
  ['原规则', '亏损时不卖，按原有盈利保护和现金池规则操作。'],
  ['持有不动', '保留五只基金初始份额和剩余现金。'],
  ['趋势减仓', '按各基金净值及 20、60 日线的位置分三档，转强再分批买回。'],
  ['波动控仓', '用五基等权组合近 20 日波动率调整总仓位，目标年化波动率为 25%。'],
  ['拥挤防守', '在趋势策略上，参考板块走弱或过热时，将对应基金的目标仓位减半。'],
  ['综合策略', '按市场环境及波动率设总预算，五基内按 20 日涨跌排序，板块或重仓偏弱时降低对应权重。'],
  ['低频综合', '沿用综合策略，固定每 20 个交易日检查一次，控制反复交易。'],
  ['分批防守', '五基同步回撤时逐步降低仓位，企稳后分两级恢复。仅模拟，不代替首页建议。'],
]
// The first release has no post-cutoff NAV yet. Later dated builds include this interval.
const forward = study.forward as typeof study.full | null
const selected = shallowRef<keyof typeof cases>('full')
const focus = shallowRef(7)
const period = computed(() => study[selected.value])
const current = computed(() => period.value.results[focus.value])
const timing = computed(() => study.timing[focus.value])
const rolling = computed(() => study.rolling[focus.value])
</script>

<template>
  <section class="panel study">
    <div class="title"><h3>八策略回测</h3><span>仅模拟 · 不参与实盘</span></div>
    <p>五只基金和现金，模拟本金 5 万元。按收盘信号、下一交易日净值成交。样本截至 {{ study.full.end }}。</p>
    <details class="forward">
      <summary>新数据验证 · 2026-12-23 后</summary>
      <p>从研究截止日按同一模拟本金重新起算。沿用已定参数，只统计此后新公布的净值。</p>
      <template v-if="forward">
        <p>截至 {{ forward.end }} · 收益 / 最大回撤</p>
        <div v-for="(r, i) in forward.results" :key="r.mode" class="block">
          <span>{{ strategies[i][0] }}</span><b>{{ pct(r.gain) }}</b><span>{{ pct(r.drawdown) }}</span>
        </div>
      </template>
      <p v-else>等待首个新增净值日，暂无结果。</p>
    </details>
    <label>对照场景
      <select v-model="selected">
        <option v-for="(label, key) in cases" :key="key" :value="key">{{ label }}</option>
      </select>
    </label>
    <p>{{ period.start }} 至 {{ period.end }} · 点选策略看明细</p>
    <div class="metric legend"><span>策略</span><span>收益</span><span>最大回撤</span><span>平均仓位</span></div>
    <button v-for="(r, i) in period.results" :key="r.mode" class="metric" :aria-pressed="focus === i" @click="focus = i">
      <b>{{ strategies[i][0] }}</b>
      <b :class="r.gain > 0 ? 'up' : 'down'">{{ pct(r.gain) }}</b>
      <span>{{ pct(r.drawdown) }}</span><span>{{ r.exposure.toFixed(1) }}%</span>
    </button>
    <div class="focus">
      <b>{{ strategies[focus][0] }}</b>
      <p>{{ strategies[focus][1] }}</p>
      <div class="numbers">
        <span>期末资产<b>{{ money(current.value) }}</b></span>
        <span>模拟费用<b>{{ money(current.fees) }}</b></span>
        <span>最长未创新高<b>{{ current.longest }} 交易日</b></span>
        <span>加仓 / 卖出<b>{{ current.adds }} / {{ current.sells }} 笔</b></span>
      </div>
      <p v-if="current.matureExits">有完整 10 日数据的 {{ current.matureExits }} 笔卖出中，{{ current.rebound }} 笔随后净值上涨。减仓后再次买入 {{ current.reentries }} 次。</p>
      <p>若按相同平均仓位每天再平衡持有五基组合，收益 {{ pct(current.matched.gain) }}，最大回撤 {{ pct(current.matched.drawdown) }}。此为事后对照，未计再平衡成本。</p>
      <details>
        <summary>换个调仓日，结果有多大差别？</summary>
        <p v-if="timing.count > 1">固定主样本，只改变首次调仓日。{{ timing.count }} 种起点的收益范围为 {{ pct(timing.min) }} 至 {{ pct(timing.max) }}，最差回撤 {{ pct(timing.worst) }}。</p>
        <p v-else>此策略没有调仓日偏移测试。</p>
        <p>每 40 个交易日重新建账。以下各段收益互不重叠，均为历史回放。</p>
        <div v-for="part in study.blocks" :key="part.start" class="block">
          <span>{{ part.start.slice(2) }} 至 {{ part.end.slice(2) }}</span>
          <b>{{ pct(part.gains[focus]) }}</b><span>回撤 {{ pct(part.drawdowns[focus]) }}</span>
        </div>
      </details>
      <details>
        <summary>更多指标和滚动对比</summary>
        <p>夏普比率 {{ current.sharpe ?? '—' }} · 卡玛比率 {{ current.calmar ?? '—' }} · 累计双边交易额占本金 {{ current.turnover }}%。短样本年化指标仅供比较。</p>
        <p v-if="current.mature">{{ current.mature }} 笔可评估的加仓中，{{ current.negative10 }} 笔在 10 个交易日后净值低于成交价。</p>
        <p>另以标准场景逐日平移起点，{{ rolling.n }} 个相互重叠的 60 日窗口中，收益高于原规则 {{ rolling.wins }} 次，持平 {{ rolling.ties }} 次，回撤更小 {{ rolling.shallower }} 次。最差窗口收益 {{ pct(rolling.worst) }}。</p>
      </details>
    </div>
    <details>
      <summary>资金、费用和调仓假设</summary>
      <p>起始每只 8,000 元，余款留作现金。原规则每日评估，赎回款单独留存。低频综合每 20 个交易日评估，其他动态策略默认每 5 个交易日评估，赎回款在成交 2 个交易日后才能复用，未满 7 天的份额不卖。模拟可在亏损时减仓。</p>
      <p>后段重新建账。满仓起步时每只 1 万元。复投场景让原规则也能复用到账资金。低频场景将动态策略调为每 20 个交易日评估。压力场景每笔多计 0.1% 成本，赎回款等待 4 个交易日。</p>
      <p>不重建主观定投、历史 14:45 估值或实际成交。区间随定期回测更新，历史收益不代表当前账户收益。</p>
    </details>
  </section>
</template>

<style scoped>
.block { display: flex; justify-content: space-between; column-gap: 6px; flex-wrap: wrap; font-size: 12px; padding: 5px 0; border-top: 1px solid var(--line); }
.study { font-size: 13px; padding: 16px; scroll-margin-top: 12px; }
.title, label { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
.title span, p, .legend, .numbers span { color: var(--soft); font-size: 12px; }
p { margin: 8px 0; line-height: 1.65; }
label { margin-top: 14px; font-weight: 600; }
select { color: var(--teal); background: var(--paper); border-radius: 8px; padding: 8px; max-width: 70%; }
.metric { width: 100%; text-align: right; display: grid; grid-template-columns: 1.15fr 1fr 1.1fr 1fr; gap: 3px; align-items: center; min-height: 44px; border-top: 1px solid var(--line); padding: 0 5px; }
.metric > :first-child { text-align: left; }
.legend { min-height: 32px; }
.metric[aria-pressed=true] { background: #e6f5ec; color: #125b4b; border-radius: 6px; box-shadow: inset 3px 0 var(--teal); }
.focus { margin: 10px 0; padding: 14px; background: var(--paper); border-radius: 12px; }
.numbers { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.numbers b { display: block; color: var(--ink); font-size: 15px; }
summary { padding: 9px 0; }
@media(max-width: 380px){ .study { padding: 11px; font-size: 12px; } .metric { padding: 0 4px; } }
</style>
