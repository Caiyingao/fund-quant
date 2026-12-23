<script setup lang="ts">
import { last,pct,price,type Fund } from './report'
defineProps<{funds:Fund[];code:string}>()
defineEmits<{select:[code:string]}>()
function mini(f:Fund){
  const values=f.series.slice(-30).map(a=>a[1])
  const min=Math.min(...values),max=Math.max(...values)
  return values.map((y,x)=>[x*100/(values.length-1),30-28*(y-min)/(max-min||1)].join(',')).join(' ')
}
</script>
<template>
  <aside class="panel">
    <div class="list-head"><b>基金列表</b><span>日涨跌 · {{funds.length}} 只</span></div>
    <div class="funds">
      <button v-for="f in funds" :key="f.code" :aria-pressed="f.code===code" @click="$emit('select',f.code)">
        <strong>{{f.name}}</strong>
        <span class="code">{{f.code}}　{{f.latest.slice(5)}}</span>
        <div class="quote">
          <svg viewBox="0 0 100 32" aria-hidden="true"><polyline :points="mini(f)" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
          <span>{{price(last(f)[1])}}</span><b :class="f.change>0?'up':'down'">{{pct(f.change)}}</b>
        </div>
      </button>
    </div>
  </aside>
</template>
