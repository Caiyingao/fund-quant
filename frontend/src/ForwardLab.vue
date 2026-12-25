<script setup lang="ts">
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
  <section class="panel lab">
    <h3>尾盘实测与策略验证</h3>
    <div class="overview">
      <strong>{{ latest?.day ?? '等待交易日' }} · {{ latest?.at ? latest.at + ' 冻结' : '未留存尾盘快照' }}</strong>
      <p>截至 {{ review?.quality?.end ?? '—' }}，14:50 前五只估算齐全 {{ review?.quality?.byCutoff ?? 0 }} / {{ review?.quality?.sessions ?? 0 }} 天。按生成时间统计，送达时间未核实。</p>
    </div>
    <div class="line small"><span>近 20 笔</span><span>超带 / 样本</span><span>平均误差</span><span>监测</span></div>
    <div v-for="c in checks" :key="c.code" class="line">
      <b>{{ shortNames[c.code].slice(0, 2) }}</b><span>{{ c.count ? c.outside + '/' + c.count : '—' }}</span>
      <span>{{ c.mae ?? '—' }}</span><b :class="{ warn: c.shift || c.status === '误差超限' }">{{ c.status }}</b>
    </div>
    <details>
      <summary>如何识别估值失效？</summary>
      <p>仅核对原买卖模型的云端冻结记录。至少 10 笔且超误差带比例超过 30% 时标记超限。风格偏移是统计预警，无法确认经理已调仓。</p>
      <p v-for="c in checks.filter(x => ['024481','016874'].includes(x.code))" :key="c.code">
        {{ shortNames[c.code] }} · {{ c.paired }} 笔同日配对，展示模型相对买卖模型的平均绝对误差差值 {{ c.delta ?? '—' }} 个百分点。负值代表改善。滚动融合回放 {{ c.blendCount }} 笔，误差差值 {{ c.blendDelta ?? "—" }}。
      </p>
      <p>融合模拟只看前 10 笔配对。展示误差高出 0.1 个百分点时回退到原模型，低 0.1 个百分点时采用展示模型，否则各半。预警不修改买卖信号。</p>
    </details>
    <h3>实际交易与不操作对照</h3>
    <p>仅统计新版记账中已确认的交易。以确认日起第 20 个交易日的份额价值对比实际金额，卖出按保留到账现金计算。正值代表该笔操作相对不动更有利。</p>
    <p v-if="!trades.length">尚无确认记录。历史持仓、校准和待确认订单不补作成交。</p>
    <p v-for="(r,i) in trades" :key="i">{{ r.pricing ?? r.day }} · {{ shortNames[r.code] }} · {{ r.side === 'buy' ? '买' : '卖' }} {{ money(r.amount) }} · {{ !r.pricing ? '旧记录未标计价日' : r.delta === null ? '等待完整净值' : r.end + ' 对照 ' + signedMoney(r.delta) }}<template v-if="r.vsEqual !== null"> · 相比同日等额分投五基 {{ signedMoney(r.vsEqual) }}</template></p>
    <h3>简化对照 · 滚动样本外模拟</h3>
    <template v-if="study">
      <p>{{ study.start }} 至 {{ study.end }} · {{ study.folds }} 个独立计息区间，末尾 {{ study.unused }} 天未满一段。</p>
      <div class="overview">
        <strong>{{ study.robust ? '三组参数均通过对照，仍需实测' : '动态分配未稳定胜过分档等权' }}</strong>
        <p>仅模拟。当前买卖规则不变，包含亏损减仓的方案不用于下单。</p>
      </div>
      <div class="line small"><span>方案</span><span>收益</span><span>最大回撤</span><span>费用 / 元</span></div>
      <div v-for="r in study.rows" :key="r.label" class="line">
        <b>{{ r.label }}</b><span>{{ pct(r.gain, 1) }}</span><span>{{ pct(r.drawdown, 1) }}</span><span>{{ r.fees }}</span>
      </div>
      <details>
        <summary>逐段比较与降级条件</summary>
        <p>各以 1 万元起步，等权持有一次买完，定投每段投入 1,000 元直至用完。其他方案每 20 个共同净值日调整，使用此前 60 日数据，次日按净值模拟成交。赎回费假设 0.5%，高费情景 1.5%。忽略到账等待，现金不计息。</p>
        <p>同时站上短期与 60 日均线的基金达到 4 只、2～3 只、少于 2 只时，目标总仓位分别为 90%、60%、30%。组合回撤达到 10% 再减半。动态方案结合动量、波动与相关性，单只上限 30%。</p>
        <p>动态 20 日连续三段落后分档等权，下一段改用等权。每段按前 19 日已知收益判断，本期共降级 {{ study.rows[6].pauses }} 次。稳健条件为三组动态参数均跑赢分档等权且最大回撤不扩大。</p>
        <div class="line small"><span>起始日</span><span>环境</span><span>降级版</span><span>分档等权</span></div>
        <div v-for="r in study.periods" :key="r.day" class="line">
          <span>{{ r.day.slice(2) }}</span><span>{{ r.regime }}</span><span>{{ pct(r.gain,1) }}</span><span>{{ pct(r.control,1) }}</span>
        </div>
      </details>
    </template>
    <p v-else>需至少 81 个五基同步净值日。</p>
  </section>
</template>

<style scoped>
.lab { padding: 15px; font-size: 13px; }
h3:not(:first-child) { margin-top: 18px; }
.overview { color: var(--brand-dark); background: var(--brand-soft); border-radius: 12px; padding: 12px; margin: 10px 0; }
p { color: var(--soft); line-height: 1.65; margin-top: 6px; }
.line { display: grid; grid-template-columns: 1.35fr 1fr 1fr 1.05fr; align-items: center; gap: 3px; padding: 9px 0; text-align: right; font-size: 12px; border-bottom: 1px solid var(--line); }
.line > :first-child { text-align: left; }
.small { color: var(--soft); }
.warn { color: #a34c04; }
summary { font-weight: 650; }
@media(max-width: 360px) { .line { font-size: 11px; } .lab { padding: 12px; } }
</style>
