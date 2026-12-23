<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import {
  ArrowUpRight,
  ArrowUp,
  SlidersHorizontal,
  ShieldAlert,
  TrendingUp,
  PauseCircle,
  HelpCircle,
  Calculator,
  AlertTriangle,
} from '@lucide/vue'
import { colors, price, pct, money, signedMoney } from './report'
import type { DecisionRow, Market } from './conditions'
import FundChart from './FundChart.vue'

const props = defineProps<{
  row: DecisionRow
  market: Market
  cashPool: number
  expired: boolean
}>()

defineEmits<{ edit: [] }>()

const fund = computed(() => props.row.fund)
const snapshot = computed(() => props.row.snapshot)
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
  if (props.row.isLiveDecision && snapshot.value?.asOf) {
    return `行情 ${snapshot.value.asOf.slice(11, 19)} · 有效至 ${snapshot.value.expires?.slice(11, 19)}`
  }
  if (props.market.status === '已收盘') return '已过 15:00 · 明天 14:45 看尾盘估算'
  if (props.market.status === '休市') return '今日休市 · 下个交易日 14:45 看尾盘'
  return props.expired ? '已过 15:00 仅复盘' : '今日 14:45 尾盘确认后 15:00 前下单'
})

const chartGuide = computed(() => {
  const r = props.row
  const navStr = price(r.nav)
  const ma20Str = price(r.fast)
  const ma60Str = price(r.slow)
  const step1 = r.nav <= r.fast
    ? `当前绿线（${navStr}）在橙线（${ma20Str}）下方，短期还没企稳（还差 ${pct(Math.max(0.1, fund.value.triggers.standMa20Pct), 1)}），所以不动；须绿线连站橙线上方 ≥3 日且橙线走平上翘，避开假反弹才给加仓。`
    : `当前绿线（${navStr}）已在橙线（${ma20Str}）上方（连站 ${r.ma20Streak}/3 日），需同时满足连站 ≥3 日、橙线 5 日斜率向上且不脉冲追高（≤2σ20）才触发加仓。`
  const step2 = r.fast <= r.slow
    ? `当前橙线（${ma20Str}）低于蓝灰虚线（${ma60Str}），中期仍偏弱；未来橙线上穿蓝灰（金叉）且连站 5 日才算趋势彻底转强。等你回本且净利 ≥+10% 后，若再出现橙线连跌 2 日破蓝灰虚线，系统会提示减仓落袋。`
    : `当前橙线（${ma20Str}）已高于蓝灰虚线（${ma60Str}），中期趋势偏多；将来回本且净利 ≥+10% 后，若橙线连续 2 日跌破蓝灰虚线，系统会提示落袋保护利润。`
  const dev250 = fund.value.longMA.dev250
  const dev100 = fund.value.longMA.dev100
  const step3 = dev250 !== null
    ? `当前绿线相对年线（MA250）偏离 ${pct(dev250, 1)}：${dev250 <= -15 ? '处于深跌低位区，更印证绝不在地板割肉，耐心等右侧企稳' : dev250 >= 15 ? '处于相对高位区，盈利后更要严格执行止盈保护' : '处于历史中位区，按 20/60 趋势节奏执行即可'}。`
    : dev100 !== null
      ? `当前绿线相对半年线（MA100）偏离 ${pct(dev100, 1)}，仅作高低位参考，不直接触发买卖。`
      : '成立时间较短，暂以绿/橙/蓝灰三条线为主。'
  return { step1, step2, step3 }
})

const chartKeys = computed(() => {
  const base = [
    { label: '单位净值 ' + price(props.row.nav), color: colors[0] },
    { label: 'MA20 ' + price(props.row.fast), color: colors[1] },
    { label: 'MA60 ' + price(props.row.slow), color: colors[2] },
  ]
  if (showLongMA.value) {
    if (fund.value.longMA.ma100 !== null) base.push({ label: 'MA100 ' + price(fund.value.longMA.ma100), color: '#8a5a9e' })
    if (fund.value.longMA.ma250 !== null) base.push({ label: 'MA250 ' + price(fund.value.longMA.ma250), color: '#c45b4d' })
  }
  return base
})
</script>

<template>
  <article>
    <section class="panel detail">
      <div class="heading">
        <small>{{ fund.code }} · {{ fund.latest }} 确认净值</small>
        <a class="return" href="#home"><ArrowUp :size="14" />返回列表</a>
      </div>
      <div class="title-bar">
        <h2>
          <a :href="'https://fund.eastmoney.com/' + fund.code + '.html'" target="_blank" rel="noopener">
            {{ fund.name }} <ArrowUpRight :size="17" />
          </a>
        </h2>
        <span v-if="fund.volatility?.annVol60" class="vol-pill" :class="{ high: fund.volatility.regime === '高波动' }">
          {{ fund.volatility.regime }} · {{ fund.volatility.annVol60 }}%
        </span>
      </div>

      <!-- Direct Action Card: 1-second answer -->
      <section class="decision-card" :class="'vcard-' + row.verdict">
        <div class="decision-top">
          <span class="decision-kicker">
            <TrendingUp v-if="row.verdict === 'buy'" :size="16" />
            <ShieldAlert v-else-if="row.verdict === 'sell'" :size="16" />
            <HelpCircle v-else-if="row.verdict === 'pending'" :size="16" />
            <PauseCircle v-else :size="16" />
            今天怎么干 · {{ row.sourceTag }}
          </span>
          <span class="decision-time">{{ timingLabel }}</span>
        </div>

        <div class="decision-main">
          <strong class="decision-title">{{ row.verdictLabel }}</strong>
          <span class="sub-state">{{ row.action }}</span>
          <span class="live-move" :class="row.changePct > 0 ? 'up' : row.changePct < 0 ? 'down' : ''">
            {{ row.changeLabel }} {{ pct(row.changePct) }}
            <small v-if="row.estMove !== null && snapshot?.band">（±{{ snapshot.band.toFixed(2) }}%）</small>
          </span>
        </div>

        <p class="decision-reason">{{ row.plainHint }}</p>
        <p class="decision-detail">{{ row.reason }}</p>

        <!-- Action-specific execution strip -->
        <div v-if="row.verdict === 'buy'" class="exec-strip">
          <template v-if="row.allocation.suggestedAmount > 0">
            建议金额 <b>{{ money(row.allocation.suggestedAmount) }}</b>（现金池 {{ row.allocation.suggestedPct }}%，优先级 #{{ row.allocation.priority }}）· 请在 15:00 前下单
          </template>
          <template v-else>
            建议比例 <b>现金池 {{ row.allocation.suggestedPct }}%</b>（当前现金池为 ¥0，<button class="inline-link" @click="$emit('edit')">去填入余额</button> 即可算出具体金额）
          </template>
        </div>

        <div v-else-if="row.verdict === 'sell'" class="exec-strip sell">
          今日可卖 <b>{{ row.sellSharesNow.toFixed(2) }} 份</b>（免赎回费 {{ row.holding.freeShares.toFixed(2) }} 份，0.5%档 {{ row.holding.fee05Shares.toFixed(2) }} 份）
          <template v-if="row.holding.fee15Shares > 0">
            · 另有 <b>{{ row.holding.fee15Shares.toFixed(2) }} 份</b> 不满 7 天（{{ row.holding.fee15UnlockDate }} 到期后再卖）
          </template>
        </div>

        <p v-if="snapshot?.styleDrift && snapshot.driftNote" class="drift-warn">
          <AlertTriangle :size="14" />{{ snapshot.driftNote }}
        </p>
      </section>

      <!-- Real Holding Strip -->
      <section class="holding-box">
        <div class="holding-head">
          <span>{{ row.holdingLabel }}</span>
          <button class="inline-edit" @click="$emit('edit')">
            <SlidersHorizontal :size="13" />记定投 / 改持仓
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
            <span>累计盈亏</span>
            <b :class="row.holding.profit >= 0 ? 'up' : 'down'">
              {{ signedMoney(row.holding.profit) }}
              <small v-if="row.holding.returnPct !== null">{{ pct(row.holding.returnPct, 2) }}</small>
            </b>
          </div>
          <div>
            <span>{{ row.isLossMode ? '距回本还需涨' : row.state === 'ARMED' ? '峰值利润保护' : '距 +10% 武装线' }}</span>
            <b v-if="row.isLossMode" class="be-num">+{{ row.holding.breakevenPct.toFixed(1) }}%</b>
            <b v-else-if="row.state === 'ARMED'" class="up">{{ money(row.holding.peakProfit) }}</b>
            <b v-else class="be-num">待达 +10%</b>
          </div>
        </div>
        <p v-else class="empty-note">当前为空仓，等待多头企稳后提示建仓。</p>
      </section>

      <!-- DCA Cost-Down Simulator: ONLY displayed when there is an active BUY verdict -->
      <section v-if="row.verdict === 'buy' && row.isLossMode" class="sim-box">
        <div class="sim-head">
          <span><Calculator :size="15" />补仓降本测算</span>
          <div class="sim-presets">
            <button v-for="amt in ['500', '1000', '2000', '5000']" :key="amt" :class="{ active: simAddAmount === amt }" @click="simAddAmount = amt">
              ¥{{ amt }}
            </button>
            <input v-model="simAddAmount" type="number" step="100" min="0" inputmode="decimal" aria-label="计划补仓金额" />
          </div>
        </div>
        <p v-if="simAddResult" class="sim-result">
          补仓 <b>{{ money(simAddResult.add) }}</b> 后：收益率从 <b>{{ pct(row.holding.returnPct!, 1) }}</b> 摊薄至
          <b>{{ pct(simAddResult.newRet, 1) }}</b>，回本所需涨幅从
          <b>+{{ row.holding.breakevenPct.toFixed(1) }}%</b> 降至
          <b class="down">+{{ simAddResult.newBreakeven.toFixed(1) }}%</b>（少涨 <b>{{ simAddResult.savedGain.toFixed(1) }}</b> 个百分点）。
        </p>
      </section>

      <!-- Collapsible Technical Details (keep first screen clean!) -->
      <details class="metrics">
        <summary>
          展开均线临界线与长期位置 · 20 日线 {{ price(row.fast) }} / 60 日线 {{ price(row.slow) }} · {{ row.longMaLabel }}
        </summary>
        <ul class="tech-list">
          <li><b>企稳门槛（20 日线）：</b>{{ row.ma20Hint }}，需连站 ≥3 日（当前 {{ row.ma20Streak }}/3）+ MA20 五日斜率向上 + 偏离 ≤ 2σ20（{{ fund.volatility?.sigma20 ? (2 * fund.volatility.sigma20).toFixed(1) + '%' : '—' }}）</li>
          <li><b>中线趋势（20/60 线）：</b>{{ row.crossHint }} · 近 20 日涨跌 {{ pct(fund.mom20Pct ?? 0, 1) }}</li>
          <li>
            <b>MA100（约半年）：</b>
            <template v-if="fund.longMA.ma100 !== null">{{ price(fund.longMA.ma100) }}（偏离 {{ pct(fund.longMA.dev100!, 1) }}）</template>
            <template v-else>数据不足 100 天</template>
          </li>
          <li>
            <b>MA250（年线）：</b>
            <template v-if="fund.longMA.ma250 !== null">{{ price(fund.longMA.ma250) }}（偏离 {{ pct(fund.longMA.dev250!, 1) }}）</template>
            <template v-else>数据不足 250 天</template>
          </li>
        </ul>
      </details>

      <details v-if="snapshot" class="metrics">
        <summary>
          展开分批份额与盘中估算精度 · 质量「{{ snapshot.quality }}」· 40 日 MAE {{ snapshot.closeMAE?.toFixed(3) ?? '—' }}% · 误差带 ±{{ snapshot.band?.toFixed(2) ?? '—' }}%
        </summary>
        <p>
          分批份额：免赎回费 <b>{{ row.holding.freeShares.toFixed(2) }}</b> 份 · 0.5%档 <b>{{ row.holding.fee05Shares.toFixed(2) }}</b> 份 · 1.5%档 <b>{{ row.holding.fee15Shares.toFixed(2) }}</b> 份{{ row.holding.fee15UnlockDate ? `（${row.holding.fee15UnlockDate} 满7天）` : '' }}；扣费净值 {{ money(row.holding.netValue) }}。
        </p>
        <p>估算模型：<b>{{ snapshot.method ?? 'ETF 岭回归' }}</b>（安全系数 k={{ snapshot.bandMultiplier ?? 1 }}）。</p>
        <p>
          近 {{ snapshot.valDays ?? 40 }} 日收盘 MAE {{ snapshot.closeMAE?.toFixed(3) ?? '—' }}%，近 20 日 MAE {{ snapshot.recentMAE?.toFixed(3) ?? '—' }}%，保守扰动带 ±{{ snapshot.band?.toFixed(3) ?? '—' }}%。
        </p>
        <p v-if="snapshot.tailMAE !== null">
          实测尾盘平均误差 {{ snapshot.tailMAE.toFixed(3) }}%（共 {{ snapshot.history.length }} 次）。
        </p>
        <p v-else>真实尾盘复盘样本尚未积累（交易日 14:45 首次有效快照后开始记录）。</p>
        <p v-for="point in snapshot.history.slice().reverse()" :key="point.day">
          {{ point.day }}　实测尾盘误差 {{ point.error.toFixed(3) }}%
        </p>
      </details>
    </section>

    <!-- Clean NAV & Moving Averages Chart (no legacy cut-loss backtest) -->
    <section class="panel detail chart">
      <div class="toolbar">
        <h3>净值与均线走势</h3>
        <div class="ranges">
          <button class="toggle-long" :class="{ active: showLongMA }" @click="showLongMA = !showLongMA">
            MA100/250
          </button>
          <button v-for="n in [30, 60, 120, 0]" :key="n" :class="{ active: period === n }" @click="period = n">
            {{ n ? n + '日' : '全部' }}
          </button>
        </div>
      </div>
      <div class="keys">
        <span v-for="item in chartKeys" :key="item.label">
          <i :style="{ background: item.color }" />{{ item.label }}
        </span>
      </div>
      <FundChart :fund="fund" :period="period" :show-long-m-a="showLongMA" />
      <div class="caption">小技巧：日常看短期企稳可点右上角「60日」并关掉「MA100/250」，只看绿、橙、蓝灰三条线最直观。</div>

      <section class="chart-guide" aria-label="走势图怎么看与操作建议">
        <div class="guide-lines">
          <span><i :style="{ background: colors[0] }" /><b>绿粗线</b> 每天净值</span>
          <span><i :style="{ background: colors[1] }" /><b>橙实线(MA20)</b> 1个月均价·补仓企稳线</span>
          <span><i :style="{ background: colors[2] }" /><b>蓝灰虚线(MA60)</b> 1季度均价·多空分界线</span>
          <span><i style="background:#8a5a9e" /><i style="background:#c45b4d;margin-left:-3px" /><b>紫/红点线(MA100/250)</b> 半年/年线·只看高低位</span>
        </div>
        <ol class="guide-steps">
          <li><strong>看绿线 vs 橙线（能不能补仓）：</strong>{{ chartGuide.step1 }}</li>
          <li><strong>看橙线 vs 蓝灰虚线（大趋势与止盈）：</strong>{{ chartGuide.step2 }}</li>
          <li><strong>看绿线 vs 紫/红点线（历史高低位）：</strong>{{ chartGuide.step3 }}</li>
        </ol>
      </section>
    </section>
  </article>
</template>
