<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ArrowUpRight, Download } from '@lucide/vue'
import { labels, modes, colors, price, pct, last, type Fund, type Mode } from './report'
import FundChart from './FundChart.vue'

const props=defineProps<{fund:Fund;expired:boolean;start:string}>()
const compare=shallowRef(false)
const period=shallowRef(120)
const mode=shallowRef<Mode>('step')
const row=computed(()=>last(props.fund))
const orders=computed(()=>props.fund.runs[mode.value].orders.toReversed())
const note=computed(()=>{
  const [,nav,fast,slow]=row.value
  if(props.fund.signal==='卖出预警')return '20 日线已不高于 60 日线，模型触发退出。'
  if(fast<=slow)return '20 日线未高于 60 日线，趋势条件未满足。'
  if(nav<=fast)return '均线已走强，净值仍未站上 20 日线。'
  return ['净值与均线条件均满足，模拟买入第一档。','已有第一档，连续 5 日满足条件后可加仓。','模型已完成两档投入，继续跟踪趋势。'][props.fund.stage]
})
function download(){
  const csv=['净值日,模拟操作,成交净值,金额(元),份额',...orders.value.map(o=>[o.day,o.action,o.nav,o.cash,o.units].join(','))]
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob(['\ufeff'+csv.join('\r\n')],{type:'text/csv;charset=utf-8'}))
  link.download=props.fund.code+'-'+labels[mode.value]+'.csv'
  link.click()
  URL.revokeObjectURL(link.href)
}
</script>
<template>
  <article>
    <section class="panel detail">
      <div class="top"><div><small>{{fund.code}}　 /　净值日 {{fund.latest}}</small>
        <h2><a :href="'https://fund.eastmoney.com/'+fund.code+'.html'" target="_blank" rel="noopener">{{fund.name}} <ArrowUpRight :size="18"/></a></h2>
        <div class="big">{{price(row[1])}} <b :class="fund.change>0?'up':'down'">{{pct(fund.change)}}</b></div>
      </div>
      <div class="signal"><small>净值回测 · {{fund.forDay}}</small>
        <strong>{{expired?'仅供复盘':fund.signal}}</strong>
        <span>模型已执行　{{['空仓','一档','两档'][fund.stage]}}</span>
      </div></div>
      <p class="note">{{expired?'该期信号已暂停，等待最新报告。历史判断：':''}}{{note}}</p>
      <div class="toolbar">
        <div class="tabs"><button :class="{active:!compare}" @click="compare=false">净值走势</button>
        <button :class="{active:compare}" @click="compare=true">策略收益</button></div>
        <div class="ranges"><button v-for="n in [30,60,120,0]" :key="n" :class="{active:period===n}" @click="period=n">{{n?n+'日':'全部'}}</button></div>
      </div>
      <div class="keys"><span v-for="(item,i) in (compare?modes.map(k=>labels[k]):['单位净值','MA20 '+price(row[2]),'MA60 '+price(row[3])])" :key="item">
        <i :style="{background:colors[i]}"/>{{item}}</span></div>
      <FundChart :fund="fund" :compare="compare" :period="period"/>
      <div class="caption">{{compare?'收益率以完整回测起点为基准，区间切换只缩放图表。':'收盘后公布的净值用于下一开放日信号。'}}</div>
    </section>
    <section class="panel stats">
      <div class="heading"><h3>策略回测</h3><span>{{start}} — {{fund.latest}}</span></div>
      <table><thead><tr><th>独立模拟</th><th>累计收益</th><th>最大回撤</th><th>交易数</th></tr></thead>
      <tbody><tr v-for="(m,i) in modes" :key="m"><td><i :style="{background:colors[i]}"/>{{labels[m]}}</td>
      <td :class="fund.runs[m].gain>0?'up':'down'">{{pct(fund.runs[m].gain)}}</td>
      <td>{{pct(fund.runs[m].drawdown)}}</td><td>{{fund.runs[m].orders.length}}</td></tr></tbody></table>
      <div class="heading ledger"><h3>模拟交易</h3>
        <select v-model="mode" aria-label="交易策略"><option v-for="m in modes" :key="m" :value="m">{{labels[m]}}</option></select>
        <button class="icon" title="导出 CSV" aria-label="导出交易 CSV" @click="download"><Download :size="16"/></button>
      </div>
      <table><thead><tr><th>成交净值日</th><th>动作</th><th>净值</th><th>金额 / 元</th></tr></thead>
      <tbody><tr v-for="o in orders" :key="o.day"><td>{{o.day}}</td><td>{{o.action}}</td><td>{{price(o.nav)}}</td><td>{{o.cash.toFixed(2)}}</td></tr></tbody></table>
      <p v-if="!orders.length">该区间没有模拟交易。</p>
    </section>
  </article>
</template>
