<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import studyData from './research.json'
import { buildAutomatedReview } from './attribution'
import { shortNames } from './conditions'
import type { HoldingsFile } from './portfolio'
import { money, pct, signedMoney, type Fund, type Pulse, type SignalReview } from './report'

const props = defineProps<{
  funds: Fund[]
  pulse?: Pulse
  review?: SignalReview
  portfolio?: HoldingsFile | null
}>()

const activeTab = shallowRef<'daily' | 'weekly' | 'monthly'>('daily')

const candidates = computed(() => {
  const names: Record<string, string> = {
    base: '原规则（正式版 trade-v1.0）',
    trend: '趋势减仓候选',
    vol: '波动控仓候选',
    crowd: '拥挤防守候选',
    mix: '综合策略候选',
    monthly: '低频综合候选',
    defense: '分批防守候选',
    adaptive: '动态风控候选',
  }
  return studyData.twoYears.full.results
    .filter(r => r.mode in names)
    .map(r => ({
      id: r.mode,
      label: names[r.mode],
      gain: r.gain,
      drawdown: r.drawdown,
      decision: r.mode === 'base' ? 'approved' : 'continue_observation',
    }))
})

const bundle = computed(() =>
  buildAutomatedReview(
    { funds: props.funds, pulse: props.pulse, review: props.review, codeCommit: 'd567ad5', strategyVersion: 'trade-v1.0' },
    props.portfolio,
    candidates.value,
  ),
)
</script>

<template>
  <section v-if="bundle" class="panel attr-panel">
    <div class="attr-head">
      <div>
        <span class="attr-kicker">四维误差归因 · 未解释残差 · 日 / 周 / 月复盘</span>
        <h3 class="attr-title">自动归因与策略复盘</h3>
      </div>
      <div class="tab-group">
        <button class="t-btn" :class="{ active: activeTab === 'daily' }" @click="activeTab = 'daily'">日报</button>
        <button class="t-btn" :class="{ active: activeTab === 'weekly' }" @click="activeTab = 'weekly'">周报</button>
        <button class="t-btn" :class="{ active: activeTab === 'monthly' }" @click="activeTab = 'monthly'">月报</button>
      </div>
    </div>

    <p class="guard-note">
      {{ bundle.accountingGuard }} · {{ bundle.pushPolicy }} · 追溯版本 <code>{{ bundle.daily.traceability.tradingVersion }}</code>（基线 <code>{{ bundle.daily.traceability.codeCommit }}</code>）。
    </p>

    <div v-if="activeTab === 'daily'" class="tab-view">
      <div class="stat-strip">
        <div><span>净值日期</span><b>{{ bundle.daily.asOf }}</b></div>
        <div>
          <span>已确认持仓日变动</span>
          <b>{{ bundle.daily.confirmedDayPnlYuan !== null ? signedMoney(bundle.daily.confirmedDayPnlYuan) : '待核对' }}</b>
        </div>
        <div>
          <span>超带 / 缺报价 / 漂移</span>
          <b>{{ bundle.daily.counts.outsideBand }} / {{ bundle.daily.counts.missingQuotes }} / {{ bundle.daily.counts.driftFlags }}</b>
        </div>
      </div>
      <p v-if="bundle.daily.pendingOrdersExcludedCount > 0" class="tiny-note">
        已隔离 {{ bundle.daily.pendingOrdersExcludedCount }} 笔待确认交易，确认份额前不计入个人实际盈亏。
      </p>

      <div v-for="f in bundle.daily.funds" :key="f.code" class="fund-card">
        <div class="fc-top">
          <b>{{ shortNames[f.code] }}</b>
          <span class="cat-pill" :class="'cat-' + f.primaryCategory">{{ f.categoryLabel }}</span>
        </div>
        <div class="fc-nums">
          <span>正式净值 {{ pct(f.officialChangePct, 2) }}</span>
          <span>尾盘快照 {{ f.frozenMovePct !== null ? pct(f.frozenMovePct, 2) : '未记录' }}</span>
          <span>残差 {{ f.unexplainedResidualPctPt !== null ? (f.unexplainedResidualPctPt > 0 ? '+' : '') + f.unexplainedResidualPctPt.toFixed(2) + 'pp' : '—' }}</span>
        </div>
        <p class="fc-detail">{{ f.detail }}</p>
      </div>
    </div>

    <div v-else-if="activeTab === 'weekly'" class="tab-view">
      <div class="stat-strip">
        <div><span>统计区间</span><b>{{ bundle.weekly.windowStart.slice(5) }} ~ {{ bundle.weekly.windowEnd.slice(5) }}</b></div>
        <div><span>有效覆盖率</span><b>{{ bundle.weekly.effectiveCoveragePct.toFixed(1) }}%</b></div>
        <div><span>14:50前齐全</span><b>{{ bundle.weekly.onTime1450Sessions }} / {{ bundle.weekly.sessions }} 日</b></div>
      </div>
      <p class="tiny-note">
        预期快照 {{ bundle.weekly.expectedSnapshots }} 笔，实收有效 {{ bundle.weekly.validSnapshots }} 笔；迟到 {{ bundle.weekly.lateSessions }} 日，缺失 {{ bundle.weekly.missingSessions }} 日；超误差带 {{ bundle.weekly.outsideBandCount }} 笔，风格漂移提示 {{ bundle.weekly.driftAlertFundsCount }} 只。
      </p>
      <p class="tiny-note">
        周均绝对误差：<b>{{ bundle.weekly.meanAbsErrorPctPt !== null ? bundle.weekly.meanAbsErrorPctPt.toFixed(3) + ' pp' : '积累中' }}</b> ·
        周均带符号偏差：<b>{{ bundle.weekly.meanSignedBiasPctPt !== null ? bundle.weekly.meanSignedBiasPctPt.toFixed(3) + ' pp' : '积累中' }}</b>。
      </p>
    </div>

    <div v-else class="tab-view">
      <div class="stat-strip">
        <div><span>近20日等权基准</span><b>{{ pct(bundle.monthly.equalWeightBenchmarkRet20dPct, 2) }}</b></div>
        <div>
          <span>已确认组合近20日</span>
          <b>{{ bundle.monthly.confirmedPortfolioRet20dPct !== null ? pct(bundle.monthly.confirmedPortfolioRet20dPct, 2) : '按批次核对' }}</b>
        </div>
        <div>
          <span>资金利用率 / 现金占比</span>
          <b>{{ bundle.monthly.cashUtilizationPct !== null ? `${bundle.monthly.cashUtilizationPct.toFixed(1)}% / ${bundle.monthly.cashSharePct?.toFixed(1)}%` : '—' }}</b>
        </div>
      </div>
      <p class="tiny-note">
        近 20 日五基等权最大回撤 {{ pct(bundle.monthly.equalWeightMaxDd20dPct, 2) }} · {{ bundle.monthly.modelStabilityNote }}。
      </p>
      <div class="grid-table three-col">
        <span class="th">策略版本</span>
        <span class="th">两年收益 / 回撤</span>
        <span class="th">当前状态</span>
      </div>
      <div v-for="c in bundle.monthly.candidateLeaderboard" :key="c.id" class="grid-table three-col row-item">
        <span><b>{{ c.label }}</b></span>
        <span>{{ pct(c.twoYearGainPct, 1) }} / {{ pct(c.twoYearDrawdownPct, 1) }}</span>
        <span>{{ c.statusLabel }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.attr-panel { padding: 15px; font-size: 13px; }
.attr-head, .fc-top, .fc-nums { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.attr-kicker { display: block; font-size: 11px; color: var(--soft); }
.attr-title { font-size: 16px; margin-top: 2px; }
.tab-group { display: flex; gap: 4px; }
.t-btn { padding: 4px 10px; border-radius: 6px; background: var(--paper); font-size: 12px; font-weight: 600; color: var(--soft); }
.t-btn.active { background: var(--teal); color: #fff; }
.guard-note, .tiny-note { font-size: 11.5px; color: var(--soft); line-height: 1.55; margin: 7px 0; }
.stat-strip { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; background: var(--paper); border: 1px solid var(--line); border-radius: 9px; padding: 9px; margin: 8px 0; }
.stat-strip span { display: block; font-size: 11px; color: var(--soft); }
.stat-strip b { font-size: 13px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.fund-card { border-top: 1px solid var(--line); padding: 8px 0; }
.fc-nums { font-size: 11.5px; color: #466259; margin-top: 3px; font-variant-numeric: tabular-nums; }
.fc-detail { font-size: 11.5px; color: var(--soft); margin-top: 3px; line-height: 1.45; }
.cat-pill { font-size: 10.5px; padding: 2px 7px; border-radius: 5px; font-weight: 600; }
.cat-normal { background: #e8f4ef; color: var(--teal); }
.cat-data { background: #eef2f7; color: #47607e; }
.cat-valuation, .cat-timing { background: #fbeae5; color: #963527; }
.cat-sizing { background: #fdf5e6; color: #8c5a18; }
.grid-table { display: grid; gap: 4px; align-items: center; padding: 6px 0; font-size: 12px; text-align: right; }
.three-col { grid-template-columns: minmax(0, 1.3fr) minmax(0, 1.05fr) minmax(0, 0.95fr); }
.grid-table > :first-child { text-align: left; min-width: 0; }
.th { color: var(--soft); font-size: 11px; font-weight: 600; }
.row-item { border-top: 1px solid var(--line); font-variant-numeric: tabular-nums; }
@media (max-width: 480px) {
  .attr-panel { padding: 12px; }
  .stat-strip { grid-template-columns: minmax(0, 1fr); }
  .grid-table { font-size: 11px; }
}
</style>
