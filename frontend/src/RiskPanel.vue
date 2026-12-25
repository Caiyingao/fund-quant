<script setup lang="ts">
import { computed } from 'vue'
import { shortNames } from './conditions'
import { pct, type RiskLayers } from './report'

const props = defineProps<{ risk: RiskLayers; live: boolean }>()
const names: Record<string, string> = {
  sh515880: '通信',
  sh588200: '科创芯片',
  sz159995: '芯片',
  sh515260: '电子',
  sh510300: '沪深 300',
  sh512100: '中证 1000',
}
const closest = computed(() => props.risk.overlap[0])
const indicators = computed(() => {
  const { broad, sector, breadth, flags } = props.risk
  const below = broad.filter(b => b?.below).length
  return [
    ['大盘', flags[0] === null ? '缺行情' : ['两只均守住', '一只跌破', '两只均跌破'][below]],
    ['板块', sector ? names[sector.symbol] + (sector.below ? '偏弱' : '守住') : '待核对'],
    ['重仓股', breadth === null ? '覆盖不足' : flags[2] ? '过半偏弱' : '过半守住'],
  ]
})
const liveQuotes = computed(() => props.live && props.risk.stocks.some(s => s.live))
</script>

<template>
  <section class="risk-card" aria-label="三层风险观察">
    <div class="r-head">
      <div>
        <span class="r-kicker">大盘 · 板块 · 前十大重仓（{{ risk.day }} 收盘）</span>
        <b class="risk-lead" :class="{ 'warn-text': risk.block }">
          {{ risk.block === null ? '部分数据不足，暂不综合判断' :
            risk.weak ? risk.weak + ' 项偏弱，' + (risk.block ? '留意加仓风险' : '留意走势变化') : '三项均未触发风险提示' }}
        </b>
      </div>
      <span class="r-badge" :class="risk.block ? 'warn' : risk.weak ? 'neutral' : ''">
        {{ risk.block ? '风险偏高' : risk.weak ? '观察' : '正常' }}
      </span>
    </div>

    <div class="r-metric-strip risk-strip">
      <div v-for="([title, label], i) in indicators" :key="title" class="r-metric-tile center">
        <span>{{ title }}</span>
        <b :class="{ 'warn-text': risk.flags[i] }">{{ label }}</b>
      </div>
    </div>

    <p class="r-note flush">以 20 日均线为准。仅供观察，不改变买卖建议。</p>

    <details class="r-fold risk-fold">
      <summary class="r-fold-sum">看板块、重仓股和持仓重叠</summary>
      <div class="r-fold-body">
        <p v-for="b in risk.broad" :key="b?.symbol" class="r-note">
          <template v-if="b">{{ names[b.symbol] }} ETF {{ b.below ? '低于' : '守住' }} 20 日线，近 20 日 {{ pct(b.move20) }}。</template>
        </p>
        <p v-if="risk.sector" class="r-note">
          参考{{ names[risk.sector.symbol] }} ETF（{{ risk.sector.symbol.slice(2) }}），近 20 日 {{ pct(risk.sector.move20) }}。<template v-if="risk.correlation !== null">与基金的日涨跌相关系数为 {{ risk.correlation }}，仅代表近期走势相似。</template>
        </p>
        <p v-else class="r-note">缺少可靠的板块参考。</p>
        <template v-if="risk.quarter">
          <p class="r-note source">{{ risk.quarter }} 季报 · {{ risk.proxy ? '采用 ETF ' + risk.proxy + ' 的持仓作近似参考' : '基金前十大重仓股' }}</p>
          <p class="r-note">披露合计 {{ risk.total }}%，有完整行情的占 {{ risk.coverage }}%。<template v-if="risk.breadth !== null">其中 {{ risk.breadth }}% 的权重守住了 20 日线。</template></p>
          <p v-if="closest?.weight" class="r-note">与{{ shortNames[closest.code] }}重叠最多，约 {{ closest.weight }}%。按同名股票较小权重相加，含 ETF 代理数据。</p>
          <div v-for="s in risk.stocks" :key="s.symbol" class="stock">
            <div>
              <b>{{ s.name }} · {{ s.weight }}%</b>
              <span class="num" :class="s.change > 0 ? 'up' : s.change < 0 ? 'down' : ''">{{ pct(s.change) }}</span>
            </div>
            <div class="stock-sub">
              <span>{{ s.below ? '低于' : '守住' }} 20 日线 · 量{{ s.volumeRatio === null ? '未知' : s.volumeRatio + ' 倍' }}</span>
              <span class="num">贡献 {{ s.contribution > 0 ? '+' : '' }}{{ s.contribution }} 点</span>
            </div>
            <div v-if="liveQuotes && s.live" class="stock-sub">
              <span>盘中 {{ s.live.at.slice(11, 19) }}</span>
              <span class="num" :class="s.live.move > 0 ? 'up' : s.live.move < 0 ? 'down' : ''">{{ pct(s.live.move) }}</span>
            </div>
          </div>
          <p class="r-note">涨跌、成交量与贡献均按收盘计算。成交量对比此前 20 日均量，贡献用披露权重乘当日涨跌幅，单位为百分点。港股未折算汇率。</p>
        </template>
        <p v-else class="r-note">未取得可用季报，暂不判断重仓股走势。</p>
      </div>
    </details>
  </section>
</template>

<style scoped>
.risk-card {
  margin-top: 14px;
  padding: 14px 16px 4px;
  border-radius: 16px;
  background: var(--surface-subtle);
  border: 1px solid var(--line);
  font-size: 12.5px;
}

.risk-lead {
  display: block;
  margin-top: 2px;
  font-size: 14px;
  font-weight: 700;
  color: var(--ink);
}

.risk-strip {
  margin: 10px 0 6px;
}

.center {
  text-align: center;
  background: var(--surface);
}

.center b {
  font-family: var(--font-sans);
  font-size: 12.5px;
}

.warn-text {
  color: var(--warn) !important;
}

.flush {
  margin: 4px 0 6px;
}

.risk-fold {
  margin-top: 6px;
}

.stock {
  padding: 8px 0;
  border-top: 1px solid var(--line);
  display: grid;
  gap: 2px;
}

.stock > div {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
}

.stock b {
  color: var(--ink);
  font-weight: 640;
}

.stock-sub {
  font-size: 11.5px;
  color: var(--soft);
}

.source {
  color: var(--ink) !important;
  font-weight: 640;
}
</style>
