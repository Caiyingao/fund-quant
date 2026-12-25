<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { FlaskConical } from '@lucide/vue'
import { shortNames } from './conditions'
import type { observe } from './portfolioRisk'
import { money, pct, type Fund, type Ma500, type SignalReview, type Pulse } from './report'
import type { DecisionRow, Market } from './conditions'
import type { HoldingsFile } from './portfolio'
import MinuteStudy from './MinuteStudy.vue'
import DepositStudy from './DepositStudy.vue'
import LossStudy from './LossStudy.vue'
import Ma500Panel from './Ma500Panel.vue'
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
const number = (n: number | null, percent = false) =>
  n === null ? '—' : percent ? (100 * n).toFixed(1) + '%' : n.toFixed(2)
</script>

<template>
  <div class="research view-enter">
    <div class="research-head">
      <div>
        <h1>组合研究</h1>
        <p class="research-sub">历史回测、模型治理与极端压力对照</p>
      </div>
      <span class="research-pill"><FlaskConical :size="13" />仅研究</span>
    </div>

    <nav class="filters" aria-label="研究分类">
      <div class="categories">
        <button
          v-for="g in groups"
          :key="g.name"
          type="button"
          :aria-pressed="group === g"
          @click="chooseGroup(g)"
        >
          {{ g.name }}
        </button>
      </div>
      <div v-if="mobile && group.sections.length" class="sections">
        <button
          v-for="item in group.sections"
          :key="item"
          type="button"
          :aria-pressed="section === item"
          @click="chooseGroup(group, item)"
        >
          {{ item }}
        </button>
      </div>
    </nav>

    <!-- Stable CSS Grid (no dynamic multi-column jumping on <details> toggle) -->
    <div :key="group.name + (mobile ? '-' + section : '')" class="grid-deck view-enter">
      <template v-if="visible('组合风险')">
        <section v-if="observation && metrics" class="panel r-card-flush context">
          <div class="r-hero">
            <span class="r-hero-kicker">{{ observation.day }} 收盘 · 市场环境</span>
            <h2 class="r-hero-title regime-lg">{{ observation.regime }}</h2>
            <p class="r-hero-desc">五只基金中，{{ observation.short.breadth }} 只守住 20 日均线</p>
            <div class="hero-tiles">
              <div class="h-tile">
                <b>{{ number(observation.short.correlation) }}</b>
                <span>20 日联动</span>
              </div>
              <div class="h-tile">
                <b>{{ number(metrics.correlation) }}</b>
                <span>60 日联动</span>
              </div>
              <div class="h-tile">
                <b>{{ metrics.weights.some(Boolean) ? number(metrics.volatility, true) : '—' }}</b>
                <span>年化波动</span>
              </div>
            </div>
          </div>

          <div class="r-body">
            <h3 v-if="highestRisk >= 0" class="r-title">{{ shortNames[funds[highestRisk].code] }} 的风险贡献最高</h3>
            <h3 v-else class="r-title">风险集中在哪？</h3>
            <p class="r-note">按当前基金市值和近 60 日收益估算，不含现金。风险贡献越高，对组合波动的影响越大。</p>

            <div class="r-tbl-row r-tbl-head ctx-line">
              <span>基金</span>
              <span>市值占比</span>
              <span>风险贡献</span>
            </div>
            <div v-for="(fund, i) in funds" :key="fund.code" class="r-tbl-row ctx-line">
              <span class="fund-cell">{{ shortNames[fund.code] }}</span>
              <span>{{ number(metrics.weights[i], true) }}</span>
              <b class="risk-share" :class="{ peak: i === highestRisk }">
                {{ number(metrics.contributions[i], true) }}
                <span v-if="(metrics.contributions[i] ?? -1) >= 0" aria-hidden="true" class="r-bar-track share-track">
                  <i class="r-bar-fill" :class="{ warn: i === highestRisk }" :style="{ width: number(metrics.contributions[i], true) }" />
                </span>
              </b>
            </div>

            <h3 class="r-subtitle">共同下跌与重仓重叠</h3>
            <p class="r-note">
              近 60 个交易日有 {{ observation.downDays }} 天五只同时下跌。<template v-if="observation.worstTogether && metrics.weights.some(Boolean)">按当前基金权重回看，最差一天为 {{ observation.worstTogether.day }}，组合 {{ pct(observation.worstTogether.move * 100) }}。</template>
            </p>
            <template v-if="observation.concentration.covered">
              <p class="r-note">
                已识别的共同重仓约占基金市值 <b>{{ observation.concentration.sharedWeight.toFixed(1) }}%</b>。若这些股票同跌 5%，其余不变，估算影响约 <b class="down">{{ money(-observation.concentration.shockLoss) }}</b>。
              </p>
              <details class="r-fold">
                <summary class="r-fold-sum">查看共同重仓前五名</summary>
                <div class="r-fold-body">
                  <div v-for="s in observation.concentration.top" :key="s.symbol" class="r-tbl-row r-cols-2">
                    <span class="r-cell-stack">
                      <b>{{ s.name }} · {{ s.codes.length }} 只持有</b>
                      <small>{{ s.codes.map(code => shortNames[code].slice(0, 4)).join('、') }}</small>
                    </span>
                    <b class="brand-val">{{ s.weight.toFixed(2) }}%</b>
                  </div>
                  <p class="r-note">季报截至 {{ observation.concentration.quarters.join('、') }}。按当前市值加权，包含联接基金对应 ETF，已识别重仓合计覆盖 {{ observation.concentration.covered.toFixed(1) }}%。未披露部分不推算，实际仓位可能已变。</p>
                </div>
              </details>
            </template>
            <p v-else class="r-note">缺少持仓或可用季报，暂不估算共同重仓。</p>

            <details class="r-fold">
              <summary class="r-fold-sum">查看十组基金联动</summary>
              <div class="r-fold-body">
                <p class="r-note">联动指日收益相关系数，越接近 1，涨跌越同步。上方指标取十组均值。以下使用近 60 日数据。</p>
                <div v-for="p in metrics.pairs" :key="p.a + p.b" class="r-tbl-row r-cols-2">
                  <span>{{ shortNames[p.a] }} / {{ shortNames[p.b] }}</span>
                  <b class="brand-val">{{ p.corr.toFixed(3) }}</b>
                </div>
              </div>
            </details>

            <details class="r-fold">
              <summary class="r-fold-sum">板块放量和下跌压力</summary>
              <div class="r-fold-body">
                <p class="r-note">参考 ETF 近 5 日平均成交量超过此前 60 个窗口的至少 90%，且 20 日涨幅达到 10%，记为过热。跌日量占比是最近 5 日中下跌日成交量的占比，不能由此推断实际资金流出。</p>
                <div v-for="(r, i) in observation.risks" :key="funds[i].code" class="r-tbl-row r-cols-2">
                  <span class="r-cell-stack">
                    <b>{{ shortNames[funds[i].code] }} · {{ r?.sector?.symbol.slice(2) ?? '—' }}</b>
                    <small v-if="r?.sector?.crowding?.downVolume != null">跌日量占比 {{ r.sector.crowding.downVolume }}%</small>
                  </span>
                  <b v-if="r?.sector?.crowding" :class="r.sector.crowding.hot ? 'up' : 'brand-val'">
                    {{ r.sector.crowding.volumeRank }}% · {{ r.sector.crowding.hot ? '过热' : '未触发' }}
                  </b>
                  <span v-else class="r-note">数据不足</span>
                </div>
              </div>
            </details>

            <p class="r-note">市场环境参考沪深 300、中证 1000 两只 ETF 和五只基金的走势。所有指数和 ETF 仅作观察。</p>
          </div>
        </section>
        <p v-else class="panel r-card r-note">等待核实五只基金的同日净值和 GitHub 持仓。历史研究独立于个人账户。</p>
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
.research {
  margin-top: 16px;
}

.research-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 0 4px;
}

.research-head h1 {
  font-size: 21px;
  font-weight: 760;
  letter-spacing: -0.02em;
}

.research-sub {
  font-size: 12px;
  color: var(--soft);
  margin-top: 1px;
}

.research-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--line);
  font-size: 11.5px;
  font-weight: 620;
  color: var(--brand);
  box-shadow: var(--shadow-card);
  white-space: nowrap;
  flex-shrink: 0;
}

.filters {
  position: sticky;
  top: calc(var(--header-h) + 1px + env(safe-area-inset-top));
  padding: 10px 0 8px;
  margin-inline: -2px;
  z-index: 15;
  background: rgba(241, 245, 247, 0.96);
  backdrop-filter: blur(14px) saturate(160%);
  -webkit-backdrop-filter: blur(14px) saturate(160%);
  border-bottom: 1px solid rgba(220, 229, 235, 0.55);
}

.categories {
  display: flex;
  align-items: center;
  padding: 4px;
  gap: 2px;
  background: var(--surface);
  border: 1px solid rgba(222, 231, 237, 0.95);
  border-radius: 999px;
  box-shadow: var(--shadow-card);
  width: fit-content;
}

.categories button {
  min-height: 36px;
  font-size: 13.5px;
  font-weight: 620;
  color: var(--soft);
  border-radius: 999px;
  padding: 0 18px;
  white-space: nowrap;
}

.categories button:hover {
  color: var(--ink);
}

.categories button[aria-pressed='true'] {
  background: var(--brand-dark);
  color: #ffffff;
  box-shadow: 0 3px 10px rgba(6, 50, 42, 0.22);
}

.sections {
  display: flex;
  align-items: center;
  justify-content: space-evenly;
  margin-top: 6px;
  border-bottom: 1px solid var(--line-strong);
}

.sections button {
  position: relative;
  padding: 0 6px;
  min-height: 40px;
  font-size: 13px;
  font-weight: 560;
  color: var(--soft);
  white-space: nowrap;
}

.sections button[aria-pressed='true'] {
  font-weight: 720;
  color: var(--brand);
}

.sections button[aria-pressed='true']::after {
  content: '';
  position: absolute;
  bottom: -1px;
  height: 3px;
  border-radius: 999px;
  left: 18%;
  right: 18%;
  background: var(--brand);
}

/* Stable 2-column grid (no multi-column jump on <details> open/close) */
.grid-deck {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: 16px;
  margin-top: 8px;
}

.grid-deck > :only-child {
  grid-column: 1 / -1;
  max-width: 780px;
  width: 100%;
  justify-self: center;
}

.regime-lg {
  font-size: 26px;
  margin: 6px 0 3px;
}

.hero-tiles {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 14px;
}

.h-tile {
  padding: 9px 10px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.12);
}

.h-tile b {
  display: block;
  font-family: var(--font-num);
  font-size: 19px;
  font-weight: 740;
  color: #ffffff;
  line-height: 1.15;
}

.h-tile span {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  color: rgba(214, 245, 234, 0.8);
}

.ctx-line {
  grid-template-columns: minmax(0, 1.55fr) minmax(0, 0.85fr) minmax(0, 1fr);
}

.fund-cell {
  font-weight: 620;
  color: var(--ink);
}

.risk-share {
  display: grid;
  gap: 4px;
  color: var(--brand);
  font-weight: 700;
}

.risk-share.peak {
  color: var(--warn);
}

.share-track {
  height: 5px;
}

.brand-val {
  color: var(--brand);
}

@media (max-width: 960px) {
  .grid-deck {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }
  .categories {
    width: 100%;
  }
  .categories button {
    flex: 1 0 auto;
    font-size: clamp(12px, 3.35vw, 13.5px);
    padding: 0 6px;
  }
  .sections button {
    font-size: clamp(12px, 3.4vw, 13.5px);
  }
  .research-head h1 {
    font-size: 19px;
  }
}

@media (max-width: 380px) {
  .h-tile b {
    font-size: 17px;
  }
}
</style>
