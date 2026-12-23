<script setup lang="ts">
import { computed } from 'vue'
import { Activity } from '@lucide/vue'
import type { Pulse, Snapshot } from './report'

const props=defineProps<{pulse:Pulse;now:number;failed:boolean;selected?:string}>()
defineEmits<{select:[code:string]}>()
const dateTime=computed(()=>new Date(props.now+8*3600000).toISOString().slice(0,16))
const isToday=computed(()=>props.pulse.day===dateTime.value.slice(0,10))
const clock=computed(()=>dateTime.value.slice(11))
const status=computed(()=>{
  if(props.failed)return '读取失败'
  if(!isToday.value)return '等待今日数据'
  if(clock.value>='15:00')return '已收盘'
  if(clock.value>='14:45' && props.pulse.session!=='尾盘')return '等待尾盘报告'
  return props.pulse.session
})
function state(row:Snapshot){
  if(!['盘中','尾盘'].includes(status.value))return {signal:'暂停',reason:status.value}
  if(!row.expires || !row.asOf)return {signal:'暂停',reason:row.reason}
  const stamp=Date.parse(row.asOf), end=Date.parse(row.expires)
  if(!(stamp<=props.now && props.now<end && end-stamp<=600000))
    return {signal:'暂停',reason:'快照已过期'}
  return row
}
const active=computed(()=>props.pulse.funds.find(f=>f.code===props.selected))
</script>

<template>
  <section class="panel pulse" aria-label="盘中模拟">
    <div class="heading">
      <Activity :size="20"/><h3>盘中模拟</h3>
      <b>{{status}}</b>
      <span>北京 {{pulse.generated.slice(0,16).replace('T',' ')}}</span>
    </div>
    <div class="snapshots">
      <button v-for="f in pulse.funds" :key="f.code" :aria-pressed="selected===f.code" @click="$emit('select',f.code)">
        <span class="code">{{f.code}} · {{f.asOf?.slice(11,16)??'无快照'}}</span>
        <strong>{{f.name}}</strong>
        <b :class="{quiet:state(f).signal==='暂停'}">{{state(f).signal}}</b>
        <span class="basis">{{state(f).reason}}</span>
      </button>
    </div>
    <div v-if="active" class="metrics">
      <strong>{{active.code}}</strong>
      <span>拟合质量 {{active.quality}}</span>
      <span>收盘误差 {{active.closeMAE?.toFixed(3)??'—'}}</span>
      <span>尾盘误差 {{active.tailMAE?.toFixed(3)??'—'}}（{{active.history.length}} 次）</span>
      <span v-if="active.pending.length">等待 {{active.pending.at(-1)}} 净值</span>
      <span v-if="active.expires && state(active).signal!=='暂停'">有效至 {{active.expires.slice(11,19)}}</span>
      <details v-if="active.history.length">
        <summary>查看每日绝对误差</summary>
        <div v-for="point in active.history.slice().reverse()" :key="point.day">{{point.day}}　{{point.error.toFixed(3)}} 个百分点</div>
      </details>
    </div>
    <p class="caption">ETF 行情估算 · 误差单位为百分点 · 尾盘计划 14:45 更新。下方回测仅使用已公布净值，模拟仓位与个人持仓无关。</p>
  </section>
</template>

<style scoped>
.pulse{padding:19px 22px;margin-bottom:20px}
.heading{color:var(--teal);gap:8px;flex-wrap:wrap}
.heading b{font-size:12px;border-radius:12px;background:#e7f2ea;padding:3px 10px}
.snapshots{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:7px}
.snapshots button{display:flex;flex-direction:column;gap:5px;text-align:left;border:1px solid var(--line);padding:12px;border-radius:10px}
.snapshots button[aria-pressed=true]{background:#eef7f0;border-color:#74a99b}
.snapshots button:hover{border-color:var(--teal)}
.snapshots strong{font-size:14px;line-height:1.4;min-height:2.8em}
.snapshots b{font-size:17px;color:var(--teal)}
.snapshots .quiet,.basis,.metrics{color:var(--soft)}
.basis{font-size:12px}
.metrics{display:flex;flex-wrap:wrap;gap:4px 18px;margin:14px 0 6px;font-size:13px}
.metrics strong,summary{color:var(--teal)}
summary{cursor:pointer}
@media(max-width:920px){.snapshots{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:640px){
  .pulse{padding:14px;margin-bottom:14px}
  .snapshots{display:flex;flex-direction:column;gap:4px}
  .snapshots button{display:grid;grid-template-columns:1fr auto;align-items:center;gap:2px 10px;padding:8px 10px}
  .snapshots strong{grid-area:1/1;min-height:0;font-size:13px}
  .snapshots b{grid-area:1/2;font-size:14px}
  .snapshots .basis{text-align:right;max-width:135px}
  .heading span{font-size:11px}
}
</style>
