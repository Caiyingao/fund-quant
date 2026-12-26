<script setup lang="ts">
import rules from './params.json' with { type: 'json' }
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, shallowRef, useTemplateRef } from 'vue'
import {
  ArrowUpRight,
  ArrowUp,
  SlidersHorizontal,
  ShieldAlert,
  TrendingUp,
  PauseCircle,
  HelpCircle,
  Calculator,
  ChevronDown,
  AlertTriangle,
} from '@lucide/vue'
import { type Evidence, type Ma500, colors, price, pct, money, signedMoney } from './report'
import type { DecisionRow, Market } from './conditions'
import PriceBand from './PriceBand.vue'
import type { Zone } from './zones'
import RiskPanel from './RiskPanel.vue'

const FundChart = defineAsyncComponent(() => import('./FundChart.vue'))
const chartBox = useTemplateRef<HTMLElement>('chartBox')
const loadChart = shallowRef(false)
let observer: IntersectionObserver | undefined
onMounted(() => {
  if (!('IntersectionObserver' in window) || !chartBox.value) {
    loadChart.value = true
    return
  }
  observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) {
      loadChart.value = true
      observer?.disconnect()
    }
  }, { rootMargin: '350px' })
  observer.observe(chartBox.value)
})
onUnmounted(() => observer?.disconnect())

const props = defineProps<{
  ma500?: Ma500 | null
  evidence?: Evidence
  row: DecisionRow
  zone: Zone
  market: Market
  expired: boolean
  inSheet?: boolean
}>()

defineEmits<{ edit: [] }>()

const fund = computed(() => props.row.fund)
const snapshot = computed(() => props.row.snapshot)
const match = computed(() => props.ma500?.matches[fund.value.code])
const period = shallowRef(120)
const showLongMA = shallowRef(true)
const simAddAmount = ref('2000')

const simAddResult = computed(() => {
  const add = Math.max(0, Number(simAddAmount.value) || 0)
  const h = props.row.holding
  if (!add || h.shares <= 0 || h.amount <= 0) return null
  const newAmount = h.amount + add
  const newCost = h.cost + add
  const newRet = (newAmount / newCost - 1) * 100
  const newBreakeven = newCost > newAmount ? (newCost / newAmount - 1) * 100 : 0
  const savedGain = Math.max(0, h.breakevenPct - newBreakeven)
  return { add, newRet, newBreakeven, savedGain }
})

const timingLabel = computed(() => {
  if (snapshot.value?.live && snapshot.value.asOf) {
    return `行情 ${snapshot.value.asOf.slice(11, 19)} · 有效至 ${snapshot.value.expires?.slice(11, 19)}`
  }
  if (fund.value.latest === props.market.day) return '正式净值已更新'
  if (props.market.status === '已收盘') return '已过 15:00 · 等待正式净值'
  if (snapshot.value?.reference) return '上次估算仅供查看，不用于操作'
  if (props.market.status === '休市') return '今日休市 · 下个交易日 14:45 看尾盘'
  return props.expired ? '历史行情仅供复盘' : '等待有效行情'
})

// Keep the confirmed NAV checklist independent of the intraday estimate.
const trend = computed(() => {
  const { fund, fast, slow, nav, ma20Streak, confirmedAdvice } = props.row
  const threshold = fund.triggers.standMa20Pct
  const earlier = fund.series.at(-6)?.[2]
  const rising = earlier === undefined ? null : fast >= earlier
  const limit = Math.max(rules.minDeviationPct, rules.maxSigma * (fund.volatility?.sigma20 ?? rules.fallbackSigma))
  const premium = (nav / fast - 1) * 100
  const status = !ma20Streak ? `未超过 ${rules.maFast} 日线`
    : ma20Streak < rules.stableDays ? '已连续 ' + ma20Streak + ' 天'
    : rising === false ? '均线仍在下降'
    : premium > limit ? '高出均线太多' : `已满 ${rules.stableDays} 天`
  const next = threshold > 0
    ? '下一交易日净值约需涨 ' + threshold.toFixed(2) + `% 才能碰到当天的 ${rules.maFast} 日线。`
    : threshold < 0
      ? '下一个交易日净值若下跌约 ' + Math.abs(threshold).toFixed(2) + `%，就会回到当天的 ${rules.maFast} 日均线。`
      : `下一个交易日净值需要上涨，才有机会超过 ${rules.maFast} 日均线。`
  return {
    loss: confirmedAdvice.state === 'LOSS',
    status, next, rising, limit, premium,
    direction: fast > slow ? '短期走势较强' : fast < slow ? '短期走势偏弱' : '两条均线持平',
  }
})

const feeGroups = computed(() => {
  const h = props.row.holding
  return [
    { rate: '免赎回费', shares: h.freeShares },
    { rate: '收取 0.5%', shares: h.fee05Shares - h.uncertainShares },
    { rate: '待核实，最多 0.5%', shares: h.uncertainShares },
    { rate: '收取 1.5%', shares: h.fee15Shares },
  ].filter(group => group.shares > 0)
})

const averages = computed(() => {
  const { ma100, ma250, dev100, dev250 } = fund.value.longMA
  return [
    { days: 100, value: ma100, gap: dev100 },
    { days: 250, value: ma250, gap: dev250 },
  ]
})

const chartMetrics = computed(() => {
  const r = props.row
  const standPct = fund.value.triggers.standMa20Pct
  const trendGap = ((r.fast / r.slow) - 1) * 100
  const dev250 = fund.value.longMA.dev250
  const dev100 = fund.value.longMA.dev100
  const longDev = dev250 ?? dev100
  const vol = fund.value.volatility

  const items = [
    {
      label: '企稳指标（能否加仓）',
      value: r.nav > r.fast ? `已站上 · 连站 ${r.ma20Streak}/${rules.stableDays} 天` : `未达标 · 还差 +${Math.max(0.1, standPct).toFixed(1)}%`,
      note: r.nav > r.fast ? `连站 ${rules.stableDays} 天后还需核对均线、偏离和预算` : `净值需先站上 ${rules.maFast} 日线`,
      tone: r.verdict === 'buy' ? 'good' : 'muted',
    },
    {
      label: `中期趋势（${rules.maFast}/${rules.maSlow} 强弱）`,
      value: r.fast > r.slow ? `多头偏强 (${pct(trendGap, 1)})` : `空头偏弱 (${pct(trendGap, 1)})`,
      note: r.fast > r.slow ? `${rules.maFast} 日均线在 ${rules.maSlow} 日均线上方` : `${rules.maFast} 日均线尚未超过 ${rules.maSlow} 日均线`,
      tone: r.fast > r.slow ? 'good' : 'warn',
    },
    {
      label: dev250 !== null ? '年线位置（历史高低）' : '半年线位置（历史高低）',
      value: longDev === null
        ? '历史较短'
        : longDev <= -15
          ? `低位区 (${pct(longDev, 1)})`
          : longDev >= 15
            ? `高位区 (${pct(longDev, 1)})`
            : `中位区 (${pct(longDev, 1)})`,
      note: longDev !== null && longDev <= -15
        ? '低于长期均线，单凭位置不能确认反转'
        : longDev !== null && longDev >= 15
          ? '位置偏高，盈利后严守止盈线'
          : '位置中性，按企稳与趋势信号执行',
      tone: longDev !== null && longDev <= -15 ? 'good' : longDev !== null && longDev >= 15 ? 'warn' : 'muted',
    },
    {
      label: '波动温度（仓位节奏）',
      value: vol?.annVol60 ? `${vol.regime} (${vol.annVol60}%)` : '暂无波动数据',
      note: !vol?.annVol60 ? '等待可用的波动率数据' : vol.regime === '高波动' ? `触发加仓时，按基础金额的 ${100*rules.highVolDiscount}% 计` : '按常规比例测算基础金额',
      tone: vol?.regime === '高波动' ? 'warn' : 'muted',
    },
  ]

  const todayUse = r.verdict === 'buy' ? '本次模型建议加仓 ' + money(r.allocation.suggestedAmount) + '，仅在当前快照有效期内参考。'
    : r.verdict === 'sell' ? '本次模型建议减仓 ' + r.sellSharesNow.toFixed(2) + ' 份，请先核对支付宝实际费用。'
    : r.guide?.hint ?? r.plainHint
  return { items, todayUse }
})

const chartKeys = computed(() => {
  const base = [
    { label: '单位净值 ' + price(props.row.nav), color: colors[0] },
    { label: `MA${rules.maFast} ` + price(props.row.fast), color: colors[1] },
    { label: `MA${rules.maSlow} ` + price(props.row.slow), color: colors[2] },
  ]
  if (showLongMA.value) {
    if (fund.value.longMA.ma100 !== null) base.push({ label: 'MA100 ' + price(fund.value.longMA.ma100), color: '#8a5a9e' })
    if (fund.value.longMA.ma250 !== null) base.push({ label: 'MA250 ' + price(fund.value.longMA.ma250), color: '#c45b4d' })
  }
  return base
})
</script>

<template>
  <article class="detail-stack">
    <section class="panel detail">
      <div class="heading">
        <small>{{ fund.code }} · {{ fund.latest }} 确认净值 {{ price(row.nav) }}</small>
        <a v-if="!inSheet" class="return" href="#home"><ArrowUp :size="14" />返回顶部</a>
      </div>
      <div class="title-bar">
        <h2>
          <a :href="'https://fund.eastmoney.com/' + fund.code + '.html'" target="_blank" rel="noopener">
            {{ fund.name }} <ArrowUpRight :size="16" />
          </a>
        </h2>
        <span v-if="fund.volatility?.annVol60" class="vol-pill" :class="{ high: fund.volatility.regime === '高波动' }">
          {{ fund.volatility.regime }} · {{ fund.volatility.annVol60 }}%
        </span>
      </div>

      <!-- Direct Action Card: 1-second answer -->
      <section class="decision-card" :class="row.guide ? 'vcard-hold' : 'vcard-' + row.verdict">
        <div class="decision-top">
          <span class="decision-kicker">
            <TrendingUp v-if="row.verdict === 'buy'" :size="16" />
            <ShieldAlert v-else-if="row.verdict === 'sell'" :size="16" />
            <HelpCircle v-else-if="row.verdict === 'pending'" :size="16" />
            <PauseCircle v-else :size="16" />
            {{ row.guide ? '持仓参考 · ' + fund.latest : '今日操作 · ' + row.sourceTag }}
          </span>
          <span class="decision-time">{{ timingLabel }}</span>
        </div>

        <div class="decision-main">
          <strong class="decision-title">{{ row.guide?.label ?? row.verdictLabel }}</strong>
          <span v-if="!row.guide" class="sub-state">{{ row.action }}</span>
          <span class="live-move" :class="row.changePct > 0 ? 'up' : row.changePct < 0 ? 'down' : ''">
            {{ row.changeLabel }} {{ pct(row.changePct) }}
            <small v-if="snapshot?.live && snapshot.band && !snapshot.valuation">（±{{ snapshot.band.toFixed(2) }}%）</small>
          </span>
        </div>

        <!-- Visual 3-Day MA20 Stabilization Progress Dots -->
        <div v-if="trend.loss" class="streak-bar" :aria-label="rules.maFast + '日线企稳进度'">
          <span class="sb-label">MA{{ rules.maFast }} 企稳进度</span>
          <div class="sb-dots">
            <i v-for="step in rules.stableDays" :key="step" :class="{ filled: row.ma20Streak >= step }" />
          </div>
          <b class="sb-text">{{ Math.min(rules.stableDays, row.ma20Streak) }}/{{ rules.stableDays }} 日 · {{ trend.status }}</b>
        </div>

        <p v-if="row.dayView?.source === '收盘估算'" class="decision-detail">
          今日预计盈亏 {{ signedMoney(row.dayView.profit) }}，预计市值 {{ money(row.dayView.amount) }}。按已确认份额和收盘行情估算，仅供参考。
        </p>
        <p v-if="snapshot?.valuation || snapshot?.closeEstimate?.adaptive || snapshot?.noonEstimate?.adaptive" class="decision-detail">
          涨跌和盈亏按动态重仓权重估算。买卖建议沿用原模型<span v-if="row.estMove != null">（信号参考涨跌 {{ pct(row.estMove) }}<template v-if="snapshot?.live && snapshot.band"> ±{{ snapshot.band.toFixed(2) }}%</template>）</span>。
        </p>
        <p class="decision-reason">{{ row.guide?.hint ?? row.plainHint }}</p>
        <p v-if="row.guide?.previous" class="decision-detail">{{ row.guide.previous }}（仅供复盘）</p>
        <p v-if="!row.guide && row.reason !== row.plainHint" class="decision-detail">{{ row.reason }}</p>
        <p v-if="market.status === '已收盘' && snapshot?.sectorClose?.at.startsWith(market.day)" class="decision-detail">
          参考 ETF {{ snapshot.sectorClose.symbol.slice(2) }} 收盘 {{ pct(snapshot.sectorClose.move) }}，基金涨跌以正式净值为准。
        </p>

        <p v-if="ma500 && match?.correlations" class="decision-detail">
          {{ ma500.day.slice(5) }} 定投研究 · {{ match.tracked ? '跟踪标的' : '动态匹配' }}「{{ ma500.levels[match.symbol].name }}」相对 MA500 {{ pct(ma500.levels[match.symbol].gap) }}，模拟 {{ match.multiple }} 倍。未计入操作建议。
        </p>
        <details v-if="evidence" class="r-fold proof">
          <summary class="r-fold-sum proof-sum">判断置信度 · {{ evidence.level }} · 相似走势 {{ evidence.count }} 段</summary>
          <div class="r-fold-body">
            <p v-if="evidence.median !== null">截至 {{ fund.latest }}，相似走势后 10 个交易日的涨跌中位数为 {{ pct(evidence.median) }}，其中 {{ evidence.positive }} 段上涨。</p>
            <p v-else>没有找到已走完 10 个交易日的相似走势。</p>
            <p v-if="evidence.errorCount">原买卖模型近 {{ evidence.errorCount }} 次尾盘估算平均偏差 {{ evidence.mae }} 个百分点，{{ evidence.outside }} 次超出误差带。</p>
            <p v-else>尚无可核对的尾盘估算。收盘拟合误差单独列在下方。</p>
            <p>按净值偏离 {{ rules.maFast }} 日线、两条均线的差距和近 5 日涨跌匹配。至少 5 段不重叠走势和 10 笔尾盘实测才评价误差。样本数量不能代表买卖成功率。</p>
          </div>
        </details>

        <!-- Action-specific execution strip -->
        <div v-if="row.verdict === 'buy'" class="exec-strip">
          建议金额 <b>{{ money(row.allocation.suggestedAmount) }}</b>（现金池 {{ row.allocation.suggestedPct }}%，优先级 #{{ row.allocation.priority }}）
        </div>

        <div v-else-if="row.verdict === 'sell'" class="exec-strip sell">
          今日可卖 <b>{{ row.sellSharesNow.toFixed(2) }} 份</b>（免赎回费 {{ row.holding.freeShares.toFixed(2) }} 份，按最高 0.5% 估算 {{ row.holding.fee05Shares.toFixed(2) }} 份）
          <template v-if="row.holding.fee15Shares > 0">
            · 另有 <b>{{ row.holding.fee15Shares.toFixed(2) }} 份</b> 不满 7 天（{{ row.holding.fee15UnlockDate }} 到期后再卖）
          </template>
        </div>

        <p v-if="snapshot?.styleDrift && snapshot.driftNote" class="drift-warn">
          <AlertTriangle :size="14" />{{ snapshot.driftNote }}
        </p>
      </section>

      <PriceBand :zone="zone" :row="row" />
      <!-- Real Holding Strip -->
      <section class="holding-box">
        <div class="holding-head">
          <span>{{ !row.holding.shares ? row.holdingLabel : row.isLossMode ? '持仓亏损' : row.state === 'ARMED' ? '利润保护中' : '回本观察期' }}</span>
          <button type="button" class="inline-edit" @click="$emit('edit')">
            <SlidersHorizontal :size="13" />编辑持仓
          </button>
        </div>
        <div v-if="row.holding.shares > 0" class="holding-grid">
          <div>
            <span>当前现值</span>
            <b>{{ money(row.holding.amount) }}</b>
          </div>
          <div>
            <span>估算成本</span>
            <b>{{ money(row.holding.cost) }}</b>
          </div>
          <div>
            <span>持仓盈亏</span>
            <b :class="row.holding.profit > 0 ? 'up' : row.holding.profit < 0 ? 'down' : ''">
              {{ signedMoney(row.holding.profit) }}
              <small v-if="row.holding.returnPct !== null">{{ pct(row.holding.returnPct, 2) }}</small>
            </b>
          </div>
          <div>
            <span>{{ row.isLossMode ? '距回本还需涨' : row.state === 'ARMED' ? '峰值利润保护' : `距收益 +${rules.armReturnPct}%` }}</span>
            <b v-if="row.isLossMode" class="be-num">+{{ row.holding.breakevenPct.toFixed(1) }}%</b>
            <b v-else-if="row.state === 'ARMED'" :class="row.holding.peakProfit > 0 ? 'up' : ''">{{ money(row.holding.peakProfit) }}</b>
            <b v-else class="be-num">待达 +{{ rules.armReturnPct }}%</b>
          </div>
        </div>
        <p v-else class="empty-note">当前为空仓。</p>
      </section>

      <!-- DCA Cost-Down Simulator: ONLY displayed when there is an active BUY verdict -->
      <section v-if="row.verdict === 'buy' && row.isLossMode" class="sim-box">
        <div class="sim-head">
          <span><Calculator :size="15" />补仓降本测算</span>
          <div class="sim-presets">
            <button v-for="amt in ['500', '1000', '2000', '5000']" :key="amt" type="button" :class="{ active: simAddAmount === amt }" @click="simAddAmount = amt">
              ¥{{ amt }}
            </button>
            <input v-model="simAddAmount" type="number" step="100" min="0" inputmode="decimal" aria-label="计划补仓金额" />
          </div>
        </div>
        <p v-if="simAddResult" class="sim-result">
          补仓 <b>{{ money(simAddResult.add) }}</b> 后：收益率从 <b>{{ pct(row.holding.returnPct!, 1) }}</b> 摊薄至
          <b>{{ pct(simAddResult.newRet, 1) }}</b>，回本所需涨幅从
          <b>+{{ row.holding.breakevenPct.toFixed(1) }}%</b> 降至
          <b class="brand-accent">+{{ simAddResult.newBreakeven.toFixed(1) }}%</b>（少涨 <b>{{ simAddResult.savedGain.toFixed(1) }}</b> 个百分点）。
        </p>
      </section>

      <RiskPanel
        v-if="snapshot?.risk && snapshot.risk.day === fund.latest"
        :key="fund.code"
        :risk="snapshot.risk"
        :live="snapshot.live"
      />

      <div class="answers" aria-label="持仓常见问题">
        <details>
          <summary>
            <span>{{ trend.loss ? '离企稳补仓还差什么？' : '最近走势怎么样？' }}</span>
            <b>{{ trend.loss ? trend.status : trend.direction }}</b><ChevronDown :size="16" />
          </summary>
          <div class="answer">
            <p class="lead">{{ fund.latest }} 确认净值 <strong>{{ price(row.nav) }}</strong>，{{ row.nav > row.fast ? '高于' : row.nav < row.fast ? '低于' : '等于' }}最近 20 个交易日的平均值 <strong>{{ price(row.fast) }}</strong>。</p>
            <p>{{ trend.next }}<template v-if="trend.loss && !row.ma20Streak">首次高于均线，只算达标第 1 天。</template></p>
            <template v-if="trend.loss">
              <dl>
                <div>
                  <dt>连续 {{ rules.stableDays }} 天高于 {{ rules.maFast }} 日均线</dt>
                  <dd>{{ row.ma20Streak >= rules.stableDays ? `已满 ${rules.stableDays} 天` : '已达标 ' + row.ma20Streak + ' 天' }}</dd>
                </div>
                <div>
                  <dt>{{ rules.maFast }} 日线不低于 5 个交易日前</dt>
                  <dd>{{ trend.rising === null ? '数据不足' : trend.rising ? '持平或上升' : '仍在下降' }}</dd>
                </div>
                <div>
                  <dt>最多高出 {{ rules.maFast }} 日线 {{ trend.limit.toFixed(1) }}%</dt>
                  <dd>{{ trend.premium === 0 ? '与均线持平' : (trend.premium > 0 ? '高出 ' : '低于均线 ') + Math.abs(trend.premium).toFixed(1) + '%' }}</dd>
                </div>
              </dl>
              <p>满足这三项后，还要核对补仓记录、预算和仓位。</p>
            </template>
            <p><strong>{{ trend.direction }}。</strong>{{ rules.maFast }} 日均线 {{ price(row.fast) }}，{{ rules.maSlow }} 日均线 {{ price(row.slow) }}。近 20 个交易日涨跌幅为 {{ pct(fund.mom20Pct, 1) }}。</p>
            <details class="more">
              <summary>和过去的平均净值相比 <ChevronDown :size="14" /></summary>
              <p v-for="a in averages" :key="a.days">
                近 {{ a.days }} 个交易日<template v-if="a.value !== null && a.gap !== null">的平均净值为 {{ price(a.value) }}，当前净值{{ a.gap === 0 ? '与其持平' : (a.gap > 0 ? '高出 ' : '低了 ') + Math.abs(a.gap).toFixed(1) + '%' }}。</template><template v-else>的数据不足。</template>
              </p>
              <p>低于过去的平均值，不能单独作为补仓依据。</p>
            </details>
          </div>
        </details>

        <details v-if="row.holding.shares > 0">
          <summary>
            <span>全部卖出要扣多少钱？</span>
            <b>{{ row.holding.uncertainShares ? '最多 ' : '约 ' }}{{ money(row.holding.estimatedFee) }}</b><ChevronDown :size="16" />
          </summary>
          <div class="answer">
            <p v-if="row.holding.uncertainShares" class="lead">原有份额在登记时已满 7 天，是否满 30 天待核实。按 {{ fund.latest }} 净值和项目费率估算，费用在 <strong>{{ money(row.holding.minimumFee) }} 至 {{ money(row.holding.estimatedFee) }}</strong> 之间。模型暂按较高费用计算。</p>
            <p v-else class="lead">按已记录的份额和 {{ fund.latest }} 的净值估算，全部赎回扣费后约为 <strong>{{ money(row.holding.netValue) }}</strong>。</p>
            <dl>
              <div v-for="group in feeGroups" :key="group.rate">
                <dt>{{ group.rate }}</dt><dd>{{ group.shares.toFixed(2) }} 份</dd>
              </div>
            </dl>
            <p v-if="row.holding.fee15Shares > 0">其中 {{ row.holding.fee15Shares.toFixed(2) }} 份尚未满 7 天<template v-if="row.holding.fee15UnlockDate">，最早一批在 {{ row.holding.fee15UnlockDate }} 满 7 天</template>。</p>
            <p>这里只估算费用。是否卖出请看页面上方的模型信号，实际费用和到账金额以支付宝为准。</p>
          </div>
        </details>

        <details v-if="snapshot">
          <summary>
            <span>尾盘估算有多准？</span>
            <b>{{ snapshot.tailMAE == null ? '暂无实测' : '已记录 ' + snapshot.history.length + ' 次' }}</b>
            <ChevronDown :size="16" />
          </summary>
          <div class="answer">
            <p v-if="snapshot.tailMAE == null" class="lead">买卖模型还没有可核对的尾盘记录。</p>
            <p v-else class="lead">最近 {{ snapshot.history.length }} 次尾盘估算与最终公布的涨跌幅，平均相差 <strong>{{ snapshot.tailMAE.toFixed(3) }} 个百分点</strong>。</p>
            <p v-if="snapshot.closeMAE != null">用过去 {{ snapshot.valDays ?? 40 }} 个交易日的<strong>收盘行情</strong>回算，涨跌幅平均相差 {{ snapshot.closeMAE.toFixed(3) }} 个百分点。这项结果只反映收盘时的表现。</p>
            <p v-if="snapshot.band != null">模型把估算涨跌幅分别调高、调低 <strong>{{ snapshot.band.toFixed(2) }} 个百分点</strong>。如果操作建议随之改变，页面就会提示「临界核对」。实际误差可能更大。</p>
            <details class="more">
              <summary>估算方法与历史记录 <ChevronDown :size="14" /></summary>
              <p>当前正式策略版本 <code>trade-v1.0</code> · 交易估值模型 <code>{{ snapshot.quoteModel?.version ?? 'quote-ridge-v1.0' }}</code><template v-if="snapshot.valuationModel"> · 页面展示估值 <code>{{ snapshot.valuationModel.version ?? 'val-adaptive-v1.1' }}</code>（不替代买卖信号）</template></p>
              <p>历史拟合质量{{ snapshot.quality }}<template v-if="snapshot.method"> · {{ snapshot.method }}</template></p>
              <p v-if="snapshot.recentMAE != null">近 20 个交易日收盘平均误差 {{ snapshot.recentMAE.toFixed(3) }} 个百分点。</p>
              <p v-if="snapshot.holdoutEtfMAE != null && snapshot.weighted">前 20 日比较模型，后 {{ snapshot.holdoutDays }} 日单独核对。同期只用 ETF 的平均误差为 {{ snapshot.holdoutEtfMAE.toFixed(3) }} 个百分点。季报可用时点按披露期限估计。</p>
              <p v-if="snapshot.bandMultiplier != null">误差检查范围按基础值的 {{ snapshot.bandMultiplier }} 倍计算（含港股休市错位、季报超期或风格漂移保护）。缺少港股或停牌个股报价时仅按有效覆盖核验，不插值补价。</p>
              <template v-if="snapshot.impliedExposure">
                <p><strong>模型推测暴露（未解释残差 {{ snapshot.impliedExposure.unexplainedSharePct.toFixed(1) }}%）：</strong>{{ snapshot.impliedExposure.disclaimer }}</p>
              </template>
              <dl v-if="snapshot.history.length">
                <div v-for="point in snapshot.history.slice().reverse()" :key="point.day">
                  <dt>{{ point.day }}</dt><dd>相差 {{ point.error.toFixed(3) }} 个百分点</dd>
                </div>
              </dl>
            </details>
          </div>
        </details>
      </div>
    </section>

    <!-- Clean NAV & Moving Averages Chart -->
    <section ref="chartBox" class="panel detail chart">
      <div class="toolbar">
        <h3>净值与均线走势</h3>
        <div class="ranges">
          <button type="button" class="toggle-long" :class="{ active: showLongMA }" @click="showLongMA = !showLongMA">
            MA100/250
          </button>
          <button v-for="n in [30, 60, 120, 0]" :key="n" type="button" :class="{ active: period === n }" @click="period = n">
            {{ n ? n + '日' : '全部' }}
          </button>
        </div>
      </div>
      <div class="keys">
        <span v-for="item in chartKeys" :key="item.label">
          <i :style="{ background: item.color }" />{{ item.label }}
        </span>
      </div>
      <div style="min-height:286px">
        <FundChart v-if="loadChart" :fund="fund" :period="period" :show-long-m-a="showLongMA" />
      </div>

      <section class="chart-guide" aria-label="核心指标解读与今日用法">
        <div class="metric-cards">
          <div v-for="m in chartMetrics.items" :key="m.label" class="metric-card" :class="'mt-' + m.tone">
            <span class="mc-label">{{ m.label }}</span>
            <strong class="mc-val">{{ m.value }}</strong>
            <small class="mc-note">{{ m.note }}</small>
          </div>
        </div>
        <p class="today-use" :class="'use-' + row.verdict">{{ chartMetrics.todayUse }}</p>
      </section>
    </section>
  </article>
</template>

<style scoped>
.detail-stack {
  display: grid;
  gap: 12px;
}

.chart {
  margin-top: 0;
}

.streak-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0 10px;
  padding: 8px 11px;
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.72);
  border: 1px solid rgba(15, 31, 28, 0.07);
  font-size: 12px;
}

.sb-label {
  color: var(--soft);
  font-weight: 560;
}

.sb-dots {
  display: inline-flex;
  gap: 4px;
}

.sb-dots i {
  width: 18px;
  height: 6px;
  border-radius: 999px;
  background: #dce5e9;
}

.sb-dots i.filled {
  background: var(--brand);
}

.sb-text {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--ink-secondary);
}

.proof {
  font-size: 12px;
  margin-top: 10px;
  line-height: 1.6;
  border-top-color: rgba(14, 30, 27, 0.08);
}
.proof-sum {
  font-size: 12.5px;
  min-height: 36px;
  padding: 8px 0 4px;
}
.proof p {
  margin-top: 5px;
  color: var(--soft);
}

.answers {
  margin-top: 14px;
  font-size: 13px;
  line-height: 1.65;
}
.answers > details {
  border-top: 1px solid var(--line);
}
.answers summary {
  min-height: 50px;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  font-weight: 640;
  color: var(--ink);
  list-style: none;
}
.answers summary::-webkit-details-marker {
  display: none;
}
.answers summary b {
  margin-left: auto;
  color: var(--brand);
  text-align: right;
  font-size: 12px;
  font-weight: 600;
}
.answers svg {
  flex: none;
  color: var(--soft);
  transition: transform 0.18s ease;
}
.answers details[open] > summary svg {
  transform: rotate(180deg);
}
.answer {
  padding: 0 0 14px;
  color: var(--ink-secondary);
}
.answer p + p, .more {
  margin-top: 8px;
}
.answer strong {
  color: var(--ink);
}
.lead {
  padding: 10px 12px;
  border-radius: 11px;
  background: var(--surface-tinted);
}
.answer dl {
  margin: 10px 0;
}
.answer dl div {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  padding: 7px 0;
  border-bottom: 1px dashed var(--line);
}
.answer dd {
  margin: 0;
  color: var(--ink);
  text-align: right;
  font-weight: 640;
}
.answer dt, .answer dd {
  min-width: 0;
  overflow-wrap: anywhere;
}
.answer .more summary {
  min-height: 40px;
  color: var(--brand);
  font-size: 13px;
  font-weight: 600;
}

@media (max-width: 360px) {
  .answers summary {
    font-size: 12.5px;
    gap: 4px;
  }
  .answer dl {
    font-size: 12px;
  }
}
</style>
