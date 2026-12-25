<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import study from './research.json'
import { pct } from './report'

const loss = study.lossStudy
const cases = [
  { name: '完整区间', data: loss.full },
  { name: '起始亏 25%', data: loss.underwater },
  { name: '再加费用', data: loss.stress },
]
const selected = shallowRef(0)
const period = computed(() => cases[selected.value].data)
const variants = { hold: '持有', base: '原规则', trim: '亏损减仓' } as const
const improved = loss.blocks.filter(b => b.trim.drawdown > b.base.drawdown).length
const worse = loss.blocks.filter(b => b.trim.gain < b.base.gain).length
const delta = (a: number, b: number) => (a - b).toFixed(2)
</script>

<template>
  <section class="panel r-card">
    <div class="r-head">
      <div>
        <span class="r-kicker">亏损期两成减仓模拟 · 仅研究不实盘</span>
        <h3 class="r-title">亏损减仓能少跌多少？</h3>
      </div>
      <span class="r-badge neutral">已证伪对照</span>
    </div>

    <p class="r-note">亏损达 20%，连续 10 天净值低于 20 日线且 20 日线低于 60 日线时，最多减掉该基金两成份额。回本前只减一次。</p>

    <div class="r-seg solid" role="group" aria-label="选择亏损减仓情景">
      <button
        v-for="(c, i) in cases"
        :key="c.name"
        type="button"
        class="r-seg-btn"
        :aria-pressed="i === selected"
        @click="selected = i"
      >
        {{ c.name }}
      </button>
    </div>

    <p class="r-note">{{ period.start }} 至 {{ period.end }} · {{ period.sessions }} 个交易日区间</p>
    <div class="r-tbl-row r-tbl-head r-cols-4">
      <span>方案</span>
      <span>收益</span>
      <span>最大回撤</span>
      <span>平均仓位</span>
    </div>
    <div v-for="(label, key) in variants" :key="key" class="r-tbl-row r-cols-4">
      <b>{{ label }}</b>
      <span :class="period[key].gain > 0 ? 'up' : period[key].gain < 0 ? 'down' : ''">{{ pct(period[key].gain) }}</span>
      <span>{{ pct(period[key].drawdown) }}</span>
      <span>{{ period[key].exposure.toFixed(1) }}%</span>
    </div>

    <div class="r-box">
      <p class="r-note flush">
        相对原规则，减仓后收益变化 <b>{{ delta(period.trim.gain, period.base.gain) }}</b> 个百分点，最大回撤幅度变化 <b>{{ delta(period.base.drawdown, period.trim.drawdown) }}</b> 个百分点。最长未创新高从 {{ period.base.longest }} 天变为 {{ period.trim.longest }} 天。
      </p>
    </div>

    <p v-if="selected" class="r-note">五只均已加入，模拟起点有 25% 浮亏，收益从起点市值计算。{{ selected === 2 ? '每笔另扣 0.2% 费用。' : '' }}</p>
    <p v-else class="r-note">起始三只，天弘于 {{ loss.joins[1].day }} 加入，财通于 {{ loss.joins[0].day }} 加入。各留 8,000 元，另有 1 万元现金。仅用历史净值，不含盘中估算。</p>

    <details class="r-fold">
      <summary class="r-fold-sum">查看 {{ loss.blocks.length }} 段独立建账结果</summary>
      <div class="r-fold-body">
        <p class="r-note">每 120 个交易日重新建账，收益不相加。减仓后 {{ improved }} 段回撤减轻，{{ worse }} 段收益降低。下表为减仓相对原规则的变化，单位为百分点，回撤幅度为负表示改善。</p>
        <div class="r-tbl-row r-tbl-head r-cols-4">
          <span>起点</span>
          <span>减仓次数</span>
          <span>收益变化</span>
          <span>回撤幅度</span>
        </div>
        <div v-for="p in loss.blocks" :key="p.start" class="r-tbl-row r-cols-4">
          <span>{{ p.start.slice(2) }}</span>
          <span>{{ p.trim.cuts }}</span>
          <span>{{ delta(p.trim.gain, p.base.gain) }}</span>
          <span>{{ delta(p.base.drawdown, p.trim.drawdown) }}</span>
        </div>
      </div>
    </details>
  </section>
</template>

<style scoped>
.flush {
  margin: 0;
}
</style>
