<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import minuteData from './minute-study.json'
import studyData from './research.json'
import { shortNames } from './conditions'
import { pct } from './report'

const selectedFund = shallowRef('024481')
const selectedWin = shallowRef<'10' | '20' | '40'>('20')

const stageB = computed(() => minuteData.stageB)
const governance = computed(() => studyData.governance)

const currentModelFund = computed(() =>
  stageB.value?.multiModels.find(m => m.code === selectedFund.value) ?? stageB.value?.multiModels[0],
)
const tradingRows = computed(() => {
  const t = stageB.value?.tradingAcceptance1445
  if (!t) return []
  return [
    { key: 'approved', label: '现行正式模型', tag: '已批准', ...t.approvedBaseline },
    { key: 'direct', label: '新估值直接交易', tag: '已淘汰', ...t.newValuationDirect },
    { key: 'selector', label: '因果动态择优', tag: '仅模拟', ...t.dynamicSelector },
    { key: 'ensemble', label: '因果加权集成', tag: '仅模拟', ...t.weightedEnsemble },
    { key: 'driftband', label: '漂移自动扩带', tag: '仅模拟', ...t.driftBandProtected },
  ]
})

const driftList = computed(() => stageB.value?.managerDrift ?? [])
const exposureList = computed(() => stageB.value?.impliedExposures ?? [])
const hkTwoYear = computed(() => stageB.value?.hkCoverage.twoYear1430Comparison ?? [])
const fundCodes = ['024481', '020900', '017470', '007491', '016874'] as const
const windows = ['10', '20', '40'] as const

const fmt = (v: number | null | undefined, digits = 3) =>
  v === null || v === undefined ? '—' : v.toFixed(digits)
</script>

<template>
  <section v-if="stageB" class="panel mod-panel">
    <div class="mod-head">
      <div>
        <span class="mod-kicker">估值择优 · 调仓识别 · 隐含暴露 · 版本治理</span>
        <h3 class="mod-title">多模型与版本回滚看板</h3>
      </div>
      <span class="mod-badge">正式版 {{ governance?.activeTradingVersion ?? 'trade-v1.0' }}</span>
    </div>

    <p class="mod-note">
      仅使用预测时点前已正式结算的净值更新权重。展示估值与交易信号严格分离验收，候选版本未过前瞻门槛前不参与真实买卖。
    </p>

    <div class="tab-bar" role="tablist" aria-label="选择基金查看六模型对照">
      <button
        v-for="c in fundCodes"
        :key="c"
        class="tab-btn"
        :class="{ active: selectedFund === c }"
        @click="selectedFund = c"
      >
        {{ shortNames[c].slice(0, 2) }}
      </button>
    </div>

    <div v-if="currentModelFund" class="sub-box">
      <div class="sub-top">
        <strong class="sub-label">
          {{ shortNames[currentModelFund.code] }} · 同日配对 {{ currentModelFund.pairedSessions }} 日
        </strong>
        <div class="win-pills">
          <button
            v-for="w in windows"
            :key="w"
            class="win-btn"
            :class="{ active: selectedWin === w }"
            @click="selectedWin = w"
          >
            近{{ w }}日
          </button>
        </div>
      </div>

      <div class="grid-table four-col">
        <span class="th">版本 / 方法</span>
        <span class="th">全期MAE</span>
        <span class="th">近{{ selectedWin }}日MAE</span>
        <span class="th">近{{ selectedWin }}日P90</span>
      </div>
      <div v-for="m in currentModelFund.models" :key="m.id" class="grid-table four-col row-item">
        <span class="cell-name">
          <b class="m-name">{{ m.label }}</b>
          <small class="m-id">{{ m.id }}</small>
        </span>
        <span>{{ fmt(m.paired?.mae, 3) }}</span>
        <span>{{ fmt(m.rolling[selectedWin]?.mae, 3) }}</span>
        <span>{{ fmt(m.rolling[selectedWin]?.p90, 3) }}</span>
      </div>
      <p class="tiny-note">
        动态切换 {{ currentModelFund.switches }} 次 · 展示推荐 <b>{{ currentModelFund.bestDisplayModel }}</b> ·
        正式交易锁定 <b>{{ currentModelFund.approvedTradingModel }}</b>（P90 恶化回退 {{ currentModelFund.fallbackReasons.tail_p90_worsened }} 次，样本不足回退 {{ currentModelFund.fallbackReasons.insufficient_settled_samples }} 次）。
      </p>
    </div>

    <details class="fold">
      <summary class="fold-sum">14:45 展示 vs 交易分离验收（五基共同区间）</summary>
      <div class="grid-table four-col">
        <span class="th">14:45 方案</span>
        <span class="th">估值MAE</span>
        <span class="th">模拟收益</span>
        <span class="th">最大回撤</span>
      </div>
      <div v-for="r in tradingRows" :key="r.key" class="grid-table four-col row-item">
        <span class="cell-name">
          <b>{{ r.label }}</b>
          <small class="m-id">{{ r.tag }}</small>
        </span>
        <span>{{ fmt(r.mae, 3) }}</span>
        <span>{{ pct(r.gain, 2) }}</span>
        <span>{{ pct(r.drawdown, 2) }}</span>
      </div>
      <p class="tiny-note">
        相对正式基准，新估值直接交易的收益差为 {{ fmt(stageB.tradingAcceptance1445.newValuationDirect.gain - stageB.tradingAcceptance1445.approvedBaseline.gain, 2) }} 个百分点。加权集成的平均绝对误差为 {{ fmt(stageB.tradingAcceptance1445.weightedEnsemble.mae, 3) }} 个百分点，收益差为 {{ fmt(stageB.tradingAcceptance1445.weightedEnsemble.gain - stageB.tradingAcceptance1445.approvedBaseline.gain, 2) }} 个百分点。
      </p>
    </details>

    <details class="fold">
      <summary class="fold-sum">主动基金调仓识别（CUSUM · 已剔除港股休市与停牌）</summary>
      <div v-for="dr in driftList" :key="dr.code" class="card-block">
        <div class="sub-top">
          <b>{{ shortNames[dr.code] }}</b>
          <span class="pill" :class="{ warn: dr.currentAlert }">{{ dr.currentLabel }}</span>
        </div>
        <p class="tiny-note">
          累计报警 {{ dr.episodesCount }} 段（均长 {{ dr.avgAlertDurationDays }} 日） · 预剔除港股休市错位 {{ dr.excludedAnomalies.hk_holiday_mismatch }} 日、季报切换 {{ dr.excludedAnomalies.disclosure_switch_day }} 日、低覆盖 {{ dr.excludedAnomalies.low_quote_coverage }} 日。
        </p>
        <p class="tiny-note">
          报警后 5 / 10 / 20 日平均残差：{{ fmt(dr.postAlertErrors['5'].postAlertMae, 3) }} / {{ fmt(dr.postAlertErrors['10'].postAlertMae, 3) }} / {{ fmt(dr.postAlertErrors['20'].postAlertMae, 3) }} pp（平时 {{ fmt(dr.postAlertErrors['5'].nonAlertMae, 3) }} pp）。
          事后下一季报重合度核验：大幅换仓 {{ dr.exPostQuarterVerification.trueTurnoverQuarters }} 季，检出 {{ dr.exPostQuarterVerification.detectedQuarters }} 季，误报 {{ dr.exPostQuarterVerification.falseAlarmQuarters }} 季。
        </p>
      </div>
    </details>

    <details class="fold">
      <summary class="fold-sum">主动基金隐含风险暴露（NNLS / ElasticNet / 卡尔曼）</summary>
      <div v-for="ex in exposureList" :key="ex.code" class="card-block">
        <div class="sub-top">
          <b>{{ shortNames[ex.code] }} · 模型推测暴露</b>
          <span class="m-id">未解释残差占比 {{ ex.unexplainedSharePct.toFixed(1) }}%</span>
        </div>
        <p class="warn-disclaimer">{{ ex.disclaimer }}</p>
        <div class="grid-table three-col">
          <span class="th">ETF 因子</span>
          <span class="th">推测敏感度</span>
          <span class="th">90% 置信区间</span>
        </div>
        <div v-for="f in ex.primaryExposures" :key="f.symbol" class="grid-table three-col row-item">
          <span>{{ f.name }}</span>
          <span>{{ f.weight.toFixed(3) }}</span>
          <span>[{{ f.ci90[0].toFixed(2) }}, {{ f.ci90[1].toFixed(2) }}]</span>
        </div>
        <p class="tiny-note">
          40日样本外 MAE 对照：NNLS {{ ex.methods.nnls['40'].oosMae.toFixed(3) }} · ElasticNet {{ ex.methods.elastic_net['40'].oosMae.toFixed(3) }} · 卡尔曼 {{ ex.methods.kalman.stateSpace.oosMae.toFixed(3) }} · 现行岭回归 {{ ex.methods.current_ridge['40'].oosMae.toFixed(3) }} pp。
        </p>
      </div>
    </details>

    <details class="fold">
      <summary class="fold-sum">历史 14 只港股归档与策略版本回滚演练</summary>
      <p class="tiny-note">
        已按两年十期季报补齐全部 {{ stageB.hkCoverage.disclosedCount }} 只历史港股标的。{{ stageB.hkCoverage.exact5mNote }} {{ stageB.hkCoverage.causal1430Note }}
      </p>
      <div v-for="hk in hkTwoYear" :key="hk.code" class="tiny-note">
        <b>{{ shortNames[hk.code] }}</b>（{{ hk.start }} 至 {{ hk.end }}，{{ hk.count }} 个港股在仓日 14:30）：纯 A 股 MAE {{ hk.mainlandMae }} → 含港股 14:30 闭合柱 MAE <b>{{ hk.withHk1430Mae }}</b> pp。
      </div>
      <div v-if="governance" class="drill-list">
        <div v-for="d in governance.drills" :key="d.scenario" class="drill-row">
          <b>{{ d.label }}</b>
          <span>{{ d.previousVersion }} → {{ d.effectiveVersion }}（保留历史记录 {{ d.preservedRecordsCount }} 条）</span>
        </div>
      </div>
    </details>
  </section>
</template>

<style scoped>
.mod-panel { padding: 15px; font-size: 13px; }
.mod-head, .sub-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; flex-wrap: wrap; }
.mod-kicker { display: block; font-size: 11px; color: var(--soft); }
.mod-title { font-size: 16px; margin-top: 2px; }
.mod-badge { font-size: 11px; font-weight: 600; padding: 3px 8px; border-radius: 6px; background: #e8f4ef; color: var(--teal); }
.mod-note, .tiny-note { color: var(--soft); font-size: 12px; line-height: 1.55; margin: 7px 0; }
.warn-disclaimer { color: #8b4513; background: #fdf6ec; padding: 6px 8px; border-radius: 6px; font-size: 11.5px; line-height: 1.5; margin: 6px 0; }
.tab-bar, .win-pills { display: flex; gap: 5px; flex-wrap: wrap; margin: 8px 0; }
.tab-btn, .win-btn { padding: 5px 10px; border-radius: 7px; background: var(--paper); font-size: 12px; font-weight: 600; color: var(--soft); }
.tab-btn.active, .win-btn.active { background: var(--teal); color: #fff; }
.sub-box, .card-block { background: var(--paper); border: 1px solid var(--line); border-radius: 10px; padding: 10px; margin-top: 8px; }
.sub-label { font-size: 13px; }
.grid-table { display: grid; gap: 4px; align-items: center; padding: 6px 0; font-size: 12px; text-align: right; }
.four-col { grid-template-columns: minmax(0, 1.45fr) repeat(3, minmax(0, 0.85fr)); }
.three-col { grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr) minmax(0, 1.2fr); }
.grid-table > :first-child { text-align: left; min-width: 0; }
.th { color: var(--soft); font-size: 11px; font-weight: 600; }
.row-item { border-top: 1px solid var(--line); font-variant-numeric: tabular-nums; }
.cell-name { display: grid; min-width: 0; }
.m-name { overflow-wrap: anywhere; }
.m-id { font-size: 10.5px; color: var(--soft); overflow-wrap: anywhere; }
.fold { border-top: 1px solid var(--line); margin-top: 10px; padding-top: 4px; }
.fold-sum { color: var(--teal); font-weight: 600; padding: 7px 0; cursor: pointer; }
.pill { font-size: 11px; padding: 2px 7px; border-radius: 5px; background: #e8f4ef; color: var(--teal); }
.pill.warn { background: #fbeae5; color: #963527; }
.drill-list { margin-top: 8px; display: grid; gap: 5px; }
.drill-row { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 4px; font-size: 11.5px; padding-top: 5px; border-top: 1px dashed var(--line); }
@media (max-width: 400px) {
  .mod-panel { padding: 12px; }
  .grid-table { font-size: 11px; }
}
</style>
