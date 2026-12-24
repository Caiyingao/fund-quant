<script setup lang="ts">
import { computed } from 'vue'
import { shortNames } from './conditions'
import { pct, type RiskLayers } from './report'

const props = defineProps<{ risk: RiskLayers; live: boolean }>()
const names: Record<string, string> = {
  sh515880: '通信', sh588200: '科创芯片', sz159995: '芯片', sh515260: '电子',
  sh510300: '沪深 300', sh512100: '中证 1000',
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
  <section class="risk" aria-label="三层风险观察">
    <div class="risk-title">
      <b>风险观察</b>
      <span>{{ risk.day }} 收盘</span>
    </div>
    <p class="lead" :class="{ warn: risk.block }">
      {{ risk.block === null ? '部分数据不足，暂不综合判断' :
        risk.weak ? risk.weak + ' 项偏弱，' + (risk.block ? '留意加仓风险' : '留意走势变化') : '三项均未触发风险提示' }}
    </p>
    <div class="indicators">
      <div v-for="([title, label], i) in indicators" :key="title">
        <span>{{ title }}</span>
        <b :class="{ warn: risk.flags[i] }">{{ label }}</b>
      </div>
    </div>
    <p>以 20 日均线为准。仅供观察，不改变买卖建议。</p>
    <details>
      <summary>看板块、重仓股和持仓重叠</summary>
      <p v-for="b in risk.broad" :key="b?.symbol">
        <template v-if="b">{{ names[b.symbol] }} ETF {{ b.below ? '低于' : '守住' }} 20 日线，近 20 日 {{ pct(b.move20) }}。</template>
      </p>
      <p v-if="risk.sector">参考{{ names[risk.sector.symbol] }} ETF（{{ risk.sector.symbol.slice(2) }}），近 20 日 {{ pct(risk.sector.move20) }}。<template v-if="risk.correlation !== null">与基金的日涨跌相关系数为 {{ risk.correlation }}，仅代表近期走势相似。</template></p>
      <p v-else>缺少可靠的板块参考。</p>
      <template v-if="risk.quarter">
        <p class="source">{{ risk.quarter }} 季报 · {{ risk.proxy ? '采用 ETF ' + risk.proxy + ' 的持仓作近似参考' : '基金前十大重仓股' }}</p>
        <p>披露合计 {{ risk.total }}%，有完整行情的占 {{ risk.coverage }}%。<template v-if="risk.breadth !== null">其中 {{ risk.breadth }}% 的权重守住了 20 日线。</template></p>
        <p v-if="closest?.weight">与{{ shortNames[closest.code] }}重叠最多，约 {{ closest.weight }}%。按同名股票较小权重相加，含 ETF 代理数据。</p>
        <div v-for="s in risk.stocks" :key="s.symbol" class="stock">
          <div><b>{{ s.name }}</b> · {{ s.weight }}%<span>{{ pct(s.change) }}</span></div>
          <div>{{ s.below ? '低于' : '守住' }} 20 日线 · 量{{ s.volumeRatio === null ? '未知' : s.volumeRatio + ' 倍' }}
            <span>贡献 {{ s.contribution > 0 ? '+' : '' }}{{ s.contribution }} 点</span>
          </div>
          <div v-if="liveQuotes && s.live">盘中 {{ s.live.at.slice(11, 19) }}<span>{{ pct(s.live.move) }}</span></div>
        </div>
        <p>涨跌、成交量与贡献均按收盘计算。成交量对比此前 20 日均量，贡献用披露权重乘当日涨跌幅，单位为百分点。港股未折算汇率。</p>
      </template>
      <p v-else>未取得可用季报，暂不判断重仓股走势。</p>
    </details>
  </section>
</template>

<style scoped>
.risk { margin: 14px 0; border: 1px solid var(--line); padding: 13px; border-radius: 14px; font-size: 13px; color: var(--soft); }
.risk-title, .stock > div { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 3px; }
.risk-title b, .stock b { color: var(--ink); }
.risk-title b { font-size: 15px; }
.lead { color: var(--ink); font-weight: 600; font-size: 14px; }
.indicators { margin: 10px 0; background: var(--paper); border-radius: 9px; display: grid; grid-template-columns: repeat(3,1fr); text-align: center; padding: 9px 0; }
.indicators div + div { border-left: 1px solid var(--line); }
.indicators b { display: block; color: var(--ink); }
.risk .warn { color: #995307; }
.risk p { margin-top: 6px; }
.risk summary { padding: 12px 0 2px; font-weight: 600; }
.stock { margin-top: 7px; padding: 6px 0; border-top: 1px solid var(--line); }
.stock span { margin-left: auto; }
.source { color: var(--ink); font-weight: 600; }
@media (max-width: 380px) { .risk { padding: 10px; font-size: 12px; } }
</style>
