<script setup lang="ts">
import { computed } from 'vue'
import studyData from './research.json'
import { pct } from './report'

const regimeStudy = computed(() => studyData.regimeStudy)
const overfit = computed(() => studyData.overfit)
const sentiment = computed(() => studyData.sentimentAblation)
const analogue = computed(() => studyData.analogueStudy)

const dsrList = computed(() => {
  const map = overfit.value?.dsrByMode
  if (!map) return []
  const labels: Record<string, string> = {
    base: '原规则(正式)',
    hold: '持有不动',
    trend: '趋势减仓',
    mix: '综合策略',
    monthly: '低频综合',
    adaptive: '动态风控',
  }
  return Object.entries(labels)
    .filter(([k]) => k in map)
    .map(([k, label]) => {
      const row = map[k as keyof typeof map]
      const frag = overfit.value?.fragilityByMode[k as keyof typeof overfit.value.fragilityByMode]
      return { key: k, label, ...row, frag }
    })
})

const failedExperiments = computed(() =>
  (overfit.value?.experiments ?? []).filter(e => e.status === 'failed' || e.status === 'simulation_only'),
)
</script>

<template>
  <section class="panel r-card">
    <div class="r-head">
      <div>
        <span class="r-kicker">市场五态 · 反过拟合(DSR/PBO) · 情绪消融 · 7维相似匹配</span>
        <h3 class="r-title">状态识别与统计稳健性检验</h3>
      </div>
      <span v-if="regimeStudy?.current" class="r-badge">{{ regimeStudy.current.regime }}</span>
    </div>

    <div v-if="regimeStudy" class="r-box">
      <p class="r-note">
        {{ regimeStudy.start }} 至 {{ regimeStudy.end }}（{{ regimeStudy.sessions }} 日，仅由当日收盘可见均线斜率、波动率、宽度与强弱因果判定）：
      </p>
      <div class="r-tbl-row r-tbl-head r-cols-4">
        <span>市场状态</span>
        <span>天数(占比)</span>
        <span>买 / 卖</span>
        <span>区间贡献</span>
      </div>
      <div v-for="s in regimeStudy.states" :key="s.regime" class="r-tbl-row r-cols-4">
        <span class="r-cell-stack">
          <b>{{ s.regime }}</b>
          <small v-if="s.observationOnly" class="obs-tag">样本少仅观察</small>
        </span>
        <span>{{ s.days }} ({{ s.sharePct.toFixed(0) }}%)</span>
        <span>{{ s.buys }} / {{ s.sells }}</span>
        <span :class="s.periodContributionPct > 0 ? 'up' : s.periodContributionPct < 0 ? 'down' : ''">{{ pct(s.periodContributionPct, 2) }}</span>
      </div>
      <p class="r-note">
        过滤对照（浮亏25%情景）：无过滤 {{ pct(regimeStudy.filterComparison.underwater25.unfilteredGainPct, 2) }} vs 恐慌/下跌禁买过滤 {{ pct(regimeStudy.filterComparison.underwater25.filteredGainPct, 2) }}（原规则 3 日企稳门控已天然避开恐慌下跌期抄底）。
      </p>
    </div>

    <details v-if="overfit" class="r-fold" open>
      <summary class="r-fold-sum">反过拟合检验：PBO 过拟合概率、修正夏普 DSR 与失败留档</summary>
      <div class="r-fold-body">
        <div class="pbo-cards">
          <div class="pbo-card">
            <span>两年 9 策略 CSCV ({{ overfit.pboTwoYears.splits }} 划分)</span>
            <b>PBO {{ overfit.pboTwoYears.pbo !== null ? (overfit.pboTwoYears.pbo * 100).toFixed(1) + '%' : '不可靠' }}</b>
            <small>样本内挑最优策略大概率在样本外退化，禁止按回测排名自动换策略</small>
          </div>
          <div class="pbo-card">
            <span>五基共同期 PBO (累计尝试 {{ overfit.trialsExecuted }} 组)</span>
            <b>PBO {{ overfit.pboCommonWindow.pbo !== null ? (overfit.pboCommonWindow.pbo * 100).toFixed(1) + '%' : '不可靠' }}</b>
            <small>综合策略 vs 原规则 Bootstrap 90% 差额区间 [{{ overfit.bootstrapVsBase.mix.gainDiffCI90.join('%, ') }}%]</small>
          </div>
        </div>

        <div class="r-tbl-row r-tbl-head r-cols-4">
          <span>方案</span>
          <span>年化夏普</span>
          <span>修正DSR</span>
          <span>起点极差</span>
        </div>
        <div v-for="r in dsrList" :key="r.key" class="r-tbl-row r-cols-4">
          <span><b>{{ r.label }}</b></span>
          <span>{{ r.srAnnual?.toFixed(2) ?? '—' }}</span>
          <span>{{ r.dsr !== null ? (r.dsr * 100).toFixed(1) + '%' : '—' }}</span>
          <span>{{ r.frag ? r.frag.startOffsetSpanPct.toFixed(1) + '%' : '—' }}</span>
        </div>

        <div class="fail-list">
          <b class="fail-head">保留失败与否定实验（防幸存者偏差）</b>
          <div v-for="ex in failedExperiments" :key="ex.id" class="fail-item">
            <b>{{ ex.title }}（{{ ex.status === 'failed' ? '已证伪淘汰' : '仅保留模拟' }}）</b>
            <p>{{ ex.summary }}</p>
          </div>
        </div>
      </div>
    </details>

    <details v-if="sentiment" class="r-fold">
      <summary class="r-fold-sum">A 股资金与情绪 9 因子消融（盘后数据严格 T+1 隔离）</summary>
      <div class="r-fold-body">
        <p class="r-note">{{ sentiment.faultIsolationNote }}</p>
        <div class="r-tbl-row r-tbl-head r-cols-4">
          <span>因子(生效时点)</span>
          <span>可用率</span>
          <span>边际收益</span>
          <span>正式采用</span>
        </div>
        <div v-for="f in sentiment.factors" :key="f.id" class="r-tbl-row r-cols-4">
          <span class="r-cell-stack">
            <b>{{ f.name }}</b>
            <small>{{ f.entersDecisionAt }} · {{ f.caveat }}</small>
          </span>
          <span>{{ (f.availabilityRate * 100).toFixed(0) }}%</span>
          <span :class="f.marginalGainContributionPct > 0 ? 'up' : f.marginalGainContributionPct < 0 ? 'down' : ''">{{ pct(f.marginalGainContributionPct, 2) }}</span>
          <span>{{ f.admittedToFormalScore ? '是' : '否' }}</span>
        </div>
        <p class="r-note">{{ sentiment.conclusion }}</p>
      </div>
    </details>

    <details v-if="analogue?.latest" class="r-fold">
      <summary class="r-fold-sum">扩展 7 维历史相似行情匹配（{{ analogue.latest.independentCount }} 段独立样本）</summary>
      <div class="r-fold-body">
        <p class="r-note">{{ analogue.latest.confidenceLabel }}。匹配特征：{{ analogue.latest.featureNames.join('、') }}。</p>
        <div class="r-tbl-row r-tbl-head r-cols-4">
          <span>未来期限</span>
          <span>中位涨跌</span>
          <span>P25 ~ P75</span>
          <span>上涨比例</span>
        </div>
        <div v-for="h in analogue.latest.horizons" :key="h.horizonDays" class="r-tbl-row r-cols-4">
          <span>未来 {{ h.horizonDays }} 日</span>
          <span :class="(h.medianPct ?? 0) > 0 ? 'up' : (h.medianPct ?? 0) < 0 ? 'down' : ''">{{ h.medianPct !== null ? pct(h.medianPct, 2) : '—' }}</span>
          <span>{{ h.p25Pct !== null && h.p75Pct !== null ? `${pct(h.p25Pct, 1)}~${pct(h.p75Pct, 1)}` : '—' }}</span>
          <span>{{ h.upRatio !== null ? Math.round(h.upRatio * 100) + '%' : `${h.upCount}/${h.count}(低)` }}</span>
        </div>
        <p class="r-note">
          20日立即投入中位数 {{ analogue.latest.immediateVsWait20d.immediateMedianPct !== null ? pct(analogue.latest.immediateVsWait20d.immediateMedianPct, 2) : '—' }}（最深回撤 {{ analogue.latest.immediateVsWait20d.immediateWorstDdPct !== null ? pct(analogue.latest.immediateVsWait20d.immediateWorstDdPct, 2) : '—' }}）
          vs 等 5 日再看中位数 {{ analogue.latest.immediateVsWait20d.wait5dMedianPct !== null ? pct(analogue.latest.immediateVsWait20d.wait5dMedianPct, 2) : '—' }}。
          相似起点日期：{{ analogue.latest.matches.map(m => m.day).join('、') || '暂无' }}。
        </p>
      </div>
    </details>
  </section>
</template>

<style scoped>
.obs-tag {
  color: var(--warn) !important;
  font-weight: 600;
}

.pbo-cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin: 6px 0 10px;
}

.pbo-card {
  background: var(--up-bg);
  border: 1px solid var(--up-border);
  border-radius: 12px;
  padding: 10px 11px;
  display: grid;
  gap: 3px;
}

.pbo-card span {
  font-size: 11px;
  color: var(--soft);
}

.pbo-card b {
  font-family: var(--font-num);
  font-size: 16.5px;
  font-weight: 760;
  color: var(--up);
}

.pbo-card small {
  font-size: 11px;
  color: var(--ink-secondary);
  line-height: 1.45;
}

.fail-list {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--line-strong);
  display: grid;
  gap: 7px;
}

.fail-head {
  font-size: 12px;
  color: var(--ink);
}

.fail-item {
  background: var(--surface-subtle);
  border: 1px solid var(--line);
  border-left: 3px solid var(--warn);
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 11.5px;
}

.fail-item p {
  color: var(--soft);
  margin-top: 3px;
  line-height: 1.5;
}

@media (max-width: 520px) {
  .pbo-cards {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
