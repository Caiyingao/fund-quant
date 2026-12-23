<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { BookOpen, RefreshCw, SlidersHorizontal, LayoutDashboard, X } from '@lucide/vue'
import { useReport } from './report'
import { usePortfolio } from './portfolio'
import { buildAllDecisions, market } from './conditions'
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
  syncState,
  syncMessage,
  syncError,
  lastCommit,
  setToken,
  fetchRemote,
  commitHoldings,
} = usePortfolio()

const overview = computed(() => market(data.value?.pulse, now.value, error.value))
const rows = computed(() => data.value
  ? buildAllDecisions(data.value.funds, overview.value, remoteHoldings.value, data.value.cashPool ?? 0, data.value.poolDraws ?? [])
  : [])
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
      <button class="brand" aria-label="FundQuant 首页" @click="setPage('dashboard')">
        <svg viewBox="0 0 34 34" width="30" height="30" aria-hidden="true">
          <rect width="34" height="34" rx="10" fill="#0a5043" />
          <path d="M8 23V12L16 7H26L13 15V20Z" fill="#c2ef9f" />
          <path d="M16 17L26 11V17L16 23Z" fill="white" />
          <path d="M8 26L13 23V28H8Z" fill="#82dfc3" />
        </svg>
        <span class="brand-name">FundQuant</span>
      </button>

      <nav class="nav-tabs" aria-label="页面切换">
        <button :class="{ active: page === 'dashboard' }" @click="setPage('dashboard')">
          <LayoutDashboard :size="14" />今日决策
        </button>
        <button :class="{ active: page === 'holdings' }" @click="setPage('holdings')">
          <SlidersHorizontal :size="14" />持仓编辑
          <i v-if="hasToken" class="nav-dot" aria-hidden="true" />
        </button>
      </nav>

      <div class="bar-actions">
        <button class="manual" title="规则说明" aria-label="规则说明" @click="guide?.showModal()">
          <BookOpen :size="16" /><span class="manual-text">规则说明</span>
        </button>
        <button class="icon" title="刷新" aria-label="刷新报告" :disabled="loading" @click="refresh">
          <RefreshCw :size="16" :class="{ spin: loading }" />
        </button>
      </div>
    </div>
  </header>

  <main class="wrap">
    <p v-if="error" role="alert" class="alert">刷新失败，暂停盘中信号。当前数据仅供复盘，请重新刷新。</p>

    <HoldingsPage
      v-if="data && page === 'holdings'"
      :funds="data.funds"
      :rows="rows"
      :default-cash-pool="data.cashPool ?? 0"
      :default-pool-draws="data.poolDraws ?? []"
      :token="token"
      :has-token="hasToken"
      :remote-holdings="remoteHoldings"
      :syncing="syncing"
      :sync-state="syncState"
      :sync-message="syncMessage"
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
        <PulsePanel
          :rows="rows"
          :market="overview"
          :cash-pool="remoteHoldings?.cashPool ?? data.cashPool ?? 0"
          :connected="syncState === 'connected'"
          @edit="setPage('holdings')"
        />
        <FundList :rows="rows" :code="chosen.fund.code" @select="choose" />
      </aside>
      <div id="fund-detail" ref="detail" tabindex="-1">
        <FundDetail
          :row="chosen"
          :market="overview"
          :cash-pool="remoteHoldings?.cashPool ?? data.cashPool ?? 0"
          :expired="expired(chosen.fund)"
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

    <h3>一、三态滞回风控（绝不带亏卖出 + 利润保护）</h3>
    <ol>
      <li><strong>LOSS 亏损解套期（扣费净收益 &lt; 0%）：</strong>绝不卖出。仅当净值连站 MA20 ≥ 3 日 <strong>且</strong> MA20 五日斜率向上 <strong>且</strong> 偏离 ≤ 2σ20 时触发<strong>企稳可补仓</strong>（现金池 10%，高波动减半）；MA20 &gt; MA60 且连站 5 日触发<strong>趋势转强 · 积极补仓</strong>（20%）。每轮站上周期最多补 1+1 次，单日合计 ≤ 30% 现金池，按 20 日相对强弱排序。</li>
      <li><strong>PENDING 回本观察期（0% ≤ 扣费净收益 &lt; +10%）：</strong>不卖也不折腾，防回本线附近来回抖动或扣费倒亏。</li>
      <li><strong>ARMED 利润保护期（扣费净收益 ≥ +10% 永久武装，校准不清零）：</strong>所有卖出强制要求<strong>扣费净利润 ≥ +3% 成本</strong>且跳过未满 7 天（1.5% 档）份额——净利回落至 +3%~+6% 且破 MA20 → <strong>盈利保本清仓</strong>；峰值利润 ≥ 20% 成本且回吐至一半 → <strong>止盈一半</strong>；MA20 ≤ MA60 连续 2 日 → <strong>趋势转弱落袋清仓</strong>。</li>
    </ol>

    <h3>二、盘中前十大重仓（含港股）+ ETF 融合估算与 40 日验证</h3>
    <p>北京时间 10:30、13:47、14:45 采样行情。2 只指数基金用单跟踪 ETF 60 日岭回归；3 只主动混合基金自动拉取最新季报前十大重仓股（含广发持有的港股）与 7 只科技宽基 ETF 做指数衰减加权融合回归，误差显著降低；同时监测近 15 日与前期残差，识别疑似调仓漂移。</p>
    <p>采用<strong>近 40 个交易日</strong>逐日样本外验证（同时监控近 20 日防近期失真），取误差第 90 百分位作为扰动带。当估算涨跌在误差带上下扰动会翻转结论时，显示<strong>临界核对</strong>，可直接对照页面算出的「今日企稳/转强临界线」判断。</p>

    <h3>三、MA100 / MA250 长期位置参考</h3>
    <p>参考支付宝均线定投思路，额外展示 100 日线与 250 日线（年线）偏离度用于判断大位置高低，但主买卖开关仍由 20/60 均线控制，避免高波动 C 类基金在长均线滞后下承受过大回撤。</p>

    <a href="./report.json" download="fundquant.json">下载本期完整数据 JSON ↓</a>
  </dialog>
</template>
