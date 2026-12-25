<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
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
import ForwardReview from './ForwardReview.vue'
import StrategyStudy from './StrategyStudy.vue'
import ModelRegistryPanel from './ModelRegistryPanel.vue'
import AllocationStressPanel from './AllocationStressPanel.vue'
import RegimeFactorPanel from './RegimeFactorPanel.vue'
import AttributionReviewPanel from './AttributionReviewPanel.vue'

const props = defineProps<{
  rows: DecisionRow[]
  portfolio?: HoldingsFile | null
  market: Market
  pulse?: Pulse
  ma500?: Ma500 | null
  observation: ReturnType<typeof observe>
  funds: Fund[]
  review?: SignalReview
}>()
defineEmits<{ back: [] }>()
const comparison = useTemplateRef<HTMLElement>('comparison')
const metrics = computed(() => props.observation?.long)
const number = (n: number | null, percent = false) => n === null ? '—' :
  percent ? (100 * n).toFixed(1) + '%' : n.toFixed(2)
</script>

<template>
  <div class="research">
    <div class="heading">
      <h2>五基组合研究</h2>
      <button class="jump" @click="comparison?.scrollIntoView({ block: 'start' })">MA500 ↓</button>
      <button @click="$emit('back')">回首页 ↑</button>
    </div>
    <div class="columns">
      <div class="left">
      <MinuteStudy />
      <ModelRegistryPanel />
      <AllocationStressPanel :rows="rows" :portfolio="portfolio" :market="market" :ma500="ma500" />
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
          <h3>风险集中在哪？</h3>
          <p>按当前基金市值和近 60 日收益估算，不含现金。风险贡献越高，对组合波动的影响越大。</p>
          <div class="line caption"><span>基金</span><span>市值占比</span><span>风险贡献</span></div>
          <div v-for="(fund, i) in funds" :key="fund.code" class="line">
            <span>{{ shortNames[fund.code] }}</span>
            <span>{{ number(metrics.weights[i], true) }}</span>
            <b>{{ number(metrics.contributions[i], true) }}</b>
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
      <p v-else class="panel body">等待核实五只基金的同日净值和 GitHub 持仓。下方历史研究独立于个人账户。</p>
      <DepositStudy />
      <LossStudy />
      <ForwardReview :funds="funds" :review="review" />
      </div>
      <div ref="comparison">
        <AttributionReviewPanel :funds="funds" :pulse="pulse" :review="review" :portfolio="portfolio" />
        <RegimeFactorPanel />
        <Ma500Panel :reference="ma500" :rows="rows" />
        <StrategyStudy />
      </div>
    </div>
  </div>
</template>

<style scoped>
.left { display: grid; gap: 14px; min-width: 0; }
.research { margin-top: 14px; }
.heading { justify-content: space-between; padding: 0 6px; }
.jump { display: none; }
.heading button { color: var(--teal); font-size: 13px; min-height: 40px; }
.columns { display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr); align-items: start; gap: 14px; }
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
.pair { grid-template-columns: 1fr auto; font-size: 12px; }
summary { padding: 10px 0; }
@media(max-width: 860px){ .jump { display: block; } .columns { grid-template-columns: minmax(0,1fr); } }
@media(max-width: 370px){ .section { margin-top: 16px; }
.body { padding: 12px; font-size: 12px; } }
</style>
