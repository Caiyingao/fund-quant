<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import study from './research.json'
import ValidationPanel from './ValidationPanel.vue'
import { pct, money } from './report'
import { shortNames } from './conditions'

const years = study.twoYears
const cases = {
  full: '五基完整区间',
  early: '前段',
  late: '后段重启',
  noCash: '满仓起步',
  loss: '初始亏损 25%',
  reuse: '赎回款复投',
  slow: '低频调仓',
  stress: '费用压力',
}
const strategies = [
  ['原规则', '亏损时不卖，按原有盈利保护和现金池规则操作。'],
  ['持有不动', '保留五只基金初始份额和剩余现金。'],
  ['趋势减仓', '按各基金净值及 20、60 日线的位置分三档，转强再分批买回。'],
  ['波动控仓', '用可参与基金等权组合近 20 日波动率调整总仓位，目标年化波动率为 25%。'],
  ['拥挤防守', '在趋势策略上，参考板块走弱或过热时，将对应基金的目标仓位减半。'],
  ['综合策略', '按市场环境及波动率设总预算，在可参与基金内按 20 日涨跌排序，板块或重仓偏弱时降低对应权重。'],
  ['低频综合', '沿用综合策略，固定每 20 个交易日检查一次，控制反复交易。'],
  ['分批防守', '组合同步回撤时逐步降低仓位，企稳后分两级恢复。仅模拟，不代替首页建议。'],
  ['动态风控', '上行时更看重涨幅，走弱时更看重低波动。账户回撤触发分级减仓，反弹持续后逐步恢复。只模拟。'],
]
type ForwardPeriod = { end: string; results: { mode: string; gain: number; drawdown: number }[] }
const forward: ForwardPeriod | null = study.forward
const selected = shallowRef<keyof typeof cases>('full')
const spans = { full: '两年全程', early: '前一年', late: '后一年' }
const longView = shallowRef(true)
const span = shallowRef<keyof typeof spans>('full')
const focus = shallowRef(0)
const period = computed(() => longView.value ? years[span.value] : study[selected.value])
const delayed = years.coverage.find(f => f.start > years.full.start)
const blocks = computed(() => longView.value ? years.blocks : study.blocks)
const winning = computed(() => years.blocks.filter(b => b.gains[focus.value] > b.gains[0]).length)
const safer = computed(() => years.blocks.filter(b => b.drawdowns[focus.value] > b.drawdowns[0]).length)
const current = computed(() => period.value.results[focus.value])
const timing = computed(() => study.timing[focus.value])
const rolling = computed(() => study.rolling[focus.value])
</script>

<template>
  <section class="panel r-card study">
    <div class="r-head">
      <div>
        <span class="r-kicker">模拟本金 5 万元 · 统一起点对照</span>
        <h3 class="r-title">九策略回测</h3>
      </div>
      <span class="r-badge neutral">仅模拟 · 不参与实盘</span>
    </div>

    <div class="r-seg solid" role="group" aria-label="切换研究周期">
      <button type="button" class="r-seg-btn" :aria-pressed="longView" @click="longView = true">近两年 · {{ years.full.observations }} 日</button>
      <button type="button" class="r-seg-btn" :aria-pressed="!longView" @click="longView = false">五基同期 · {{ study.observations }} 日</button>
    </div>

    <template v-if="longView">
      <p v-if="delayed" class="r-note">前期仅四只基金。{{ shortNames[delayed.code] }} 的 8,000 元先留现金，{{ delayed.start }} 均线预热完成后入场。</p>
      <div class="r-pills">
        <button v-for="(label, key) in spans" :key="key" type="button" class="r-pill-btn" :aria-pressed="span === key" @click="span = key">{{ label }}</button>
      </div>
      <p v-if="span !== 'full'" class="r-note">按 5 万元独立起算，两段收益不能直接相加。</p>
    </template>
    <label v-else class="case-picker">
      <span>对照场景</span>
      <select v-model="selected" class="r-select pick-select">
        <option v-for="(label, key) in cases" :key="key" :value="key">{{ label }}</option>
      </select>
    </label>

    <p class="r-note">{{ period.start }} 至 {{ period.end }} · 点选任意策略查看详情</p>

    <div class="r-tbl-row r-tbl-head r-cols-4">
      <span>策略</span>
      <span>收益</span>
      <span>最大回撤</span>
      <span>平均仓位</span>
    </div>
    <button
      v-for="(r, i) in period.results"
      :key="r.mode"
      type="button"
      class="r-tbl-row r-cols-4 interactive"
      :aria-pressed="focus === i"
      @click="focus = i"
    >
      <b>{{ strategies[i][0] }}</b>
      <b :class="r.gain > 0 ? 'up' : r.gain < 0 ? 'down' : ''">{{ pct(r.gain) }}</b>
      <span>{{ pct(r.drawdown) }}</span>
      <span>{{ r.exposure.toFixed(1) }}%</span>
    </button>

    <div class="r-box focus-card">
      <div class="r-head">
        <b>{{ strategies[focus][0] }}</b>
        <span class="r-badge" :class="focus === 0 ? '' : 'neutral'">{{ focus === 0 ? '正式基线' : '仅模拟' }}</span>
      </div>
      <p class="r-note">{{ strategies[focus][1] }}</p>
      <div class="num-grid">
        <div class="r-metric-tile"><span>期末资产</span><b>{{ money(current.value) }}</b></div>
        <div class="r-metric-tile"><span>模拟费用</span><b>{{ money(current.fees) }}</b></div>
        <div class="r-metric-tile"><span>最长未创新高</span><b>{{ current.longest }} 日</b></div>
        <div class="r-metric-tile"><span>加仓 / 卖出</span><b>{{ current.adds }} / {{ current.sells }} 笔</b></div>
      </div>
      <p v-if="current.matureExits" class="r-note">有完整 10 日数据的 {{ current.matureExits }} 笔卖出中，{{ current.rebound }} 笔随后净值上涨。减仓后再次买入 {{ current.reentries }} 次。</p>
      <template v-if="longView">
        <p class="r-note">独立起算的前一年收益 {{ pct(years.early.results[focus].gain) }}，后一年收益 {{ pct(years.late.results[focus].gain) }}。</p>
        <p v-if="focus" class="r-note">两年内取完整的 {{ blocks.length }} 段，每段 60 个交易日。{{ winning }} 段收益超过原规则，{{ safer }} 段回撤更小。</p>
      </template>
      <p class="r-note">按相同平均仓位，{{ longView ? '每日等权持有可参与基金' : '每日再平衡持有五基组合' }}，收益 {{ pct(current.matched.gain) }}，最大回撤 {{ pct(current.matched.drawdown) }}。此为事后对照，未计再平衡成本。</p>

      <details class="r-fold">
        <summary class="r-fold-sum">{{ longView ? '两年内分段看收益和回撤' : '换个调仓日，结果有多大差别？' }}</summary>
        <div class="r-fold-body">
          <template v-if="!longView">
            <p v-if="timing.count > 1" class="r-note">固定主样本，只改变首次调仓日。{{ timing.count }} 种起点的收益范围为 {{ pct(timing.min) }} 至 {{ pct(timing.max) }}，最差回撤 {{ pct(timing.worst) }}。</p>
            <p v-else class="r-note">此策略没有调仓日偏移测试。</p>
          </template>
          <p class="r-note">按{{ longView ? '两年全程' : '五基主区间' }}每 {{ longView ? 60 : 40 }} 个交易日重新建账。以下各段收益互不重叠，均为历史回放。</p>
          <div v-for="part in blocks" :key="part.start" class="r-tbl-row r-cols-3">
            <span>{{ part.start.slice(2) }} 至 {{ part.end.slice(2) }}</span>
            <b :class="part.gains[focus] > 0 ? 'up' : part.gains[focus] < 0 ? 'down' : ''">{{ pct(part.gains[focus]) }}</b>
            <span>回撤 {{ pct(part.drawdowns[focus]) }}</span>
          </div>
        </div>
      </details>

      <details class="r-fold">
        <summary class="r-fold-sum">更多回测指标</summary>
        <div class="r-fold-body">
          <p class="r-note">夏普比率 {{ current.sharpe ?? '—' }} · 卡玛比率 {{ current.calmar ?? '—' }} · 累计双边交易额占本金 {{ current.turnover }}%。短样本年化指标仅供比较。</p>
          <p v-if="current.mature" class="r-note">{{ current.mature }} 笔可评估的加仓中，{{ current.negative10 }} 笔在 10 个交易日后净值低于成交价。</p>
          <p v-if="!longView" class="r-note">另以标准场景逐日平移起点，{{ rolling.n }} 个相互重叠的 60 日窗口中，收益高于原规则 {{ rolling.wins }} 次，持平 {{ rolling.ties }} 次，回撤更小 {{ rolling.shallower }} 次。最差窗口收益 {{ pct(rolling.worst) }}。</p>
        </div>
      </details>
    </div>

    <ValidationPanel :validation="study.validation" />

    <details class="r-fold">
      <summary class="r-fold-sum">各基金有多少天真实数据？</summary>
      <div class="r-fold-body">
        <p class="r-note">近两年内，净值日从各自参与日起算。信号齐全要求大盘、板块、重仓和成交量指标均有数据。涨跌是该基金从参与日至 {{ years.full.end }} 的净值变化。</p>
        <div class="r-tbl-row r-tbl-head cov-grid">
          <span>基金 / 参与日</span>
          <span>净值日</span>
          <span>信号齐全</span>
          <span>涨跌</span>
        </div>
        <div v-for="f in years.coverage" :key="f.code" class="r-tbl-row cov-grid">
          <span class="r-cell-stack"><b>{{ shortNames[f.code] }}</b><small>{{ f.start }}</small></span>
          <span>{{ f.observations }}</span>
          <span>{{ f.complete }}</span>
          <span :class="f.gain > 0 ? 'up' : f.gain < 0 ? 'down' : ''">{{ pct(f.gain) }}</span>
        </div>
      </div>
    </details>

    <details class="r-fold">
      <summary class="r-fold-sum">新数据验证 · 2026-12-23 后</summary>
      <div class="r-fold-body">
        <p class="r-note">从研究截止日按同一模拟本金重新起算。沿用已定参数，只统计此后新公布的净值。</p>
        <template v-if="forward">
          <p class="r-note">截至 {{ forward.end }} · 收益 / 最大回撤</p>
          <div v-for="(r, i) in forward.results" :key="r.mode" class="r-tbl-row r-cols-3">
            <span>{{ strategies[i][0] }}</span>
            <b :class="r.gain > 0 ? 'up' : r.gain < 0 ? 'down' : ''">{{ pct(r.gain) }}</b>
            <span>{{ pct(r.drawdown) }}</span>
          </div>
        </template>
        <p v-else class="r-note">等待首个新增净值日，暂无结果。</p>
      </div>
    </details>

    <details class="r-fold">
      <summary class="r-fold-sum">资金、费用和调仓假设</summary>
      <div class="r-fold-body">
        <p class="r-note">按收盘信号、下一交易日净值成交。每只预留 8,000 元，余款留作现金。财通参与前，四只基金计算波动与趋势，强弱判断仍用相同只数门槛。其预留款不能用于其他基金。原规则每日评估，赎回款单独留存。低频综合每 20 个交易日评估，动态风控遇急跌或风险升级可提前减仓，其他情况默认每 5 个交易日评估，赎回款在成交 2 个交易日后才能复用，未满 7 天的份额不卖。模拟可在亏损时减仓。</p>
        <p v-if="!longView" class="r-note">后段重新建账。满仓起步时每只 1 万元。复投场景让原规则也能复用到账资金。低频场景将动态策略调为每 20 个交易日评估。压力场景每笔多计 0.1% 成本，赎回款等待 4 个交易日。</p>
        <p class="r-note">不重建主观定投、历史 14:45 估值或实际成交。区间随定期回测更新，历史收益不代表当前账户收益。</p>
      </div>
    </details>
  </section>
</template>

<style scoped>
.case-picker {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin: 10px 0 6px;
  font-size: 13px;
  font-weight: 650;
}

.pick-select {
  width: auto;
  min-width: 150px;
  max-width: 68%;
  color: var(--brand);
}

.focus-card {
  margin-top: 12px;
}

.num-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin: 8px 0;
}

.cov-grid {
  grid-template-columns: minmax(0, 1.55fr) minmax(0, 0.78fr) minmax(0, 0.92fr) minmax(0, 0.95fr);
}
</style>
