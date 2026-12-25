<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { money, pct, signedMoney } from './report'
import study from './research.json'

const { full, stress, blocks } = study.deposits
const cases = [full, stress, ...blocks]
const selected = shallowRef(0)
const period = computed(() => cases[selected.value])
const labels: Record<string, string> = {
  hold: '持有不动',
  depositDca: '到账平分',
  base: '原规则',
  limited: '同向限额',
  half: '每笔减半',
}
</script>

<template>
  <section class="panel r-card">
    <div class="r-head">
      <div>
        <span class="r-kicker">24 种到账安排配对对照 · 起始浮亏 25%</span>
        <h3 class="r-title">不定期加钱，怎么分配？</h3>
      </div>
      <span class="r-badge neutral">仅供研究</span>
    </div>

    <p class="r-note">固定五只基金，按 24 种到账安排重复同一段行情。下表展示各项中位数。</p>

    <div class="r-seg" role="group" aria-label="选择到账场景">
      <button
        v-for="(p, i) in cases"
        :key="i"
        type="button"
        class="r-seg-btn"
        :aria-pressed="selected === i"
        @click="selected = i"
      >
        {{ i === 0 ? '全程' : i === 1 ? '加费用' : '第 ' + (i - 1) + ' 段' }}
      </button>
    </div>

    <p class="r-note">{{ period.start }} 至 {{ period.end }}</p>
    <div class="r-tbl-row r-tbl-head r-cols-4">
      <span>方案</span>
      <span>收益</span>
      <span>最大回撤</span>
      <span>追加投入</span>
    </div>
    <div v-for="r in period.results" :key="r.label" class="r-tbl-row r-cols-4">
      <b>{{ labels[r.label] }}</b>
      <span :class="r.gain > 0 ? 'up' : r.gain < 0 ? 'down' : ''">{{ pct(r.gain) }}</span>
      <span>{{ pct(r.drawdown) }}</span>
      <span>{{ money(r.spent) }}</span>
    </div>

    <div class="r-box">
      <b>限制同向加仓后，期末资产差多少？</b>
      <div class="delta-line">
        <span>对比原规则</span>
        <strong class="num" :class="period.medianDelta > 0 ? 'up' : period.medianDelta < 0 ? 'down' : ''">{{ signedMoney(period.medianDelta) }}</strong>
      </div>
      <div class="delta-line">
        <span>对比每笔减半</span>
        <strong class="num" :class="period.vsHalf > 0 ? 'up' : period.vsHalf < 0 ? 'down' : ''">{{ signedMoney(period.vsHalf) }}</strong>
      </div>
    </div>

    <details class="r-fold">
      <summary class="r-fold-sum">看限制规则和对照条件</summary>
      <div class="r-fold-body">
        <p class="r-note">原规则按每日可用资金评估。同向限额按信号日的参考指数分组，限制新增买入后该组不超过基金市值的 55%。超额留现金，不卖已有份额。每笔减半组只把每次原定买入金额减半，仍需满 10 元。</p>
        <p class="r-note">每次重置为五只各 8,000 元市值，另有 1 万元等待分十次到账，未到账的钱计入总资产且不可用。到账平分组将每笔钱平分给五只，不卖出。收盘决策，下一交易日按净值成交。加费用场景每笔另扣 0.2%。</p>
        <p class="r-note">相对原规则，同向限额在 {{ period.wins }} 种安排下期末更高，{{ period.ties }} 种相同，{{ period.shallower }} 种回撤更小。差额先按相同到账安排配对再取中位数。各段独立建账，不能把 24 种安排当作未来胜率。</p>
      </div>
    </details>
  </section>
</template>

<style scoped>
.delta-line {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding-top: 8px;
  margin-top: 6px;
  border-top: 1px dashed var(--line);
  font-size: 12.5px;
  color: var(--ink-secondary);
}
</style>
