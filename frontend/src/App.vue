<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { ArrowDown, BookOpen, RefreshCw, SlidersHorizontal, LayoutDashboard, X } from '@lucide/vue'
import { useReport } from './report'
import { usePortfolio, VERIFY_MS } from './portfolio'
import { buildAllDecisions, market } from './conditions'
import BudgetPlanner from './BudgetPlanner.vue'
import PulsePanel from './PulsePanel.vue'
import FundList from './FundList.vue'
import FundDetail from './FundDetail.vue'
import HoldingsPage from './HoldingsPage.vue'
import { observe } from './portfolioRisk'

const updateNeeded = ref(false)
function chunkFailed() {
  updateNeeded.value = true
}
function reloadPage() {
  window.location.reload()
}
const ResearchPage = defineAsyncComponent(() => import('./ResearchPage.vue'))

const { data, now, current, select, expired, loading, error, refresh } = useReport()
const { remote, version, reading, saving, readError, saveError, checkedAt, verifiedAt, authorized, authorize, sync, save } = usePortfolio()
const publishedAt = computed(() => Date.parse(data.value?.generated ?? '') || 0)
const holdings = computed(() => remote.value && verifiedAt.value >= publishedAt.value ? remote.value : data.value?.portfolio)
const bookStatus = computed(() => {
  if (readError.value) return readError.value.includes('受限') ? '持仓读取受限' : '持仓核对失败'
  if (reading.value || saving.value) return '正在核对持仓'
  if (!remote.value || verifiedAt.value < publishedAt.value || now.value - verifiedAt.value >= VERIFY_MS) return '持仓未核实'
  return ''
})
const overview = computed(() => market(data.value?.pulse, now.value, error.value, bookStatus.value))
const rows = computed(() => data.value && holdings.value
  ? buildAllDecisions(data.value.funds, overview.value, holdings.value, data.value.review)
  : [])
const chosen = computed(() => rows.value.find(row => row.fund.code === current.value?.code) ?? rows.value[0])
const guide = useTemplateRef<HTMLDialogElement>('guide')
const detail = useTemplateRef<HTMLElement>('detail')

type Page = 'dashboard' | 'holdings' | 'research'
const route = (): Page => window.location.hash === '#holdings' ? 'holdings'
  : window.location.hash === '#research' ? 'research' : 'dashboard'
const page = ref<Page>(route())
const observation = computed(() => {
  const report = data.value
  const book = holdings.value
  if (!report || !book || error.value) return null
  const amounts = report.funds.map(f => book.funds[f.code].lots.reduce((s, l) => s + l.shares, 0) * f.series.at(-1)![1])
  return observe(report.funds, report.pulse?.funds ?? [], amounts)
})

function setPage(target: Page) {
  page.value = target
  const nextHash = target === 'dashboard' ? '' : '#' + target
  if (window.location.hash !== nextHash) {
    history.replaceState(null, '', nextHash || window.location.pathname + window.location.search)
  }
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

function onHashChange() {
  page.value = route()
}

const pullThreshold = 76
const pullDistance = ref(0)
const refreshMessage = ref('')
let touchOrigin: Touch | undefined
let hideMessage: number | undefined

function cancelPull() {
  touchOrigin = undefined
  pullDistance.value = 0
  window.removeEventListener('touchmove', movePull)
}

function startPull(event: TouchEvent) {
  cancelPull()
  if (loading.value || reading.value || saving.value || window.scrollY > 0 || event.touches.length !== 1) return
  if (event.target instanceof Element && event.target.closest('input, textarea, select, dialog, canvas, [contenteditable]')) return
  touchOrigin = event.touches[0]
  window.addEventListener('touchmove', movePull, { passive: false })
}

function movePull(event: TouchEvent) {
  if (!touchOrigin || loading.value || event.touches.length !== 1 || window.scrollY > 0) return cancelPull()
  const touch = event.touches[0]
  const distance = touch.clientY - touchOrigin.clientY
  if (distance <= 0 || Math.abs(touch.clientX - touchOrigin.clientX) > distance) return cancelPull()
  if (event.cancelable) event.preventDefault()
  if (distance < 8 && !pullDistance.value) return
  refreshMessage.value = ''
  pullDistance.value = Math.min(distance, 120)
}

function endPull() {
  const ready = pullDistance.value >= pullThreshold
  cancelPull()
  if (ready) refreshReport()
}

async function refreshReport() {
  if (loading.value || reading.value || saving.value) return
  clearTimeout(hideMessage)
  refreshMessage.value = '正在刷新…'
  const previousVersion = version.value
  const [message] = await Promise.all([refresh(true), sync(true)])
  refreshMessage.value = error.value ? '报告刷新失败' : readError.value ? '已读取报告，持仓未核实'
    : previousVersion !== version.value ? '持仓已更新' : message || '报告已更新'
  hideMessage = window.setTimeout(() => { refreshMessage.value = '' }, 2600)
}

// The published book is a read-only fallback. Only a verified Contents response enables trading hints.
let checkTimer: number
function checkBook() {
  if (document.hidden || !data.value) return
  if (page.value === 'holdings' || overview.value.hasActive || readError.value) void sync(false, publishedAt.value)
}
watch([page, publishedAt, () => overview.value.hasActive], checkBook)
onMounted(() => {
  window.addEventListener('vite:preloadError', chunkFailed)
  checkTimer = window.setInterval(checkBook, 15_000)
  document.addEventListener('visibilitychange', checkBook)
  window.addEventListener('hashchange', onHashChange)
  window.addEventListener('touchstart', startPull, { passive: true })
  window.addEventListener('touchend', endPull)
  window.addEventListener('touchcancel', cancelPull)
})
onUnmounted(() => {
  cancelPull()
  window.removeEventListener('vite:preloadError', chunkFailed)
  window.clearInterval(checkTimer)
  document.removeEventListener('visibilitychange', checkBook)
  clearTimeout(hideMessage)
  window.removeEventListener('hashchange', onHashChange)
  window.removeEventListener('touchstart', startPull)
  window.removeEventListener('touchend', endPull)
  window.removeEventListener('touchcancel', cancelPull)
})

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
          <i v-if="holdings" class="nav-dot" aria-hidden="true" />
        </button>
      </nav>

      <div class="bar-actions">
        <button class="manual" title="规则说明" aria-label="规则说明" @click="guide?.showModal()">
          <BookOpen :size="16" /><span class="manual-text">规则说明</span>
        </button>
        <button class="icon" title="刷新并重新估算" aria-label="刷新并重新估算" :disabled="loading || reading || saving" @click="refreshReport">
          <RefreshCw :size="16" :class="{ spin: loading || reading }" />
        </button>
      </div>
    </div>
  </header>

  <div role="status" aria-live="polite">
    <div v-if="pullDistance || refreshMessage" class="pull-notice"
      :style="{ top: (pullDistance ? Math.min(66, pullDistance * 0.8) : 60) + 'px' }">
      <template v-if="pullDistance">
        <ArrowDown :size="16" :class="{ ready: pullDistance >= pullThreshold }" />
        {{ pullDistance >= pullThreshold ? '松开刷新' : '下拉刷新' }}
      </template>
      <template v-else>
        <RefreshCw v-if="loading || reading" :size="16" class="spin" />
        {{ refreshMessage }}
      </template>
    </div>
  </div>

  <main class="wrap">
    <p v-if="updateNeeded && page !== 'holdings'" role="alert" class="sync-note warning">
      页面资源加载失败，可能已有新版本。<button @click="reloadPage">重新加载页面</button>
    </p>
    <p v-if="error" role="alert" class="alert">刷新失败，暂停盘中信号。当前数据仅供复盘，请重新刷新。</p>

    <p v-if="readError" role="alert" class="sync-note warning">{{ readError }}</p>
    <p v-else-if="reading && data" role="status" class="sync-note">正在核对 GitHub 最新持仓…</p>
    <p v-if="data && bookStatus && !reading && page !== 'holdings'" class="sync-note">
      {{ holdings === remote ? '上次核对持仓 · ' + checkedAt : '发布时持仓 · ' + data.generated.slice(5, 16).replace('T', ' ') }}{{ readError ? '' : '，下拉可同步' }}
    </p>
    <HoldingsPage
      v-if="data && holdings && page === 'holdings'"
      :funds="data.funds"
      :rows="rows"
      :portfolio="holdings"
      :save="save"
      :version="holdings === remote ? version : ''"
      :reading="reading"
      :saving="saving"
      :authorized="authorized"
      :authorize="authorize"
      :save-error="saveError"
      :read-error="readError"
      :checked-at="checkedAt"
    />

    <ResearchPage
      v-else-if="page === 'research'"
      :observation="observation"
      :rows="rows"
      :portfolio="holdings"
      :market="overview"
      :pulse="data?.pulse"
      :ma500="data?.ma500"
      :review="data?.review"
      :funds="data?.funds ?? []"
      @back="setPage('dashboard')"
    />

    <div v-else-if="data && chosen" class="layout">
      <aside class="panel">
        <PulsePanel
          :pulse="data.pulse" :cached-navs="data.cachedNavs"
          :rows="rows"
          :market="overview"
          :cash-pool="holdings?.cashPool ?? 0"
          @edit="setPage('holdings')"
        />
        <BudgetPlanner v-if="holdings" :ma500="data.ma500" :key="overview.day" :market="overview"
          :rows="rows" :portfolio="holdings" @select="choose" />
        <button class="study-link" @click="setPage('research')">
          <b>组合研究</b>
          <span v-if="observation">{{ observation.day.slice(5) }} · {{ observation.regime }}</span>
          <span>分时 · 回测 ›</span>
        </button>
        <FundList :rows="rows" :code="chosen.fund.code" @select="choose" />
      </aside>
      <div id="fund-detail" ref="detail" tabindex="-1">
        <FundDetail
          :row="chosen"
          :ma500="data.ma500"
          :evidence="data.review?.evidence?.[chosen.fund.code]"
          :market="overview"
          :expired="expired(chosen.fund)"
          @edit="setPage('holdings')"
        />
      </div>
    </div>

    <p v-else-if="!error" class="wait">正在读取五只基金的最新净值与持仓建议…</p>
    <footer>
      <span v-if="data">行情 {{ (data.pulse?.generated ?? data.generated).slice(0, 16).replace('T', ' ') }} 更新<span v-if="checkedAt && !bookStatus"> · 持仓 {{ checkedAt }} 核对</span></span>
      <a href="https://github.com/Caiyingao/fund-quant">FundQuant · xalpha {{ data?.engine }} · experimental ↗</a>
    </footer>
  </main>

  <dialog ref="guide">
    <button class="icon close" aria-label="关闭" @click="guide?.close()"><X :size="18" /></button>
    <h2>今日买卖规则说明</h2>
    <p>优先显示发布时的持仓快照。收到有效估算、进入编辑页或下拉刷新时，核对 GitHub 最新持仓。市值按确认份额和最新正式净值计算，盘中估算单独展示。随机定投或减仓后在「持仓编辑」登记，确认份额后入账。下拉刷新可同步持仓和已发布的行情，不会触发重新计算。</p>

    <h3>一、三态滞回风控（绝不带亏卖出 + 利润保护）</h3>
    <ol>
      <li><strong>LOSS 亏损解套期（扣费净收益 &lt; 0%）：</strong>绝不卖出。仅当净值连站 MA20 ≥ 3 日 <strong>且</strong> MA20 五日斜率向上 <strong>且</strong> 偏离 ≤ 2σ20 时触发<strong>企稳可补仓</strong>（现金池 10%，高波动减半）；MA20 &gt; MA60 且连站 5 日触发<strong>趋势转强 · 积极补仓</strong>（20%）。每轮站上周期最多补 1+1 次，单日合计 ≤ 30% 现金池，按 20 日相对强弱排序。</li>
      <li><strong>PENDING 回本观察期（0% ≤ 扣费净收益 &lt; +10%）：</strong>不卖也不折腾，防回本线附近来回抖动或扣费倒亏。</li>
      <li><strong>ARMED 利润保护期（扣费净收益 ≥ +10% 永久武装，校准不清零）：</strong>所有卖出强制要求<strong>扣费净利润 ≥ +3% 成本</strong>且跳过未满 7 天（1.5% 档）份额——净利回落至 +3%~+6% 且破 MA20 → <strong>盈利保本清仓</strong>；峰值利润 ≥ 20% 成本且回吐至一半 → <strong>止盈一半</strong>；MA20 ≤ MA60 连续 2 日 → <strong>趋势转弱落袋清仓</strong>。</li>
    </ol>

    <h3>二、盘中前十大重仓（含港股）+ ETF 融合估算与 40 日验证</h3>
    <p>计划按北京时间 09:45、10:30、11:15、13:10、13:47、14:45 采样，实际时间看各基金标记。15:15 尝试核对参考 ETF 收盘行情。2 只指数基金用单跟踪 ETF 60 日岭回归；3 只主动混合基金自动拉取最新季报前十大重仓股（含广发持有的港股）与 7 只科技宽基 ETF 做指数衰减加权融合回归。同时监测近 15 日与前期残差，识别疑似调仓漂移。</p>
    <p>采用<strong>近 40 个交易日</strong>逐日样本外验证（同时监控近 20 日防近期失真），取误差第 90 百分位作为扰动带。当估算涨跌在误差带上下扰动会翻转结论时，显示<strong>临界核对</strong>，可直接对照页面算出的「今日企稳/转强临界线」判断。</p>

    <h3>三、MA100 / MA250 长期位置参考</h3>
    <p>参考支付宝均线定投思路，额外展示 100 日线与 250 日线（年线）偏离度用于判断大位置高低，但主买卖开关仍由 20/60 均线控制，避免高波动 C 类基金在长均线滞后下承受过大回撤。</p>
  </dialog>
</template>

<style scoped>
.study-link { display: flex; width: 100%; align-items: center; gap: 8px; padding: 12px 14px; background: #ecf6ef; font-size: 13px; }
.study-link span { font-size: 12px; color: var(--soft); }
.study-link span:last-child { margin-left: auto; color: var(--teal); font-weight: 600; }
:global(html) { overscroll-behavior-y: none; }
.pull-notice {
  position: fixed;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 16px;
  color: #fff;
  background: #105448;
  box-shadow: 0 4px 14px #123b3026;
  border-radius: 24px;
  font-size: 13px;
  white-space: nowrap;
  pointer-events: none;
}
.pull-notice .ready { transform: rotate(180deg); }
.sync-note { margin: 7px 2px; font-size: 12px; line-height: 1.5; color: var(--soft); }
.sync-note.warning { background: #fff4df; color: #80511a; padding: 9px 12px; border-radius: 10px; }
</style>
