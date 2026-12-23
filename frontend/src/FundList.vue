<script setup lang="ts">
import { ChevronRight } from '@lucide/vue'
import { positions, type Holding, type Market } from './conditions'

defineProps<{rows:Holding[];market:Market;code:string}>()
defineEmits<{select:[code:string]}>()
</script>
<template>
  <section class="list" aria-label="五只基金持仓检查">
    <div class="line head">
      <span>基金 / 模拟仓位</span><span>加仓进度</span><span>卖出条件</span>
    </div>
    <button v-for="(row,i) in rows" :key="row.fund.code" class="line fund"
      :aria-pressed="row.fund.code===code" aria-controls="fund-detail" @click="$emit('select',row.fund.code)">
      <span class="identity">
        <strong>{{row.name}}</strong>
        <span class="model">
          <b v-if="market.rows[i]?.live" class="fresh" :class="{warn:market.rows[i].signal==='卖出预警'}">{{market.status}} {{market.rows[i].signal}}</b>
          <template v-else-if="market.current || market.status==='读取失败'">信号暂停</template>
          <template v-else>{{market.day>row.fund.forDay || (market.day===row.fund.forDay && market.status==='已收盘') ? '复盘' : '模型'}} · {{row.fund.signal}}</template>
          · {{positions[row.fund.stage]}}
        </span>
      </span>
      <span class="progress" :class="{ready:row.streak===5}">
        <b>{{row.streak===5?'已达标':row.streak+' / 5 天'}}</b>
        <span class="track" aria-hidden="true"><i v-for="n in 5" :key="n" :class="{passed:n<=row.streak}"/></span>
      </span>
      <span class="risk" :class="row.risk">{{row.sell}}</span>
      <ChevronRight :size="15"/>
    </button>
    <div class="tip">
      <p><strong>加仓</strong>连续 5 个净值日满足「净值 &gt; 20 日线 &gt; 60 日线」。</p>
      <p><strong>卖出</strong>20 日线降至 60 日线或以下。持续偏弱表示之前已触发。</p>
    </div>
  </section>
</template>
<style scoped>
.line{width:100%;display:grid;grid-template-columns:minmax(0,1fr) 20% 25% 13px;align-items:center;padding:0 16px;text-align:center}
.head{min-height:42px;font-size:12px;color:var(--soft)}
.line>:first-child{text-align:left}
.fund{border-top:1px solid #eaf0ec;min-height:74px;position:relative}
.fund[aria-pressed=true]{background:#f3f9f5;box-shadow:inset 3px 0 var(--teal)}
.fund:active{background:#edf5ef}
.fund svg{color:#8d9d96}
.identity strong{display:block;font-size:15px;font-weight:630;letter-spacing:-.35px}
.model{display:block;font-size:12px;color:#5f746c;margin-top:4px}
.fresh,.ready{color:#01745e}
.fresh.warn{color:#ae3024}
.progress{display:grid;gap:7px;justify-items:center}
.progress b{font-size:13px;font-weight:550}
.track{display:flex;gap:3px;width:min(55px,88%)}
.track i{height:4px;border-radius:2px;background:#dce6e1;flex:1}
.track .passed{background:#11906f}
.risk{justify-self:center;font-weight:600;font-size:13px;padding:4px 8px;border-radius:6px}
.ongoing{background:#fff3df;color:#955708}
.new{background:#ffebe8;color:#ae3024}
.clear{background:#eff3f2;color:#536960}
.tip{border-top:1px solid var(--line);margin:0 16px;padding:13px 0 16px;font-size:12px;color:var(--soft);line-height:1.65}
.tip p{display:flex;gap:9px}
.tip p+p{margin-top:4px}
.tip strong{color:var(--ink);white-space:nowrap}
@media(hover:hover){.fund:hover{background:#f3f9f5}}
@media(max-width:480px){
 .line{padding:0 11px;grid-template-columns:minmax(0,1fr) 21% 24% 12px}
 .head{min-height:36px}
 .fund{min-height:65px}
 .identity strong{font-size:14px}
 .risk{font-size:12px;padding:4px 6px}
 .tip{margin:0 12px}
 .model{font-size:11.5px}
}
@media(max-width:355px){
 .line{padding:0 7px;grid-template-columns:minmax(0,1fr) 19% 24% 12px}
 .model{font-size:11px}
 .identity strong,.progress b{font-size:12px}
 .risk{padding:4px}
}
</style>
