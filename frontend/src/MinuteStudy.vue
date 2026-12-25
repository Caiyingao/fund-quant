<script setup lang="ts">
import { computed, ref } from 'vue'
import study from './minute-study.json'
import { shortNames } from './conditions'
import { pct } from './report'

const { comparison, original } = study.diagnostics
const hk = comparison.find(r => r.code === '016874')?.hk
const trial = study.full.results.find(r => r.time === '14:45')!
const periods = [study.full, study.early, study.late, study.flat]
const selected = ref(0)
const period = computed(() => periods[selected.value])
const leaders = computed(() => {
  const rows = period.value.results
  const gain = Math.max(...rows.map(r => r.gain))
  const mae = Math.min(...rows.map(r => r.mae))
  return { gain, mae, best: rows.filter(r => r.gain === gain), accurate: rows.find(r => r.mae === mae)! }
})
const code = ref(study.funds[0].code)
const fund = computed(() => study.funds.find(f => f.code === code.value)!)
</script>

<template>
  <section class="panel minute-study">
    <div class="intro">
      <span>分时回测 · {{ study.days }} 个交易日行情</span>
      <h3>几点做决定更合适？</h3>
      <p>保留 14:45 估算、14:50 提醒。更晚的估值通常更接近收盘，但模拟收益排名随起点和成本变化。</p>
    </div>
    <div class="inner">
      <details open>
        <summary>财通和广发 · 14:45 估值对照</summary>
        <p>同一天对比正式净值，平均误差越小越好，单位为百分点。后 30% 按各自可比日切分。</p>
        <table>
          <thead><tr><th>基金</th><th>天数</th><th>原估值</th><th>新估值</th><th>后 30% 新估值</th></tr></thead>
          <tbody>
            <tr v-for="r in comparison" :key="r.code">
              <th>{{ shortNames[r.code].slice(0, 2) }}</th><td>{{ r.full.count }}</td>
              <td>{{ r.full.old.mae.toFixed(3) }}</td>
              <td :class="{ best: r.full.current.mae < r.full.old.mae }">{{ r.full.current.mae.toFixed(3) }}</td>
              <td>{{ r.late.current.mae.toFixed(3) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="hk">广发有 {{ hk.count }} 天用到港股分时（{{ hk.start }} 至 {{ hk.end }}）。同一新模型补入港股后，误差从 {{ hk.mainland.mae.toFixed(3) }} 变为 {{ hk.current.mae.toFixed(3) }}。</p>
        <p v-for="r in comparison" :key="r.code">{{ shortNames[r.code].slice(0, 2) }}最近 {{ r.recent.count }} 个可比日，平均误差 {{ r.recent.old.mae.toFixed(3) }} → {{ r.recent.current.mae.toFixed(3) }}，90% 分位误差 {{ r.recent.old.p90.toFixed(3) }} → {{ r.recent.current.p90.toFixed(3) }}。</p>
        <p>新估值用于展示涨跌和盈亏。若直接用于买卖，五基全程模拟收益从 {{ pct(original.gain) }} 变为 {{ pct(trial.gain) }}，最大回撤从 {{ pct(original.drawdown) }} 变为 {{ pct(trial.drawdown) }}。实际建议沿用原模型。</p>
      </details>
      <h4>假如用新估值做决策</h4>
      <div class="tabs" aria-label="切换回测情景">
        <button v-for="(label,i) in ['全程', '前 70%', '后 30%', '平本起步']" :key="label"
          :aria-pressed="selected === i" @click="selected = i">{{ label }}</button>
      </div>
      <p>{{ period.start }} 至 {{ period.end }} · 起始浮亏 {{ period.loss * 100 }}%</p>
      <div class="leaders">
        <div>估值误差最小<b>{{ leaders.accurate.time }}</b></div>
        <div>区间收益最高<b>{{ leaders.best.length === 1 ? leaders.best[0].time : leaders.best.length + ' 个时点并列' }}</b></div>
      </div>
      <table>
        <thead><tr><th>时点</th><th>平均误差</th><th>收益</th><th>最大回撤</th><th>买 / 卖</th></tr></thead>
        <tbody>
          <tr v-for="r in period.results" :key="r.time" :class="{ anchor: r.time === '14:45' }">
            <th>{{ r.time }}</th><td :class="{ best: r.mae === leaders.mae }">{{ r.mae.toFixed(3) }}</td>
            <td :class="{ best: r.gain === leaders.gain }">{{ pct(r.gain) }}</td>
            <td>{{ pct(r.drawdown) }}</td><td>{{ r.buys }} / {{ r.sells }}</td>
          </tr>
        </tbody>
      </table>
      <p>五基共同可比 {{ period.paired }} 天，平均绝对误差单位为百分点。原份额持有不动的同期收益为 {{ pct(period.results[0].passive) }}。</p>
      <details>
        <summary>逐只查看六个时点的估值误差</summary>
        <select v-model="code" aria-label="分时回测基金">
          <option v-for="f in study.funds" :key="f.code" :value="f.code">{{ shortNames[f.code] }} · {{ f.code }}</option>
        </select>
        <p>单只最长可用区间 · {{ fund.start }} 至 {{ fund.end }}<br>{{ fund.count }} 个完整日，其中 {{ fund.hybrid }} 天使用重仓股融合模型。</p>
        <table>
          <thead><tr><th>时点</th><th>平均绝对误差</th><th>90% 误差分位</th></tr></thead>
          <tbody><tr v-for="r in fund.results" :key="r.time"><th>{{ r.time }}</th><td>{{ r.mae.toFixed(3) }}</td><td>{{ r.p90.toFixed(3) }}</td></tr></tbody>
        </table>
      </details>
      <details>
        <summary>换个起点还有效吗？</summary>
        <p>每隔 10 个交易日重新建仓，模拟 60 天。共 {{ study.rolling.windows }} 个重叠区间，{{ study.rolling.tied }} 个区间并列第一。以下为各时点单独第一的次数，不能换算成未来胜率。</p>
        <div v-for="(n,i) in study.rolling.wins" :key="i" class="score">
          <span>{{ study.full.results[i].time }}</span>
          <meter :value="n" :max="study.rolling.windows" :aria-label="study.full.results[i].time"></meter>
          <b>{{ n }} 次</b>
        </div>
      </details>
      <details>
        <summary>数据来源和模拟假设</summary>
        <p>{{ study.start }} 至 {{ study.end }} · 通达信 7 只 ETF 分时，腾讯日线核对昨收，新浪五分钟线抽查时点。BaoStock 提供 {{ study.diagnostics.stocks }} 只披露重仓股的 A 股五分钟线。广发部分日期另有 Yahoo Finance 港股五分钟线，按腾讯港股上一交易日收盘价计算涨跌。季报日期按披露期限估计。</p>
        <p>每只需要前 101 个连续净值，财通成立较晚。每次起始五只各 8,000 元市值，另有 10,000 元现金，各时段独立建账。信号只看此前净值和当时行情，按当日正式净值模拟成交，扣赎回费，卖出资金不再投入。低质量或缺行情不操作。</p>
        <p>这是历史回放，未计网络延迟、额度与提交失败。与真实尾盘记录分开，研究日期不会随普通刷新变化。</p>
      </details>
    </div>
  </section>
</template>

<style scoped>
.minute-study { min-width: 0; font-size: 13px; }
.intro { background: #123f39; color: #e9faf3; padding: 16px; }
.intro span { font-size: 12px; color: #a6e6d2; }
h3 { font-size: 19px; margin: 5px 0; }
p { line-height: 1.65; margin: 8px 0; font-size: 12px; }
.inner { padding: 14px; }
.inner p { color: var(--soft); }
.tabs, .leaders { display: flex; gap: 5px; }
.tabs button { flex: 1; min-height: 38px; padding: 4px 0; font-size: 12px; background: var(--paper); border-radius: 8px; }
.tabs button[aria-pressed=true] { background: var(--teal); color: white; }
.leaders div { flex: 1; padding: 10px; border: 1px solid var(--line); border-radius: 10px; font-size: 12px; }
.leaders b { display: block; color: var(--teal); font-size: 16px; margin-top: 3px; }
table { width: 100%; border-collapse: collapse; font-size: clamp(11px, 3vw, 13px); font-variant-numeric: tabular-nums; }
td, th { text-align: right; padding: 9px 0; border-bottom: 1px solid var(--line); }
th:first-child { text-align: left; }
thead { color: var(--soft); }
.best, summary { color: var(--teal); font-weight: 700; }
.anchor { background: #e7f6ef; color: #14392e; }
details { border-top: 1px solid var(--line); }
summary { padding: 12px 0; cursor: pointer; }
select { width: 100%; padding: 8px; color: inherit; background: var(--paper); border: 1px solid var(--line); border-radius: 7px; }
.score { display: grid; grid-template-columns: 44px 1fr 40px; align-items: center; gap: 6px; margin: 7px 0; }
meter { width: 100%; }
</style>
