<script setup lang="ts">
import { computed } from 'vue'
import { classify, defenseReview } from './defense'
import { shortNames } from './conditions'
import { pct, type Fund, type SignalReview } from './report'

const props = defineProps<{ funds: Fund[]; review?: SignalReview }>()
const quality = computed(() => props.review?.quality)
const reviewPath = computed(() => defenseReview(props.funds))
const state = computed(() => reviewPath.value?.now)
const phases = { 20: '防守', 50: '观察', 80: '恢复' }
const signals = { buy: '加仓', hold: '不动', sell: '减仓', pending: '待定' }
const show = (x: number | null) => x === null ? '—' : pct(x)
</script>

<template>
  <section class="panel r-card">
    <template v-if="state && reviewPath">
      <div class="r-head">
        <div>
          <span class="r-kicker">模拟状态机 · {{ state.day }}</span>
          <h3 class="r-title">防守与恢复</h3>
        </div>
        <span class="r-badge">{{ classify(state) }}</span>
      </div>

      <div class="phases">
        <b v-for="(label, stage) in phases" :key="stage" :class="{ active: state.stage === Number(stage) }">
          {{ label }}
        </b>
      </div>

      <p class="r-note">自 {{ state.since }} 进入{{ phases[state.stage] }}阶段。五基等权走势距近 20 日区间高点 {{ pct(state.dd, 1) }}，近 5 日 {{ pct(state.ret5, 1) }}。</p>
      <p v-if="state.stage === 20" class="r-note">恢复观察需至少 3 只守住 20 日线且组合近 5 日上涨，已连续满足 {{ state.rebound }}/3 日。</p>
      <p v-else-if="state.stage === 50" class="r-note">进一步恢复需 4 只守住 20 日线、至少 3 只短均线高于长均线且组合近 5 日上涨，已连续满足 {{ Math.min(5, state.strong) }}/5 日。</p>
      <p v-else class="r-note">若连续两日只有 2 只或更少守住 20 日线，将回到观察阶段。</p>

      <details class="r-fold">
        <summary class="r-fold-sum">相似历史片段 · {{ reviewPath.matches.length }} 段</summary>
        <div class="r-fold-body">
          <p class="r-note">按回撤、近 5 日涨跌和均线强弱匹配，片段至少间隔 20 个交易日。仅展示之后的等权走势，不预测胜率。</p>
          <div v-if="reviewPath.matches.length" class="r-tbl-row r-tbl-head r-cols-4">
            <span>起点</span>
            <span>5 日</span>
            <span>10 日</span>
            <span>20 日</span>
          </div>
          <div v-for="m in reviewPath.matches" :key="m.day" class="r-tbl-row r-cols-4">
            <span>{{ m.day.slice(2) }}</span>
            <span v-for="(x, i) in m.returns" :key="i" :class="x > 0 ? 'up' : x < 0 ? 'down' : ''">{{ pct(x, 1) }}</span>
          </div>
          <p v-if="!reviewPath.matches.length" class="r-note">没有满足条件且已走完 20 个交易日的片段。</p>
        </div>
      </details>
    </template>

    <div class="r-head audit-head">
      <h3 class="r-title">每日决策成绩单</h3>
      <span class="r-badge neutral">已记录 {{ review?.days ?? 0 }} 日</span>
    </div>

    <div v-if="quality?.sessions" class="r-callout">
      <b>14:50 前五只估算齐全 {{ quality.byCutoff }} / {{ quality.sessions }} 天</b>
      <p class="r-note flush">截至 {{ quality.end }} 的最近 {{ quality.sessions }} 个共同净值日，首次尾盘估算齐全 {{ quality.complete }} 天，缺 {{ quality.missing }} 笔。按报告生成时间统计，网页发布可能更晚。</p>
      <p v-if="quality.count" class="r-note flush">核对 {{ quality.count }} 笔 · 平均绝对误差 {{ quality.mae }} 个百分点，平均偏差（估算减实际）{{ quality.bias }} 个百分点，超误差带 {{ quality.outside }} 笔。</p>
      <p v-if="quality.complete < 20" class="r-note flush">尚未积累 20 个完整交易日，误差分布仅供观察。</p>
      <p v-else class="r-note flush">90% 的绝对误差不超过 {{ quality.p90 }} 个百分点。</p>
    </div>

    <p class="r-note">最近 20 个交易日的首次尾盘快照。缺失日单列，本机临时补算不写入云端。</p>
    <details v-for="d in review?.daily" :key="d.day" class="r-fold">
      <summary class="r-fold-sum">{{ d.day }} · {{ d.at ? d.at + ' 记录 ' + d.valid + '/5 只有效' : '未留存快照' }}</summary>
      <div class="r-fold-body">
        <template v-if="d.at">
          <div class="r-tbl-row r-tbl-head r-cols-5">
            <span>基金 / 方向</span>
            <span v-for="h in review?.horizons" :key="h.days">{{ h.days }} 日</span>
          </div>
          <div v-for="r in d.rows" :key="r.code" class="r-tbl-row r-cols-5">
            <span>{{ shortNames[r.code].slice(0, 2) }} {{ signals[r.verdict] }}</span>
            <span v-for="(x, i) in r.forward" :key="i" :class="(x ?? 0) > 0 ? 'up' : (x ?? 0) < 0 ? 'down' : ''">{{ x === null ? '—' : pct(x, 1) }}</span>
          </div>
          <p class="r-note">表内为基金实际净值涨跌，未到期留空。仅加减仓统计方向。</p>
        </template>
        <p v-else class="r-note">缺少尾盘记录，未计入方向统计。</p>
      </div>
    </details>

    <template v-if="review?.recent.length">
      <p class="r-note">最近一次 {{ review.recent[0].day }} {{ review.recent[0].at }}。按生成时持仓记录，未确认净值留空。</p>
      <div class="r-tbl-row r-tbl-head r-cols-4">
        <span>基金</span>
        <span>信号</span>
        <span>估算</span>
        <span>实际</span>
      </div>
      <div v-for="r in review.recent" :key="r.code" class="r-tbl-row r-cols-4">
        <span>{{ shortNames[r.code].slice(0, 4) }}</span>
        <span>{{ signals[r.verdict] }}</span>
        <span>{{ show(r.move) }}</span>
        <span>{{ show(r.actual) }}</span>
      </div>
      <p v-if="review.count" class="r-note">已核对 {{ review.count }} 笔估值，平均绝对误差 {{ review.mae }} 个百分点，{{ review.outside }} 笔超出误差带。</p>
      <p class="r-note">按当天正式净值起算。加后涨、减后跌记为方向符合。未计费用和仓位大小，仅统计已到期的加减仓信号。</p>
      <div v-for="h in review.horizons" :key="h.days" class="r-tbl-row r-cols-2">
        <span>{{ h.days }} 个交易日后</span>
        <b>{{ h.count ? h.positive + ' / ' + h.count + ' 笔符合' : '等待样本' }}</b>
      </div>
      <details v-if="review.byFund?.length" class="r-fold">
        <summary class="r-fold-sum">逐只核对估算和操作方向</summary>
        <div class="r-fold-body">
          <p class="r-note">误差按最近 20 笔可核对估算计算，单位为百分点。方向按留存记录内已满 10 个交易日的加减仓信号统计，显示符合笔数 / 总笔数。</p>
          <div class="r-tbl-row r-tbl-head r-cols-4">
            <span>基金</span>
            <span>平均误差</span>
            <span>超出范围</span>
            <span>方向符合</span>
          </div>
          <div v-for="f in review.byFund" :key="f.code" class="r-tbl-row r-cols-4">
            <span>{{ shortNames[f.code].slice(0, 4) }}</span>
            <span>{{ f.mae ?? '—' }}</span>
            <span>{{ f.count ? f.outside + '/' + f.count : '—' }}</span>
            <span>{{ f.actions ? f.correct + '/' + f.actions : '—' }}</span>
          </div>
        </div>
      </details>
    </template>
    <p v-else class="r-note">尚无尾盘记录。交易日首次尾盘报告生成后留档，再用正式净值核对。未用历史回测补填。</p>
    <p class="r-note">仅作研究，买卖建议仍以「今日决策」为准。</p>
  </section>
</template>

<style scoped>
.phases {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  margin: 12px 0;
  padding: 4px;
  border-radius: 12px;
  background: var(--surface-muted);
}

.phases b {
  text-align: center;
  padding: 7px 6px;
  border-radius: 9px;
  font-size: 12.5px;
  font-weight: 620;
  color: var(--soft);
}

.phases b.active {
  background: var(--brand-dark);
  color: #ffffff;
  font-weight: 700;
  box-shadow: 0 2px 8px rgba(6, 50, 42, 0.22);
}

.audit-head {
  border-top: 1px solid var(--line);
  margin-top: 14px;
  padding-top: 14px;
}

.flush {
  margin: 4px 0 0;
}
</style>
