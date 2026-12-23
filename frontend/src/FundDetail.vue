<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ArrowUpRight, Download, ArrowUp, CircleCheck, CircleDashed, AlertTriangle } from '@lucide/vue'
import { labels, modes, colors, price, pct, type Mode } from './report'
import { positions, type Holding, type Market } from './conditions'
import FundChart from './FundChart.vue'

const props=defineProps<{
  row:Holding; snapshot?:Market['rows'][number]; market:Market; expired:boolean; start:string
}>()
const fund=computed(()=>props.row.fund)
const recent=computed(()=>fund.value.runs.step.orders.at(-1))
const compare=shallowRef(false)
const period=shallowRef(120)
const mode=shallowRef<Mode>('step')
const orders=computed(()=>fund.value.runs[mode.value].orders.slice().reverse())
function download(){
  const csv=['净值日,模拟操作,成交净值,金额(元),份额',...orders.value.map(o=>[o.day,o.action,o.nav,o.cash,o.units].join(','))]
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob(['\ufeff'+csv.join('\r\n')],{type:'text/csv;charset=utf-8'}))
  link.download=fund.value.code+'-'+labels[mode.value]+'.csv'
  link.click()
  URL.revokeObjectURL(link.href)
}
</script>
<template>
  <article>
    <section class="panel detail">
      <div class="heading">
        <small>{{fund.code}} · {{fund.latest}} 正式净值</small>
        <a class="return" href="#home"><ArrowUp :size="14"/>基金列表</a>
      </div>
      <h2><a :href="'https://fund.eastmoney.com/'+fund.code+'.html'" target="_blank" rel="noopener">{{fund.name}} <ArrowUpRight :size="17"/></a></h2>
      <div class="prices">
        <span>单位净值<b>{{price(row.nav)}}</b><em :class="fund.change>0?'up':'down'">{{pct(fund.change)}}</em></span>
        <span>20 日线<b>{{price(row.fast)}}</b></span>
        <span>60 日线<b>{{price(row.slow)}}</b></span>
      </div>
      <div class="conditions">
        <div class="check">
          <CircleCheck v-if="row.streak===5" :size="18"/><CircleDashed v-else :size="18"/>
          <div><strong>加仓条件 · {{row.streak===5?'已达标':'连续 '+row.streak+' / 5 天'}}</strong>
            <p>{{row.addNote}}</p>
            <div class="checks">
              <span :class="{pass:row.nav>row.fast}">{{row.nav>row.fast?'✓':'○'}} 净值高于 20 日线</span>
              <span :class="{pass:row.fast>row.slow}">{{row.fast>row.slow?'✓':'○'}} 20 日线高于 60 日线</span>
            </div>
          </div>
        </div>
        <div class="check" :class="row.risk">
          <AlertTriangle v-if="row.risk!=='clear'" :size="18"/><CircleCheck v-else :size="18"/>
          <div><strong>卖出条件 · {{row.sell}}</strong>
            <p>{{row.sellNote}}</p>
            <p>20 日线{{row.fast===row.slow?'等于':row.fast>row.slow?'高于':'低于'}} 60 日线{{row.fast===row.slow?'':' '+price(Math.abs(row.fast-row.slow))}}。</p>
          </div>
        </div>
      </div>
      <section class="model-box">
        <div class="model-head">模拟仓位 · {{positions[fund.stage]}}<b>{{snapshot?.live ? market.status+' · '+snapshot.signal : market.current || market.status==='读取失败' ? '信号暂停' : (expired?'复盘 · ':'净值模型 · ')+fund.signal}}</b></div>
        <p v-if="snapshot?.live">{{snapshot.reason}}。行情 {{snapshot.asOf?.slice(11,19)}}，有效至 {{snapshot.expires?.slice(11,19)}}。</p>
        <p v-else-if="snapshot && market.current">{{snapshot.reason}}，本次无有效盘中信号。</p>
        <p v-if="fund.locked">模型处于赎回后的等待期，暂不可重新建仓。</p>
        <p>净值模型 · {{fund.forDay}} {{fund.signal}}{{expired?'（已过期，仅复盘）':''}}</p>
        <p v-if="recent">最近一次模拟{{recent.action}} · {{recent.day}}，净值 {{price(recent.nav)}}。</p>
        <p>{{fund.stage===0?'模型空仓不代表你已卖出。':'模型仓位独立于你的持仓。'}}赎回前请核对支付宝持有天数和费用。</p>
      </section>
      <details v-if="snapshot" class="metrics">
        <summary>查看 ETF 估算误差 · 拟合质量{{snapshot.quality}}</summary>
        <p>近 20 日收盘平均误差 {{snapshot.closeMAE?.toFixed(3)??'—'}} 个百分点。</p>
        <p v-if="snapshot.tailMAE!==null">尾盘平均误差 {{snapshot.tailMAE.toFixed(3)}} 个百分点，共 {{snapshot.history.length}} 次。</p>
        <p v-else>真实尾盘样本尚未积累。</p>
        <p v-if="snapshot.pending.length">待确认净值日 {{snapshot.pending.join('、')}}</p>
        <p v-for="point in snapshot.history.slice().reverse()" :key="point.day">{{point.day}}　绝对误差 {{point.error.toFixed(3)}} 个百分点</p>
      </details>
    </section>
    <section class="panel detail chart">
      <div class="toolbar">
        <div class="tabs"><button :class="{active:!compare}" @click="compare=false">净值走势</button>
        <button :class="{active:compare}" @click="compare=true">策略收益</button></div>
        <div class="ranges"><button v-for="n in [30,60,120,0]" :key="n" :class="{active:period===n}" @click="period=n">{{n?n+'日':'全部'}}</button></div>
      </div>
      <div class="keys"><span v-for="(item,i) in (compare?modes.map(k=>labels[k]):['单位净值','MA20 '+price(row.fast),'MA60 '+price(row.slow)])" :key="item">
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
