<script setup lang="ts">
import { onMounted, onUnmounted, useTemplateRef, watch } from 'vue'
import { init,use,type ECharts } from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent,TooltipComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { labels,modes,colors,type Fund } from './report'
use([LineChart,GridComponent,TooltipComponent,SVGRenderer])
const props=defineProps<{fund:Fund;period:number;compare:boolean}>()
const box=useTemplateRef('box')
let chart:ECharts, observer:ResizeObserver
function render(){
  const {fund,period,compare}=props
  const rows=fund.series.slice(-period)
  chart.setOption({
    color:colors,animationDuration:350,grid:{top:16,left:54,right:13,bottom:34},
    tooltip:{trigger:'axis',confine:true,renderMode:'richText',valueFormatter:(n:number)=>compare?n.toFixed(2)+'%':n.toFixed(4)},
    xAxis:{type:'category',data:rows.map(r=>r[0]),boundaryGap:false,axisLine:{show:false},axisTick:{show:false},
      axisLabel:{color:'#728780',hideOverlap:true,formatter:(s:string)=>s.slice(5)}},
    yAxis:{type:'value',scale:true,splitNumber:4,axisLabel:{color:'#728780',formatter:compare?'{value}%':'{value}'},splitLine:{lineStyle:{color:'#e6edea',type:'dashed'}}},
    series:modes.map((m,i)=>({
      type:'line',name:compare?labels[m]:['净值','MA20','MA60'][i],showSymbol:false,
      data:compare?fund.runs[m].curve.slice(-period):rows.map(r=>r[i+1]),
      lineStyle:{width:i===0?2.5:1.6,type:i===2?'dashed':'solid'},
      areaStyle:i===0?{color:{type:'linear',x:0,y:0,x2:0,y2:1,colorStops:[{offset:0,color:'#14796733'},{offset:1,color:'#14796700'}]}}:undefined
    }))
  },true)
}
onMounted(()=>{
  chart=init(box.value!,undefined,{renderer:'svg'})
  render()
  observer=new ResizeObserver(()=>chart.resize())
  observer.observe(box.value!)
})
watch(()=>[props.fund,props.period,props.compare],render)
onUnmounted(()=>{observer.disconnect();chart.dispose()})
</script>
<template><div ref="box" role="img" :aria-label="fund.name+(compare?'策略收益对比':'净值与均线走势')" style="height:278px;width:100%"></div></template>
