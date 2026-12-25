<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { FlaskConical } from '@lucide/vue'
import { shortNames } from './conditions'
import type { observe } from './portfolioRisk'
import { money, pct, type Fund, type Ma500, type SignalReview } from './report'
import MinuteStudy from './MinuteStudy.vue'
import DepositStudy from './DepositStudy.vue'
import LossStudy from './LossStudy.vue'
import Ma500Panel from './Ma500Panel.vue'
import type { DecisionRow, Market } from './conditions'
import type { HoldingsFile } from './portfolio'
import type { Pulse } from './report'
import ArenaPanel from './ArenaPanel.vue'
import ForwardLab from './ForwardLab.vue'
import ForwardReview from './ForwardReview.vue'
import StrategyStudy from './StrategyStudy.vue'
import ModelRegistryPanel from './ModelRegistryPanel.vue'
import AllocationStressPanel from './AllocationStressPanel.vue'
import RegimeFactorPanel from './RegimeFactorPanel.vue'
import AttributionReviewPanel from './AttributionReviewPanel.vue'

const props = defineProps<{
  mobile: boolean
  rows: DecisionRow[]
  portfolio?: HoldingsFile | null
  market: Market
  pulse?: Pulse
  ma500?: Ma500 | null
  observation: ReturnType<typeof observe>
  funds: Fund[]
  review?: SignalReview
}>()
const groups = [
  { name: '市场状态', sections: ['组合风险', '市场与过拟合', 'MA500 定投'] },
  { name: '估值治理', sections: ['分时估值', '模型版本'] },
  { name: '资金压力', sections: ['资金分配', '不定额加仓'] },
  { name: '复盘回测', sections: ['决策复盘', '收益归因', '九策略', '亏损减仓'] },
  { name: '全部', sections: [] },
] as const
type Section = (typeof groups)[number]['sections'][number]
const group = shallowRef<(typeof groups)[number]>(groups[0])
const section = shallowRef<Section>(groups[0].sections[0])
function chooseGroup(next: typeof group.value, item?: Section) {
  group.value = next
  section.value = item ?? next.sections[0] ?? groups[0].sections[0]
  window.scrollTo({ top: 0 })
}
function visible(item: Section) {
  if (group.value.name === '全部') return true
  return props.mobile ? section.value === item : group.value.sections.some(s => s === item)
}
const metrics = computed(() => props.observation?.long)
const highestRisk = computed(() => {
  const values = metrics.value?.contributions.map(x => x ?? -Infinity) ?? []
  const peak = Math.max(...values)
  return peak > 0 ? values.indexOf(peak) : -1
})
const number = (n: number | null, percent = false) => n === null ? '—' :
  percent ? (100 * n).toFixed(1) + '%' : n.toFixed(2)
</script>

<template>
  <div class="research">
    <div class="research-head">
      <h1>组合研究</h1>
      <span><FlaskConical :size="14" />仅供研究，不改变买卖建议</span>
    </div>
    <nav class="filters" aria-label="研究分类">
      <div class="categories">
        <button v-for="g in groups" :key="g.name" type="button"
          :aria-pressed="group === g" @click="chooseGroup(g)">{{ g.name }}</button>
      </div>
      <div v-if="mobile && group.sections.length" class="sections">
        <button v-for="item in group.sections" :key="item" type="button"
          :aria-pressed="section === item" @click="chooseGroup(group, item)">{{ item }}</button>
      </div>
    </nav>
    <div class="columns">
      <template v-if="visible('组合风险')">
        <section v-if="observation && metrics" class="panel context">
          <div class="hero">
            <span>{{ observation.day }} 收盘 · 市场环境</span>
            <h2>{{ observation.regime }}</h2>
            <p>五只基金中，{{ observation.short.breadth }} 只守住 20 日均线</p>
            <div class="tiles">
              <div><b>{{ number(observation.short.correlation) }}</b>20 日联动</div>
              <div><b>{{ number(metrics.correlation) }}</b>60 日联动</div>
              <div><b>{{ metrics.weights.some(Boolean) ? number(metrics.volatility, true) : '—' }}</b>年化波动</div>
            </div>
          </div>
          <div class="body">
            <h3 v-if="highestRisk >= 0">{{ shortNames[funds[highestRisk].code] }} 的风险贡献最高</h3>
            <h3 v-else>风险集中在哪？</h3>
            <p>按当前基金市值和近 60 日收益估算，不含现金。风险贡献越高，对组合波动的影响越大。</p>
            <div class="line caption"><span>基金</span><span>市值占比</span><span>风险贡献</span></div>
            <div v-for="(fund, i) in funds" :key="fund.code" class="line">
              <span>{{ shortNames[fund.code] }}</span>
              <span>{{ number(metrics.weights[i], true) }}</span>
              <b class="risk-share" :class="{ peak: i === highestRisk }">
                {{ number(metrics.contributions[i], true) }}
                <span v-if="(metrics.contributions[i] ?? -1) >= 0" aria-hidden="true" class="track">
                  <i :style="{ width: number(metrics.contributions[i], true) }" />
                </span>
              </b>
            </div>
            <h3 class="section">共同下跌与重仓重叠</h3>
            <p>近 60 个交易日有 {{ observation.downDays }} 天五只同时下跌。<template v-if="observation.worstTogether && metrics.weights.some(Boolean)">按当前基金权重回看，最差一天为 {{ observation.worstTogether.day }}，组合 {{ pct(observation.worstTogether.move * 100) }}。</template></p>
            <template v-if="observation.concentration.covered">
              <p>已识别的共同重仓约占基金市值 <b>{{ observation.concentration.sharedWeight.toFixed(1) }}%</b>。若这些股票同跌 5%，其余不变，估算影响约 {{ money(-observation.concentration.shockLoss) }}。</p>
              <details>
                <summary>查看共同重仓前五名</summary>
                <div v-for="s in observation.concentration.top" :key="s.symbol" class="pair">
                  <span>{{ s.name }} · {{ s.codes.length }} 只持有</span><b>{{ s.weight.toFixed(2) }}%</b>
                  <small>{{ s.codes.map(code => shortNames[code].slice(0,4)).join('、') }}</small>
                </div>
                <p>季报截至 {{ observation.concentration.quarters.join('、') }}。按当前市值加权，包含联接基金对应 ETF，已识别重仓合计覆盖 {{ observation.concentration.covered.toFixed(1) }}%。未披露部分不推算，实际仓位可能已变。</p>
              </details>
            </template>
            <p v-else>缺少持仓或可用季报，暂不估算共同重仓。</p>
            <details>
              <summary>查看十组基金联动</summary>
              <p>联动指日收益相关系数，越接近 1，涨跌越同步。上方指标取十组均值。以下使用近 60 日数据。</p>
              <div v-for="p in metrics.pairs" :key="p.a + p.b" class="pair">
                <span>{{ shortNames[p.a] }} / {{ shortNames[p.b] }}</span><b>{{ p.corr.toFixed(3) }}</b>
              </div>
            </details>
            <details>
              <summary>板块放量和下跌压力</summary>
              <p>参考 ETF 近 5 日平均成交量超过此前 60 个窗口的至少 90%，且 20 日涨幅达到 10%，记为过热。跌日量占比是最近 5 日中下跌日成交量的占比，不能由此推断实际资金流出。</p>
              <div v-for="(r, i) in observation.risks" :key="funds[i].code" class="pair">
                <span>{{ shortNames[funds[i].code] }} · {{ r?.sector?.symbol.slice(2) ?? '—' }}</span>
                <b v-if="r?.sector?.crowding">{{ r.sector.crowding.volumeRank }}% · {{ r.sector.crowding.hot ? '过热' : '未触发' }}</b>
                <span v-else>数据不足</span>
                <small v-if="r?.sector?.crowding?.downVolume != null">跌日量占比 {{ r.sector.crowding.downVolume }}%</small>
              </div>
            </details>
            <p>市场环境参考沪深 300、中证 1000 两只 ETF 和五只基金的走势。所有指数和 ETF 仅作观察。</p>
          </div>
        </section>
        <p v-else class="panel body">等待核实五只基金的同日净值和 GitHub 持仓。历史研究独立于个人账户。</p>
      </template>
      <RegimeFactorPanel v-if="visible('市场与过拟合')" />
      <Ma500Panel v-if="visible('MA500 定投')" :reference="ma500" :rows="rows" />
      <MinuteStudy v-if="visible('分时估值')" />
      <ModelRegistryPanel v-if="visible('模型版本')" />
      <AllocationStressPanel v-if="visible('资金分配')" :rows="rows" :portfolio="portfolio" :market="market" :ma500="ma500" />
      <DepositStudy v-if="visible('不定额加仓')" />
      <ArenaPanel v-if="visible('决策复盘') && review?.arena" :arena="review.arena" :funds="funds" />
      <ForwardLab v-if="visible('决策复盘')" :funds="funds" :portfolio="portfolio" :pulse="pulse" :review="review" />
      <ForwardReview v-if="visible('决策复盘')" :funds="funds" :review="review" />
      <AttributionReviewPanel v-if="visible('收益归因')" :funds="funds" :pulse="pulse" :review="review" :portfolio="portfolio" />
      <StrategyStudy v-if="visible('九策略')" />
      <LossStudy v-if="visible('亏损减仓')" />
    </div>
  </div>
</template>

<style scoped>
.research { margin-top: 16px; }
.research-head, .research-head span { display: flex; align-items: center; gap: 6px; }
.research-head { justify-content: space-between; padding: 0 4px; }
.research-head h1 { font-size: 21px; }
.research-head span { font-size: 12px; color: var(--soft); }
.filters {
  position: sticky;
  top: calc(var(--header-h) + 1px + env(safe-area-inset-top));
  padding: 10px 0;
  z-index: 5;
  background: var(--bg-app);
}
.categories, .sections { display: flex; align-items: center; }
.categories { padding: 4px; background: var(--surface); border-radius: 24px; box-shadow: var(--shadow-card); width: fit-content; }
.categories button { min-height: 38px; font-size: 14px; font-weight: 600; color: var(--soft); border-radius: 22px; padding: 0 22px; }
.categories button[aria-pressed=true] { background: var(--brand-dark); color: white; }
.sections { justify-content: space-evenly; border-bottom: 1px solid var(--line-strong); }
.sections button { position: relative; padding: 0 5px; min-height: 42px; font-size: 13px; color: var(--soft); }
.sections button[aria-pressed=true] { font-weight: 700; color: var(--brand); }
.sections button[aria-pressed=true]::after {
  content: ''; position: absolute; bottom: -1px; height: 3px; border-radius: 3px;
  left: 20%; right: 20%; background: var(--brand);
}
.columns { columns: 2; column-gap: 16px; }
.columns > :deep(.panel) {
  display: inline-block; width: 100%; vertical-align: top; margin: 0 0 14px; break-inside: avoid;
  overflow-wrap: anywhere;
}
.columns :deep(summary) { min-height: 42px; padding-block: 11px; }
.columns :deep(.grid-table) { padding-block: 9px; }
.columns :deep(.sub-box) { border-radius: var(--radius-md); }
.columns :deep(.cap-panel .row-item > :not(:first-child)),
.columns :deep(.cap-panel .pick-row > :not(:first-child)) {
  font-family: var(--font-num);
  font-variant-numeric: tabular-nums;
  overflow-wrap: normal;
}
@media (max-width: 380px) {
  .columns :deep(.cap-panel .four-col) { grid-template-columns: minmax(0, 1fr) 24% 24% 19%; gap: 3px; }
  .columns :deep(.cap-panel .sub-box) { padding: 8px 6px; }
}
.columns :deep(.b-btn) { min-height: 36px; }
.columns :deep(.cap-tag), .columns :deep(.mod-badge) { flex-shrink: 0; }
.hero { padding: 18px; color: #e2f2e9; background: linear-gradient(130deg,#113b36,#096454); font-size: 13px; }
.hero h2 { font-size: 26px; color: white; margin: 6px 0 1px; }
.tiles { display: grid; grid-template-columns: repeat(3,1fr); margin-top: 14px; font-size: 12px; }
.tiles b { display: block; font-size: 20px; color: white; }
.section { margin-top: 16px; }
.body { padding: 16px; font-size: 13px; }
.body p { color: var(--soft); margin: 6px 0 10px; }
.line, .pair { display: grid; gap: 4px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); }
.line { grid-template-columns: 1.6fr 1fr 1fr; text-align: right; }
.line > :first-child { text-align: left; }
.line b, .pair b { color: var(--teal); }
.risk-share { padding-block: 2px; }
.track { display: block; background: var(--line); border-radius: 4px; height: 4px; margin: 4px 0 0 12px; overflow: hidden; }
.track i { display: block; background: currentColor; height: 100%; border-radius: inherit; }
.line .peak { color: #ae5b0d; }
.pair { grid-template-columns: 1fr auto; font-size: 12px; }
summary { padding: 10px 0; }
@media(max-width: 960px) {
  .columns { columns: auto; }
  .categories { width: 100%; }
  .categories button { flex: 1 0 auto; font-size: clamp(12px, 3.45vw, 14px); padding: 0 4px; }
  .sections button { font-size: clamp(12px, 3.5vw, 14px); }
  .research-head h1 { font-size: 19px; }
  .research-head span { font-size: 11.5px; }
}
@media(max-width: 370px){ .section { margin-top: 16px; }
.body { padding: 12px; font-size: 12px; } }
</style>
