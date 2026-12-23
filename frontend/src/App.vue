<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { BookOpen, RefreshCw, X } from '@lucide/vue'
import { useReport } from './report'
import { conditions, market } from './conditions'
import PulsePanel from './PulsePanel.vue'
import FundList from './FundList.vue'
import FundDetail from './FundDetail.vue'

const {data,now,current,select,expired,loading,error,refresh}=useReport()
const rows=computed(()=>data.value?.funds.map(conditions) ?? [])
const overview=computed(()=>market(data.value?.pulse,now.value,error.value))
const chosen=computed(()=>rows.value.find(row=>row.fund.code===current.value?.code))
const snapshot=computed(()=>overview.value.rows.find(row=>row.code===current.value?.code))
const guide=useTemplateRef<HTMLDialogElement>('guide')
const detail=useTemplateRef<HTMLElement>('detail')
function choose(code:string){
  select(code)
  if(window.matchMedia('(max-width: 900px)').matches){
    detail.value?.scrollIntoView({block:'start'})
    detail.value?.focus({preventScroll:true})
  }
}
</script>

<template>
  <header id="home"><div class="bar wrap">
    <div class="brand">
      <svg viewBox="0 0 34 34" width="31" height="31" aria-hidden="true">
        <rect width="34" height="34" rx="10" fill="#0a5043"/>
        <path d="M8 23V12L16 7H26L13 15V20Z" fill="#c2ef9f"/>
        <path d="M16 17L26 11V17L16 23Z" fill="white"/><path d="M8 26L13 23V28H8Z" fill="#82dfc3"/>
      </svg>FundQuant
    </div>
    <button class="manual" @click="guide?.showModal()"><BookOpen :size="16"/>规则说明</button>
    <button class="icon" title="刷新" aria-label="刷新报告" :disabled="loading" @click="refresh"><RefreshCw :size="17" :class="{spin:loading}"/></button>
  </div></header>
  <main class="wrap">
    <p v-if="error" role="alert" class="alert">刷新失败，暂停盘中信号。仅供复盘，请重新刷新。</p>
    <div v-if="data && chosen" class="layout">
      <aside class="panel">
        <PulsePanel :rows="rows" :market="overview"/>
        <FundList :rows="rows" :market="overview" :code="chosen.fund.code" @select="choose"/>
      </aside>
      <div id="fund-detail" ref="detail" tabindex="-1">
        <FundDetail :row="chosen" :snapshot="snapshot" :market="overview" :expired="expired(chosen.fund)" :start="data.start"/>
      </div>
    </div>
    <p v-else-if="!error" class="wait">正在读取五只基金的持仓条件…</p>
    <footer>
      <span v-if="data">北京时间 {{(data.pulse?.generated ?? data.generated).slice(0,16).replace('T',' ')}} 更新</span>
      <a href="https://github.com/Caiyingao/fund-quant">FundQuant · xalpha {{data?.engine}} · experimental ↗</a>
    </footer>
  </main>
  <dialog ref="guide">
    <button class="icon close" aria-label="关闭" @click="guide?.close()"><X :size="18"/></button>
    <h2>持仓条件与模型信号</h2>
    <p>持仓检查假定你已持有，只显示最近正式净值的条件。加仓进度最多显示 5 天，中断归零。持续偏弱表示此前已触发卖出条件，不会重复产生新的退出信号。</p>
    <p>模型独立模拟买卖。模型空仓时即使趋势偏弱也只显示等待，不能据此推断你已卖出。基金列表的模型信号优先展示有效盘中估算，其余时段显示净值回测结果。</p>
    <h3>分批趋势规则</h3>
    <p>收盘后公布的单位净值只用于下一个开放日。以 20 日和 60 日简单均线判断趋势。页面在信号适用日北京时间 15:00 后停止显示可用指令。</p>
    <ol>
      <li>空仓时，20 日线高于 60 日线且净值高于 20 日线，首次模拟投入一半预算。</li>
      <li>已有一档，连续 5 个净值日同时满足上述条件，模拟投入余款。</li>
      <li>20 日线不高于 60 日线，模拟退出已有仓位。退出后第 3 个交易日起可重新建仓。</li>
    </ol>
    <p>每只基金独立模拟 1 万元。双均线策略只按均线相对位置全进全出。买入持有从区间首日开始。按 T+1 确认估算分档赎回费，未考虑限购、暂停交易与现金利息。请核对销售平台规则。</p>
    <h3>尾盘模拟与误差</h3>
    <p>北京时间 10:30、13:47、14:45 计划采样。腾讯行情提供 ETF 价格，天弘与嘉实分别使用通信和科创芯片 ETF，其他三只用七只 ETF 拟合。用近 60 个交易日估算当日涨跌，再代入均线，沿用正式回测的模拟仓位。估算不进入净值历史。</p>
    <p>收盘误差来自 20 次逐日预测，尾盘误差仅比较实际抓到的尾盘样本和随后披露的净值变化，均为涨跌幅平均绝对误差。误差偏大、行情滞后或误差范围内方向不稳时暂停。信号有效期最长 10 分钟，15:00 截止。</p>
    <a href="./report.json" download="fundquant.json">下载本期数据 JSON ↓</a>
  </dialog>
</template>
