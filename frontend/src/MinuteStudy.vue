<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import study from './minute-study.json'
import { shortNames } from './conditions'
import { pct } from './report'

const { comparison, original } = study.diagnostics
const hk = comparison.find(r => r.code === '016874')?.hk
const trial = study.full.results.find(r => r.time === '14:45')!
const periods = [study.full, study.early, study.late, study.flat]
const selected = shallowRef(0)
const period = computed(() => periods[selected.value])
const leaders = computed(() => {
  const rows = period.value.results
  const gain = Math.max(...rows.map(r => r.gain))
  const mae = Math.min(...rows.map(r => r.mae))
  return { gain, mae, best: rows.filter(r => r.gain === gain), accurate: rows.find(r => r.mae === mae)! }
})
const code = shallowRef(study.funds[0].code)
const fund = computed(() => study.funds.find(f => f.code === code.value)!)
</script>

<template>
  <section class="panel r-card-flush">
    <div class="r-hero">
      <span class="r-hero-kicker">分时回测 · {{ study.days }} 个交易日行情</span>
      <h3 class="r-hero-title">几点做决定更合适？</h3>
      <p class="r-hero-desc">保留 14:45 估算、14:50 提醒。更晚的估值通常更接近收盘，但模拟收益排名随起点和成本变化。</p>
    </div>

    <div class="r-body">
      <details class="r-fold top-fold" open>
        <summary class="r-fold-sum">财通和广发 · 14:45 估值对照</summary>
        <div class="r-fold-body">
          <p class="r-note">同一天对比正式净值，平均误差越小越好，单位为百分点。后 30% 按各自可比日切分。</p>
          <div class="r-tbl-row r-tbl-head r-cols-5">
            <span>基金</span>
            <span>天数</span>
            <span>原估值</span>
            <span>新估值</span>
            <span>后30%</span>
          </div>
          <div v-for="r in comparison" :key="r.code" class="r-tbl-row r-cols-5">
            <b>{{ shortNames[r.code].slice(0, 2) }}</b>
            <span>{{ r.full.count }}</span>
            <span>{{ r.full.old.mae.toFixed(3) }}</span>
            <b :class="{ 'best-val': r.full.current.mae < r.full.old.mae }">{{ r.full.current.mae.toFixed(3) }}</b>
            <span>{{ r.late.current.mae.toFixed(3) }}</span>
          </div>
          <p v-if="hk" class="r-note">广发有 {{ hk.count }} 天用到港股分时（{{ hk.start }} 至 {{ hk.end }}）。同一新模型补入港股后，误差从 {{ hk.mainland.mae.toFixed(3) }} 变为 {{ hk.current.mae.toFixed(3) }}。</p>
          <p v-for="r in comparison" :key="r.code" class="r-note">
            {{ shortNames[r.code].slice(0, 2) }}最近 {{ r.recent.count }} 个可比日，平均误差 {{ r.recent.old.mae.toFixed(3) }} → {{ r.recent.current.mae.toFixed(3) }}，90% 分位误差 {{ r.recent.old.p90.toFixed(3) }} → {{ r.recent.current.p90.toFixed(3) }}。
          </p>
          <p class="r-note">
            新估值用于展示涨跌和盈亏。若直接用于买卖，五基全程模拟收益从 {{ pct(original.gain) }} 变为 {{ pct(trial.gain) }}，最大回撤从 {{ pct(original.drawdown) }} 变为 {{ pct(trial.drawdown) }}。实际建议沿用原模型。
          </p>
        </div>
      </details>

      <h4 class="r-subtitle">假如用新估值做决策</h4>
      <div class="r-seg solid" role="group" aria-label="切换回测情景">
        <button
          v-for="(label, i) in ['全程', '前 70%', '后 30%', '平本起步']"
          :key="label"
          type="button"
          class="r-seg-btn"
          :aria-pressed="selected === i"
          @click="selected = i"
        >
          {{ label }}
        </button>
      </div>
      <p class="r-note">{{ period.start }} 至 {{ period.end }} · 起始浮亏 {{ period.loss * 100 }}%</p>

      <div class="leader-grid">
        <div class="r-metric-tile">
          <span>估值误差最小</span>
          <b class="best-val">{{ leaders.accurate.time }}</b>
        </div>
        <div class="r-metric-tile">
          <span>区间收益最高</span>
          <b class="best-val">{{ leaders.best.length === 1 ? leaders.best[0].time : leaders.best.length + ' 个时点并列' }}</b>
        </div>
      </div>

      <div class="r-tbl-row r-tbl-head r-cols-5">
        <span>时点</span>
        <span>平均误差</span>
        <span>收益</span>
        <span>回撤</span>
        <span>买/卖</span>
      </div>
      <div
        v-for="r in period.results"
        :key="r.time"
        class="r-tbl-row r-cols-5"
        :class="{ anchor: r.time === '14:45' }"
      >
        <b>{{ r.time }}</b>
        <b :class="{ 'best-val': r.mae === leaders.mae }">{{ r.mae.toFixed(3) }}</b>
        <b :class="r.gain === leaders.gain ? 'best-val' : r.gain > 0 ? 'up' : r.gain < 0 ? 'down' : ''">{{ pct(r.gain) }}</b>
        <span>{{ pct(r.drawdown) }}</span>
        <span>{{ r.buys }}/{{ r.sells }}</span>
      </div>
      <p class="r-note">五基共同可比 {{ period.paired }} 天，平均绝对误差单位为百分点。原份额持有不动的同期收益为 {{ pct(period.results[0].passive) }}。</p>

      <details class="r-fold">
        <summary class="r-fold-sum">逐只查看六个时点的估值误差</summary>
        <div class="r-fold-body">
          <select v-model="code" class="r-select" aria-label="分时回测基金">
            <option v-for="f in study.funds" :key="f.code" :value="f.code">{{ shortNames[f.code] }} · {{ f.code }}</option>
          </select>
          <p class="r-note">单只最长可用区间 · {{ fund.start }} 至 {{ fund.end }}（{{ fund.count }} 个完整日，其中 {{ fund.hybrid }} 天使用重仓股融合模型）</p>
          <div class="r-tbl-row r-tbl-head r-cols-3">
            <span>时点</span>
            <span>平均绝对误差</span>
            <span>90% 误差分位</span>
          </div>
          <div v-for="r in fund.results" :key="r.time" class="r-tbl-row r-cols-3">
            <b>{{ r.time }}</b>
            <span>{{ r.mae.toFixed(3) }}</span>
            <span>{{ r.p90.toFixed(3) }}</span>
          </div>
        </div>
      </details>

      <details class="r-fold">
        <summary class="r-fold-sum">换个起点还有效吗？</summary>
        <div class="r-fold-body">
          <p class="r-note">每隔 10 个交易日重新建仓，模拟 60 天。共 {{ study.rolling.windows }} 个重叠区间，{{ study.rolling.tied }} 个区间并列第一。以下为各时点单独第一的次数，不能换算成未来胜率。</p>
          <div v-for="(n, i) in study.rolling.wins" :key="i" class="score-row">
            <span class="num">{{ study.full.results[i].time }}</span>
            <div class="r-bar-track">
              <div class="r-bar-fill" :style="{ width: Math.min(100, (n / Math.max(1, study.rolling.windows)) * 100) + '%' }" />
            </div>
            <b class="num">{{ n }} 次</b>
          </div>
        </div>
      </details>

      <details class="r-fold">
        <summary class="r-fold-sum">数据来源和模拟假设</summary>
        <div class="r-fold-body">
          <p class="r-note">{{ study.start }} 至 {{ study.end }} · 通达信 7 只 ETF 分时，腾讯日线核对昨收，新浪五分钟线抽查时点。BaoStock 提供 {{ study.diagnostics.stocks }} 只披露重仓股的 A 股五分钟线。广发部分日期另有 Yahoo Finance 港股五分钟线，按腾讯港股上一交易日收盘价计算涨跌。季报日期按披露期限估计。</p>
          <p class="r-note">每只需要前 101 个连续净值，财通成立较晚。每次起始五只各 8,000 元市值，另有 10,000 元现金，各时段独立建账。信号只看此前净值和当时行情，按当日正式净值模拟成交，扣赎回费，卖出资金不再投入。低质量或缺行情不操作。</p>
          <p class="r-note">这是历史回放，未计网络延迟、额度与提交失败。与真实尾盘记录分开，研究日期不会随普通刷新变化。</p>
        </div>
      </details>
    </div>
  </section>
</template>

<style scoped>
.top-fold {
  border-top: 0;
  margin-top: 0;
}

.leader-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin: 10px 0;
}

.best-val {
  color: var(--brand) !important;
}

.score-row {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) 42px;
  align-items: center;
  gap: 8px;
  margin: 8px 0;
  font-size: 12px;
}

.score-row b {
  text-align: right;
  color: var(--ink);
}
</style>
