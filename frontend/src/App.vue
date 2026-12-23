<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { BookOpen, RefreshCw, SlidersHorizontal, LayoutDashboard, X } from '@lucide/vue'
import { useReport } from './report'
import { usePortfolio } from './portfolio'
import { buildDecision, market } from './conditions'
import PulsePanel from './PulsePanel.vue'
import FundList from './FundList.vue'
import FundDetail from './FundDetail.vue'
import HoldingsPage from './HoldingsPage.vue'

const { data, now, current, select, expired, loading, error, refresh } = useReport()
const {
  token,
  hasToken,
  remoteHoldings,
  syncing,
  syncError,
  lastCommit,
  setToken,
  fetchRemote,
  commitHoldings,
} = usePortfolio()

const overview = computed(() => market(data.value?.pulse, now.value, error.value))
const rows = computed(() => data.value?.funds.map(f => buildDecision(f, overview.value, remoteHoldings.value)) ?? [])
const chosen = computed(() => rows.value.find(row => row.fund.code === current.value?.code) ?? rows.value[0])
const guide = useTemplateRef<HTMLDialogElement>('guide')
const detail = useTemplateRef<HTMLElement>('detail')

const page = ref<'dashboard' | 'holdings'>(window.location.hash === '#holdings' ? 'holdings' : 'dashboard')

function setPage(target: 'dashboard' | 'holdings') {
  page.value = target
  const nextHash = target === 'holdings' ? '#holdings' : ''
  if (window.location.hash !== nextHash) {
    history.replaceState(null, '', nextHash || window.location.pathname + window.location.search)
  }
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

function onHashChange() {
  page.value = window.location.hash === '#holdings' ? 'holdings' : 'dashboard'
}

onMounted(() => {
  window.addEventListener('hashchange', onHashChange)
  if (hasToken.value) fetchRemote()
})
onUnmounted(() => window.removeEventListener('hashchange', onHashChange))

function choose(code: string) {
  select(code)
  if (window.matchMedia('(max-width: 960px)').matches) {
    detail.value?.scrollIntoView({ block: 'start' })
    detail.value?.focus({ preventScroll: true })
  }
}
</script>

<template>
  <header id="home">
    <div class="bar wrap">
      <button class="brand" @click="setPage('dashboard')">
        <svg viewBox="0 0 34 34" width="31" height="31" aria-hidden="true">
          <rect width="34" height="34" rx="10" fill="#0a5043" />
          <path d="M8 23V12L16 7H26L13 15V20Z" fill="#c2ef9f" />
          <path d="M16 17L26 11V17L16 23Z" fill="white" />
          <path d="M8 26L13 23V28H8Z" fill="#82dfc3" />
        </svg>
        FundQuant
      </button>

      <nav class="nav-tabs" aria-label="页面切换">
        <button :class="{ active: page === 'dashboard' }" @click="setPage('dashboard')">
          <LayoutDashboard :size="15" />今日决策
        </button>
        <button :class="{ active: page === 'holdings' }" @click="setPage('holdings')">
          <SlidersHorizontal :size="15" />持仓编辑
          <i v-if="hasToken" class="nav-dot" aria-hidden="true" />
        </button>
      </nav>

      <button class="manual" @click="guide?.showModal()"><BookOpen :size="16" />规则说明</button>
      <button class="icon" title="刷新" aria-label="刷新报告" :disabled="loading" @click="refresh">
        <RefreshCw :size="17" :class="{ spin: loading }" />
      </button>
    </div>
  </header>

  <main class="wrap">
    <p v-if="error" role="alert" class="alert">刷新失败，暂停盘中信号。当前数据仅供复盘，请重新刷新。</p>

    <HoldingsPage
      v-if="data && page === 'holdings'"
      :funds="data.funds"
      :rows="rows"
      :token="token"
      :has-token="hasToken"
      :remote-holdings="remoteHoldings"
      :syncing="syncing"
      :sync-error="syncError"
      :last-commit="lastCommit"
      @back="setPage('dashboard')"
      @refresh-report="refresh"
      @set-token="setToken"
      @fetch-remote="fetchRemote"
      @commit="commitHoldings"
    />

    <div v-else-if="data && chosen" class="layout">
      <aside class="panel">
        <PulsePanel :rows="rows" :market="overview" :connected="hasToken" @edit="setPage('holdings')" />
        <FundList :rows="rows" :code="chosen.fund.code" @select="choose" />
      </aside>
      <div id="fund-detail" ref="detail" tabindex="-1">
        <FundDetail
          :row="chosen"
          :market="overview"
          :expired="expired(chosen.fund)"
          :start="data.start"
          @edit="setPage('holdings')"
        />
      </div>
    </div>

    <p v-else-if="!error" class="wait">正在读取五只基金的最新净值与持仓建议…</p>
    <footer>
      <span v-if="data">北京时间 {{ (data.pulse?.generated ?? data.generated).slice(0, 16).replace('T', ' ') }} 更新</span>
      <a href="https://github.com/Caiyingao/fund-quant">FundQuant · xalpha {{ data?.engine }} · experimental ↗</a>
    </footer>
  </main>

  <dialog ref="guide">
    <button class="icon close" aria-label="关闭" @click="guide?.close()"><X :size="18" /></button>
    <h2>今日买卖规则说明</h2>
    <p>页面直接基于 GitHub 仓库中 <code>backend/holdings.json</code> 的真实持仓给出今日操作结论，同时保留下方 1 万元基准回测。在顶部「持仓编辑」配置一次最小权限 GitHub Token 后，即可直接记随机定投或校准持仓并同步到云端。</p>

    <h3>一、实盘持仓决策逻辑（20 / 60 日均线）</h3>
    <ol>
      <li><strong>空仓时：</strong>20 日线高于 60 日线且净值站上 20 日线 → <strong>建议买入</strong>（建半仓）；其余情况一律<strong>观望不买</strong>。</li>
      <li><strong>持仓且多头（MA20 &gt; MA60）：</strong>未站上 20 日线 → <strong>持有观察</strong>；已站上 20 日线且满仓 → <strong>继续持有</strong>；若设置了预留加仓金且连续 5 个净值日站稳 → <strong>建议加仓</strong>。</li>
      <li><strong>持仓且转空（MA20 ≤ MA60）：</strong>刚死叉新破位或未深套（高于 MA60 下方 10% 内且亏损未超 20%）→ <strong>建议卖出</strong>；若已深跌超卖 → <strong>严禁补仓 · 反弹减仓</strong>，避免地板盲目割肉，等反弹靠近 20 日线或反抽无力时分批减仓。</li>
    </ol>

    <h3>二、盘中 ETF 估算与 40 日验证</h3>
    <p>北京时间 10:30、13:47、14:45 采样腾讯 ETF 行情。指数基金（天弘通信、嘉实芯片）用单 ETF 60 日岭回归；主动混合基金用 7 只科技宽基 ETF 做指数衰减加权岭回归（半衰期 25 天，更贴合近期调仓）。</p>
    <p>采用<strong>近 40 个交易日</strong>逐日样本外验证（同时监控近 20 日防近期失真），取误差第 90 百分位作为扰动带。当估算涨跌在误差带上下扰动会翻转结论时，显示<strong>临界核对</strong>，可直接对照页面算出的「今日触发临界涨跌幅」判断。</p>

    <h3>三、MA100 / MA250 长期位置参考</h3>
    <p>参考支付宝均线定投思路，额外展示 100 日线与 250 日线（年线）偏离度用于判断大位置高低，但主买卖开关仍由 20/60 均线控制，避免高波动 C 类基金在长均线滞后下承受过大回撤。</p>

    <a href="./report.json" download="fundquant.json">下载本期完整数据 JSON ↓</a>
  </dialog>
</template>
