<script setup lang="ts">
import { computed } from 'vue'
import { Clock3 } from '@lucide/vue'
import type { Holding, Market } from './conditions'

const props = defineProps<{rows:Holding[]; market:Market}>()
const summary = computed(() => {
  const rows = props.rows
  const dates = new Set(rows.map(r => r.fund.latest))
  const date = dates.size === 1 ? rows[0].fund.latest.slice(5).replace('-', '/') : '分日'
  const add = rows.filter(r => r.streak === 5).length
  const sell = rows.filter(r => r.risk === 'new').length
  const weak = rows.filter(r => r.risk === 'ongoing').length
  const title = sell ? sell + ' 只新触发卖出条件' : add ? add + ' 只加仓条件达标' : '暂无加仓或新卖出信号'
  return {date, add, sell, weak, title}
})
const timing = computed(() => {
  const {live,status,current} = props.market
  if (live.length) {
    const end = live.map(r => r.expires!).sort()[0]
    return live.length + ' 只有效 · 最早 ' + end.slice(11,19) + ' 到期'
  }
  if (current) return '点击基金查看暂停原因'
  if (status === '尾盘') return '更新前仅看净值复盘'
  if (status === '读取失败') return '请重试'
  return '交易日 14:45 尾盘更新'
})
</script>

<template>
  <section class="summary" aria-label="持仓条件概览">
    <svg viewBox="0 0 360 180" preserveAspectRatio="none" aria-hidden="true">
      <path v-for="n in 24" :key="n" :d="'M90 210 C235 '+(195-n*5)+' 265 '+(260-n*9)+' 385 '+(12-n*3)"/>
    </svg>
    <div class="meta"><span>{{market.hasActive ? market.status+'模型 · ETF 估算' : summary.date+' 正式净值 · 持仓条件'}}</span><span class="status">{{market.status}}</span></div>
    <h1>{{market.hasActive ? market.message : summary.title}}</h1>
    <p v-if="market.hasActive" class="source">{{summary.date}} 正式净值 · 已持有时的条件</p>
    <div class="totals">
      <div><b class="mint">{{summary.add}}</b> 只<span>加仓达标</span></div>
      <div><b :class="{peach:summary.sell}">{{summary.sell}}</b> 只<span>新触发卖出</span></div>
      <div><b :class="{peach:summary.weak}">{{summary.weak}}</b> 只<span>持续偏弱</span></div>
    </div>
  </section>
  <div class="timing" :class="{live:market.live.length}">
    <Clock3 :size="15"/>
    <b>{{market.hasActive ? '行情有效期' : market.message}}</b>
    <span>{{timing}}</span>
  </div>
</template>

<style scoped>
.summary{position:relative;isolation:isolate;overflow:hidden;padding:18px 21px 20px;color:#f8fffd;background:linear-gradient(110deg,#103d36 10%,#10574a 85%,#18725a)}
.summary svg{position:absolute;inset:0;width:100%;height:100%;z-index:-1;fill:none;stroke:#a0eac6;stroke-width:.7;opacity:.21}
.meta,.totals,.timing{display:flex;align-items:center}
.meta,.totals{font-size:12px;color:#cee6dd}
.meta{justify-content:space-between;letter-spacing:.3px}
.status{display:flex;align-items:center;gap:6px;color:#e8fff2}
.status::before{content:"";width:6px;height:6px;border-radius:50%;background:#b8ef99}
h1{margin:9px 0 15px;font-weight:630;line-height:1.3;font-size:clamp(21px,5.7vw,26px);letter-spacing:-.4px}
.source{font-size:12px;color:#cee6dd;margin-bottom:6px}
.totals div{flex:1}
.totals div+div{border-left:1px solid #ffffff35;padding-left:6%}
.totals b{font:600 31px/1.08 'Avenir Next',sans-serif;color:white}
.totals .mint{color:#b9f49f}
.totals .peach{color:#ffd393}
.totals span{display:block;margin-top:4px}
.timing{flex-wrap:wrap;gap:5px;padding:12px 18px;color:#48665d;font-size:12px;background:#edf5f0;border-bottom:1px solid #e0eae4}
.timing b{font-weight:550}
.timing span{margin-left:auto}
.live{color:#075548;background:#dbf6e3}
.live b{font-size:14px;font-weight:650}
@media(max-width:480px){.summary{padding:15px 17px 16px}.timing{padding:10px 13px}.totals b{font-size:28px}h1{margin:6px 0 12px}}
</style>
