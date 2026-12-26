<script setup lang="ts">
import { browserHealth } from './browserHealth'
import { computed } from 'vue'
import { shortNames } from './conditions'
import { executionReview, health, walkForward } from './forward'
import type { HoldingsFile } from './portfolio'
import { money, pct, signedMoney, type Fund, type Pulse, type SignalReview } from './report'

const props = defineProps<{ funds: Fund[]; portfolio?: HoldingsFile | null; pulse?: Pulse; review?: SignalReview }>()
const study = computed(() => walkForward(props.funds))
const checks = computed(() => health(props.funds, props.review, props.pulse))
const trades = computed(() => executionReview(props.funds, props.portfolio))
const latest = computed(() => props.review?.daily?.[0])
</script>

<template>
  <section class="panel r-card">
    <div class="r-head">
      <div>
        <span class="r-kicker">前瞻样本积累 · 源健康 · 实盘交易对照</span>
        <h3 class="r-title">尾盘实测与策略验证</h3>
      </div>
      <span class="r-badge" :class="review?.score ? '' : 'neutral'">
        {{ review?.score ? review.score.version : '积累中' }}
      </span>
    </div>

    <template v-if="review?.score">
      <div class="r-callout">
        <strong>完整尾盘 {{ review.score.forwardSessions }} / {{ review.score.expected }} 日</strong>
        <span>20 日到期买卖 {{ review.score.maturedSignals }} 笔 · {{ review.score.distinctRegimes }} 种市场环境</span>
        <div class="checkpoint-list">
          <span v-for="c in review.score.checkpoints" :key="c.days">
            {{ c.days }} 日复核：{{ c.day ?? '还需 ' + (c.days - review.score.forwardSessions) + ' 个完整交易日' }}
          </span>
        </div>
      </div>

      <details class="r-fold">
        <summary class="r-fold-sum">信号复盘与晋升条件</summary>
        <div class="r-fold-body">
          <p class="r-note">买后跌、卖后涨按净值方向计数。持有后涨跌达到 5% 单独列出，仅作观察。</p>
          <p v-for="r in review.score.outcomes" :key="r.days" class="r-note">
            <b>{{ r.days }} 日</b> · 到期 {{ r.actions }} 笔 · 买后跌 {{ r.wrongBuy }} · 卖后涨 {{ r.wrongSell }} · 持有后大涨 / 大跌 {{ r.missedRise }} / {{ r.missedDrop }}
          </p>
          <p class="r-note">两年等额定投 {{ review.score.equalDca ?? '—' }}% · 参数指纹 <code>{{ review.score.parameters.slice(0, 12) }}</code></p>
          <p v-for="c in review.score.candidates" :key="c.candidateId" class="r-note">
            <b>{{ c.candidateId }}</b> · {{ c.reasons.join('，') || '待人工复核' }}
          </p>
        </div>
      </details>

      <p :class="review.score.dailyEnd !== review.score.minuteEnd ? 'r-disclaimer' : 'r-note'">
        日线研究截至 {{ review.score.dailyEnd }} · 分钟研究截至 {{ review.score.minuteEnd }} · 五基六时点齐全至 {{ review.score.pairedEnd ?? '待核实' }}{{ review.score.dailyEnd !== review.score.minuteEnd ? '，跨期结果不可直接比较' : '' }}
      </p>
    </template>

    <p v-for="s in review?.sources?.filter(x => x.alert)" :key="s.name" class="r-disclaimer">
      {{ s.name }} 连续 {{ s.failures }} 个更新周期异常 · {{ s.status }}
    </p>
    <p v-for="s in browserHealth.filter(x => x.alert)" :key="s.name" class="r-disclaimer">
      本机 {{ s.name }} 连续失败 {{ s.failures }} 次
    </p>

    <details v-if="review && (review.sources?.length || browserHealth.length)" class="r-fold">
      <summary class="r-fold-sum">数据源状态与期指换月</summary>
      <div class="r-fold-body">
        <div v-for="s in review?.sources" :key="s.name" class="r-box feed-state">
          <b>{{ s.name }}</b> · <span :class="{ down: s.alert }">{{ s.status }}</span>
          <span v-if="s.total"> · 覆盖 {{ s.covered }}/{{ s.total }}</span>
          <p class="r-note">数据截至 {{ s.latest ?? '未知' }}<template v-if="s.via"> · {{ s.via }}</template>
            <template v-if="s.status === '待披露' && s.due"> · {{ s.due }} 09:30 起检查延迟</template>
            <template v-if="s.failures"> · {{ s.failures }} 个异常周期</template>
          </p>
          <p v-if="s.success" class="r-note">最近成功检查 {{ s.success }}</p>
          <p v-if="s.missing?.length" class="r-note">缺失或滞后 {{ s.missing.join('、') }}</p>
          <p v-if="s.recovered?.length" class="r-note">备用源已覆盖 {{ s.recovered.join('、') }}</p>
          <p v-if="s.affected?.length" class="r-note">涉及 {{ s.affected.map(code => shortNames[code] ?? code).join('、') }}，以单基估算状态为准</p>
        </div>
        <p v-for="(end, name) in review.score?.sourceDates" :key="name" class="r-note">离线 {{ name }} · 最近样本 {{ end ?? '—' }}</p>
        <template v-if="review.derivatives">
          <p class="r-note">{{ review.derivatives.day }} · 沪深融资余额 {{ review.derivatives.margin ?? '—' }} 亿元</p>
          <p class="r-note">主力 {{ review.derivatives.contract ?? '—' }} 基差 {{ review.derivatives.basis ?? '—' }}% · 近月 {{ review.derivatives.near ?? '—' }} 基差 {{ review.derivatives.nearBasis ?? '—' }}%</p>
          <p v-if="review.derivatives.roll" class="r-disclaimer">主力合约发生切换，基差变化包含期限差异。</p>
        </template>
        <p v-for="s in browserHealth" :key="s.name" class="r-note">本机 {{ s.name }} · 最近成功 {{ s.success ?? '—' }} · 连续失败 {{ s.failures }} 次</p>
      </div>
    </details>

    <div class="r-callout">
      <b>{{ latest?.day ?? '等待交易日' }} · {{ latest?.at ? latest.at + ' 冻结' : '未留存尾盘快照' }}</b>
      <p class="r-note flush">截至 {{ review?.quality?.end ?? '—' }}，14:50 前五只估算齐全 {{ review?.quality?.byCutoff ?? 0 }} / {{ review?.quality?.sessions ?? 0 }} 天。按生成时间统计，送达时间未核实。</p>
    </div>

    <div class="r-tbl-row r-tbl-head r-cols-4">
      <span>近 20 笔</span>
      <span>超带 / 样本</span>
      <span>平均误差</span>
      <span>监测</span>
    </div>
    <div v-for="c in checks" :key="c.code" class="r-tbl-row r-cols-4">
      <b>{{ shortNames[c.code].slice(0, 2) }}</b>
      <span>{{ c.count ? c.outside + '/' + c.count : '—' }}</span>
      <span>{{ c.mae ?? '—' }}</span>
      <b :class="c.shift || c.status === '误差超限' ? 'warn-text' : ''">{{ c.status }}</b>
    </div>

    <details class="r-fold">
      <summary class="r-fold-sum">如何识别估值失效？</summary>
      <div class="r-fold-body">
        <p class="r-note">仅核对原买卖模型的云端冻结记录。至少 10 笔且超误差带比例超过 30% 时标记超限。风格偏移是统计预警，无法确认经理已调仓。</p>
        <p v-for="c in checks.filter(x => ['024481', '016874'].includes(x.code))" :key="c.code" class="r-note">
          {{ shortNames[c.code] }} · {{ c.paired }} 笔同日配对，展示模型相对买卖模型的平均绝对误差差值 {{ c.delta ?? '—' }} 个百分点。负值代表改善。滚动融合回放 {{ c.blendCount }} 笔，误差差值 {{ c.blendDelta ?? '—' }}。
        </p>
        <p class="r-note">融合模拟只看前 10 笔配对。展示误差高出 0.1 个百分点时回退到原模型，低 0.1 个百分点时采用展示模型，否则各半。预警不修改买卖信号。</p>
      </div>
    </details>

    <h4 class="r-subtitle">实际交易与不操作对照</h4>
    <p class="r-note">仅统计新版记账中已确认的交易。以确认日起第 20 个交易日的份额价值对比实际金额，卖出按保留到账现金计算。正值代表该笔操作相对不动更有利。</p>
    <p v-if="!trades.length" class="r-note">尚无确认记录。历史持仓、校准和待确认订单不补作成交。</p>
    <p v-for="(r, i) in trades" :key="i" class="r-note">
      {{ r.pricing ?? r.day }} · {{ shortNames[r.code] }} · {{ r.side === 'buy' ? '买' : '卖' }} {{ money(r.amount) }} · {{ !r.pricing ? '旧记录未标计价日' : r.delta === null ? '等待完整净值' : r.end + ' 对照 ' + signedMoney(r.delta) }}<template v-if="r.vsEqual !== null"> · 相比同日等额分投五基 {{ signedMoney(r.vsEqual) }}</template>
    </p>

    <h4 class="r-subtitle">简化对照 · 滚动样本外模拟</h4>
    <template v-if="study">
      <p class="r-note">{{ study.start }} 至 {{ study.end }} · {{ study.folds }} 个独立计息区间，末尾 {{ study.unused }} 天未满一段。</p>
      <div class="r-callout" :class="study.robust ? '' : 'warn'">
        <b>{{ study.robust ? '三组参数均通过对照，仍需实测' : '动态分配未稳定胜过分档等权' }}</b>
        <p class="r-note flush">仅模拟。当前买卖规则不变，包含亏损减仓的方案不用于下单。</p>
      </div>
      <div class="r-tbl-row r-tbl-head r-cols-4">
        <span>方案</span>
        <span>收益</span>
        <span>最大回撤</span>
        <span>费用(元)</span>
      </div>
      <div v-for="r in study.rows" :key="r.label" class="r-tbl-row r-cols-4">
        <b>{{ r.label }}</b>
        <span :class="r.gain > 0 ? 'up' : r.gain < 0 ? 'down' : ''">{{ pct(r.gain, 1) }}</span>
        <span>{{ pct(r.drawdown, 1) }}</span>
        <span>{{ r.fees }}</span>
      </div>

      <details class="r-fold">
        <summary class="r-fold-sum">逐段比较与降级条件</summary>
        <div class="r-fold-body">
          <p class="r-note">各以 1 万元起步，等权持有一次买完，定投每段投入 1,000 元直至用完。其他方案每 20 个共同净值日调整，使用此前 60 日数据，次日按净值模拟成交。赎回费假设 0.5%，高费情景 1.5%。卖出回款从下一轮调仓起可用，现金不计息。</p>
          <p class="r-note">同时站上短期与 60 日均线的基金达到 4 只、2～3 只、少于 2 只时，目标总仓位分别为 90%、60%、30%。组合回撤达到 10% 再减半。动态方案结合动量、波动与相关性，单只上限 30%。</p>
          <p class="r-note">动态 20 日连续三段落后分档等权，下一段改用等权。每段按前 19 日已知收益判断，本期共降级 {{ study.rows[6].pauses }} 次。稳健条件为三组动态参数均跑赢分档等权且最大回撤不扩大。</p>
          <div class="r-tbl-row r-tbl-head r-cols-4">
            <span>起始日</span>
            <span>环境</span>
            <span>降级版</span>
            <span>分档等权</span>
          </div>
          <div v-for="r in study.periods" :key="r.day" class="r-tbl-row r-cols-4">
            <span>{{ r.day.slice(2) }}</span>
            <span>{{ r.regime }}</span>
            <span :class="r.gain > 0 ? 'up' : r.gain < 0 ? 'down' : ''">{{ pct(r.gain, 1) }}</span>
            <span :class="r.control > 0 ? 'up' : r.control < 0 ? 'down' : ''">{{ pct(r.control, 1) }}</span>
          </div>
        </div>
      </details>
    </template>
    <p v-else class="r-note">需至少 81 个五基同步净值日。</p>
  </section>
</template>

<style scoped>
.checkpoint-list {
  display: grid;
  gap: 2px;
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--ink-secondary);
}

.flush {
  margin: 4px 0 0;
}

.warn-text {
  color: var(--warn);
}
.feed-state { overflow-wrap: anywhere; font-size: 13px; margin-block: 8px; }
</style>
