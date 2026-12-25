<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import studyData from './research.json'
import { buildAutomatedReview } from './attribution'
import { shortNames } from './conditions'
import type { HoldingsFile } from './portfolio'
import { pct, signedMoney, type Fund, type Pulse, type SignalReview } from './report'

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
  <section v-if="bundle" class="panel r-card">
    <div class="r-head">
      <div>
        <span class="r-kicker">四维误差归因 · 未解释残差 · 日 / 周 / 月复盘</span>
        <h3 class="r-title">自动归因与策略复盘</h3>
      </div>
      <div class="r-seg compact-seg" role="tablist" aria-label="切换复盘周期">
        <button type="button" role="tab" class="r-seg-btn" :aria-selected="activeTab === 'daily'" :class="{ active: activeTab === 'daily' }" @click="activeTab = 'daily'">日报</button>
        <button type="button" role="tab" class="r-seg-btn" :aria-selected="activeTab === 'weekly'" :class="{ active: activeTab === 'weekly' }" @click="activeTab = 'weekly'">周报</button>
        <button type="button" role="tab" class="r-seg-btn" :aria-selected="activeTab === 'monthly'" :class="{ active: activeTab === 'monthly' }" @click="activeTab = 'monthly'">月报</button>
      </div>
    </div>

    <p class="r-note">
      {{ bundle.accountingGuard }} · {{ bundle.pushPolicy }} · 追溯版本 <code>{{ bundle.daily.traceability.tradingVersion }}</code>（基线 <code>{{ bundle.daily.traceability.codeCommit }}</code>）。
    </p>

    <div v-if="activeTab === 'daily'" class="tab-view">
      <div class="r-metric-strip">
        <div class="r-metric-tile">
          <span>净值日期</span>
          <b>{{ bundle.daily.asOf }}</b>
        </div>
        <div class="r-metric-tile">
          <span>已确认日变动</span>
          <b :class="(bundle.daily.confirmedDayPnlYuan ?? 0) > 0 ? 'up' : (bundle.daily.confirmedDayPnlYuan ?? 0) < 0 ? 'down' : ''">
            {{ bundle.daily.confirmedDayPnlYuan !== null ? signedMoney(bundle.daily.confirmedDayPnlYuan) : '待核对' }}
          </b>
        </div>
        <div class="r-metric-tile">
          <span>超带 / 缺 / 漂</span>
          <b>{{ bundle.daily.counts.outsideBand }} / {{ bundle.daily.counts.missingQuotes }} / {{ bundle.daily.counts.driftFlags }}</b>
        </div>
      </div>

      <p v-if="bundle.daily.pendingOrdersExcludedCount > 0" class="r-disclaimer">
        已隔离 {{ bundle.daily.pendingOrdersExcludedCount }} 笔待确认交易，确认份额前不计入个人实际盈亏。
      </p>

      <div v-for="f in bundle.daily.funds" :key="f.code" class="fund-card">
        <div class="fc-top">
          <b>{{ shortNames[f.code] }}</b>
          <span class="cat-pill" :class="'cat-' + f.primaryCategory">{{ f.categoryLabel }}</span>
        </div>
        <div class="fc-nums">
          <span>正式 <b :class="f.officialChangePct > 0 ? 'up' : f.officialChangePct < 0 ? 'down' : ''">{{ pct(f.officialChangePct, 2) }}</b></span>
          <span>尾盘 <b>{{ f.frozenMovePct !== null ? pct(f.frozenMovePct, 2) : '未记录' }}</b></span>
          <span>残差 <b>{{ f.unexplainedResidualPctPt !== null ? (f.unexplainedResidualPctPt > 0 ? '+' : '') + f.unexplainedResidualPctPt.toFixed(2) + 'pp' : '—' }}</b></span>
        </div>
        <p class="r-note fc-detail">{{ f.detail }}</p>
      </div>
    </div>

    <div v-else-if="activeTab === 'weekly'" class="tab-view">
      <div class="r-metric-strip">
        <div class="r-metric-tile">
          <span>统计区间</span>
          <b>{{ bundle.weekly.windowStart.slice(5) }}~{{ bundle.weekly.windowEnd.slice(5) }}</b>
        </div>
        <div class="r-metric-tile">
          <span>有效覆盖率</span>
          <b>{{ bundle.weekly.effectiveCoveragePct.toFixed(1) }}%</b>
        </div>
        <div class="r-metric-tile">
          <span>14:50前齐全</span>
          <b>{{ bundle.weekly.onTime1450Sessions }} / {{ bundle.weekly.sessions }} 日</b>
        </div>
      </div>
      <div class="r-box">
        <p class="r-note">
          预期快照 {{ bundle.weekly.expectedSnapshots }} 笔，实收有效 {{ bundle.weekly.validSnapshots }} 笔；迟到 {{ bundle.weekly.lateSessions }} 日，缺失 {{ bundle.weekly.missingSessions }} 日；超误差带 {{ bundle.weekly.outsideBandCount }} 笔，风格漂移提示 {{ bundle.weekly.driftAlertFundsCount }} 只。
        </p>
        <p class="r-note">
          周均绝对误差：<b>{{ bundle.weekly.meanAbsErrorPctPt !== null ? bundle.weekly.meanAbsErrorPctPt.toFixed(3) + ' pp' : '积累中' }}</b> ·
          周均带符号偏差：<b>{{ bundle.weekly.meanSignedBiasPctPt !== null ? bundle.weekly.meanSignedBiasPctPt.toFixed(3) + ' pp' : '积累中' }}</b>。
        </p>
      </div>
    </div>

    <div v-else class="tab-view">
      <div class="r-metric-strip">
        <div class="r-metric-tile">
          <span>近20日等权</span>
          <b :class="bundle.monthly.equalWeightBenchmarkRet20dPct > 0 ? 'up' : bundle.monthly.equalWeightBenchmarkRet20dPct < 0 ? 'down' : ''">
            {{ pct(bundle.monthly.equalWeightBenchmarkRet20dPct, 2) }}
          </b>
        </div>
        <div class="r-metric-tile">
          <span>已确认组合20日</span>
          <b :class="(bundle.monthly.confirmedPortfolioRet20dPct ?? 0) > 0 ? 'up' : (bundle.monthly.confirmedPortfolioRet20dPct ?? 0) < 0 ? 'down' : ''">
            {{ bundle.monthly.confirmedPortfolioRet20dPct !== null ? pct(bundle.monthly.confirmedPortfolioRet20dPct, 2) : '按批次核对' }}
          </b>
        </div>
        <div class="r-metric-tile">
          <span>利用率 / 现金</span>
          <b>{{ bundle.monthly.cashUtilizationPct !== null ? `${bundle.monthly.cashUtilizationPct.toFixed(1)}% / ${bundle.monthly.cashSharePct?.toFixed(1)}%` : '—' }}</b>
        </div>
      </div>
      <p class="r-note">
        近 20 日五基等权最大回撤 {{ pct(bundle.monthly.equalWeightMaxDd20dPct, 2) }} · {{ bundle.monthly.modelStabilityNote }}。
      </p>
      <div class="r-tbl-row r-tbl-head r-cols-3">
        <span>策略版本</span>
        <span>两年收益 / 回撤</span>
        <span>当前状态</span>
      </div>
      <div v-for="c in bundle.monthly.candidateLeaderboard" :key="c.id" class="r-tbl-row r-cols-3">
        <span><b>{{ c.label }}</b></span>
        <span>{{ pct(c.twoYearGainPct, 1) }} / {{ pct(c.twoYearDrawdownPct, 1) }}</span>
        <span>{{ c.statusLabel }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.compact-seg {
  margin: 0;
  width: fit-content;
}

.compact-seg .r-seg-btn {
  min-height: 32px;
  padding: 2px 11px;
}

.fund-card {
  border-top: 1px solid var(--line);
  padding: 10px 0 6px;
}

.fc-top,
.fc-nums {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.fc-nums {
  font-size: 11.5px;
  color: var(--soft);
  margin-top: 5px;
  font-variant-numeric: tabular-nums;
}

.fc-nums b {
  font-family: var(--font-num);
  color: var(--ink);
}

.fc-detail {
  margin: 4px 0 2px;
}

.cat-pill {
  font-size: 10.5px;
  font-weight: 660;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid transparent;
}
.cat-normal { background: var(--brand-soft); color: var(--brand); border-color: var(--brand-border); }
.cat-data { background: var(--info-bg); color: var(--info-ink); border-color: var(--info-border); }
.cat-valuation, .cat-timing { background: var(--up-bg); color: var(--up); border-color: var(--up-border); }
.cat-sizing { background: var(--warn-bg); color: var(--warn); border-color: var(--warn-border); }
</style>
