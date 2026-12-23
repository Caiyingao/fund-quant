<script setup lang="ts">
import { shallowRef } from 'vue'
import { ChartNoAxesCombined, RefreshCw, BookOpen, X, CodeXml } from '@lucide/vue'
import { useReport } from './report'
import FundList from './FundList.vue'
import FundDetail from './FundDetail.vue'

const {data,current,select,expired,loading,error,refresh}=useReport()
const guide=shallowRef<HTMLDialogElement>()
</script>

<template>
  <header><div class="bar wrap">
    <div class="brand"><ChartNoAxesCombined :size="27" /> FundQuant</div>
    <span class="tag">EXPERIMENTAL</span>
    <button class="manual" @click="guide?.showModal()"><BookOpen :size="16"/>策略说明</button>
    <a class="icon" aria-label="GitHub 仓库" href="https://github.com/Caiyingao/fund-quant"><CodeXml :size="19"/></a>
  </div></header>
  <main class="wrap">
    <div class="intro">
      <div><small>FUND RESEARCH　/　01</small><h1>场外基金观察台</h1></div>
      <div class="time"><span v-if="data">报告生成于 {{data.generated.slice(0,16).replace('T',' ')}} · 北京时间</span>
        <button class="icon" title="加载最新报告" aria-label="加载最新报告" :disabled="loading" @click="refresh"><RefreshCw :size="16" :class="{spin:loading}"/></button>
      </div>
    </div>
    <p v-if="error" role="alert">报告读取失败，暂停信号。请稍后重新加载。</p>
    <div v-if="data && current" class="layout">
      <FundList :funds="data.funds" :code="current.code" @select="select"/>
      <FundDetail :fund="current" :expired="expired(current)" :start="data.start"/>
    </div>
    <p v-else-if="!error">正在载入净值与回测…</p>
    <footer>FundQuant · xalpha {{data?.engine}}　 /　模拟研究，未连接实际账户。净值按开放日披露，信号不保证成交或收益。</footer>
  </main>
  <dialog ref="guide">
    <button class="icon close" aria-label="关闭" @click="guide?.close()"><X :size="18"/></button>
    <small>METHOD　/　01</small><h2>分批趋势规则</h2>
    <p>收盘后公布的单位净值只用于下一个开放日。以 20 日和 60 日简单均线判断趋势。页面在信号适用日北京时间 15:00 后停止显示可用指令。</p>
    <ol>
      <li>空仓时，20 日线高于 60 日线且净值高于 20 日线，首次模拟投入一半预算。</li>
      <li>已有一档，连续 5 个净值日同时满足上述条件，模拟投入余款。</li>
      <li>20 日线不高于 60 日线，模拟退出已有仓位。退出后第 3 个交易日起可重新建仓。</li>
    </ol>
    <p>每只基金独立模拟 1 万元。双均线策略只按均线相对位置全进全出。买入持有从区间首日开始。按 T+1 确认估算分档赎回费，未考虑限购、暂停交易与现金利息。请核对销售平台规则。</p>
    <a href="./report.json" download="fundquant.json">下载本期数据 JSON ↓</a>
  </dialog>
</template>
