<script setup lang="ts">
import rules from './params.json' with { type: 'json' }
import { ruleGuide } from './ruleText'
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue'
import {
  ArrowDown,
  ArrowLeft,
  BarChart3,
  BookOpen,
  Calculator,
  LayoutDashboard,
  RefreshCw,
  SlidersHorizontal,
  Wallet,
  X,
} from '@lucide/vue'
import { priceZone } from './zones'
import { useReport } from './report'
import { usePortfolio, VERIFY_MS } from './portfolio'
import { buildAllDecisions, market, shortNames } from './conditions'
import BudgetPlanner from './BudgetPlanner.vue'
import PulsePanel from './PulsePanel.vue'
import FundList from './FundList.vue'
import FundDetail from './FundDetail.vue'
import HoldingsPage from './HoldingsPage.vue'
import { observe } from './portfolioRisk'

const updateNeeded = shallowRef(false)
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
const bands = computed(() => Object.fromEntries(rows.value.map(row =>
  [row.fund.code, priceZone(row, data.value?.review?.arena)])))
const chosen = computed(() => rows.value.find(row => row.fund.code === current.value?.code) ?? rows.value[0])
const guide = useTemplateRef<HTMLDialogElement>('guide')
const detail = useTemplateRef<HTMLElement>('detail')
const sheetScroller = useTemplateRef<HTMLElement>('sheetScroller')

type Page = 'dashboard' | 'planner' | 'research' | 'holdings'
const route = (): Page => {
  const h = window.location.hash
  if (h === '#holdings') return 'holdings'
  if (h === '#research') return 'research'
  if (h === '#planner') return 'planner'
  return 'dashboard'
}
const page = shallowRef<Page>(route())
const isMobile = shallowRef(typeof window !== 'undefined' ? window.matchMedia('(max-width: 960px)').matches : false)
const detailSheetOpen = shallowRef(false)
const sheetVisible = computed(() => isMobile.value && detailSheetOpen.value && !!data.value && !!chosen.value)
const backButton = useTemplateRef<HTMLButtonElement>('backButton')
let opener: HTMLElement | null = null

const pageLabels: Record<Page, string> = {
  dashboard: '今日决策',
  planner: '加仓试算',
  research: '组合研究',
  holdings: '持仓记账',
}

const activeSignalCount = computed(() =>
  rows.value.filter(r => !r.guide && (r.verdict === 'buy' || r.verdict === 'sell')).length,
)

const observation = computed(() => {
  const report = data.value
  const book = holdings.value
  if (!report || !book || error.value) return null
  const amounts = report.funds.map(f => book.funds[f.code].lots.reduce((s, l) => s + l.shares, 0) * f.series.at(-1)![1])
  return observe(report.funds, report.pulse?.funds ?? [], amounts)
})

function syncMedia(e?: MediaQueryListEvent) {
  isMobile.value = e ? e.matches : window.matchMedia('(max-width: 960px)').matches
  if (!isMobile.value && detailSheetOpen.value) {
    detailSheetOpen.value = false
    opener = null
    if (history.state?.fundSheet) {
      history.replaceState(null, '', window.location.pathname + window.location.search + window.location.hash)
    }
  }
}

watch(sheetVisible, (visible, wasVisible) => {
  document.documentElement.classList.toggle('sheet-lock', visible)
  if (visible) {
    nextTick(() => backButton.value?.focus({ preventScroll: true }))
  } else if (wasVisible) {
    const target = opener
    opener = null
    if (target?.isConnected) {
      nextTick(() => target.focus({ preventScroll: true }))
    }
  }
})

function setPage(target: Page) {
  detailSheetOpen.value = false
  page.value = target
  const nextHash = target === 'dashboard' ? '' : '#' + target
  if (window.location.hash !== nextHash || history.state?.fundSheet) {
    history.replaceState(null, '', nextHash || window.location.pathname + window.location.search)
  }
  window.scrollTo({ top: 0 })
}

function onHashChange() {
  page.value = route()
  if (history.state?.fundSheet && isMobile.value && ['dashboard', 'planner'].includes(page.value)) {
    select(history.state.fundSheet)
    detailSheetOpen.value = true
  } else {
    detailSheetOpen.value = false
  }
}


function closeDetailSheet() {
  if (!detailSheetOpen.value) return
  detailSheetOpen.value = false
  if (history.state?.fundSheet) {
    history.back()
  }
}

function choose(code: string) {
  select(code)
  if (isMobile.value) {
    if (!detailSheetOpen.value) {
      detailSheetOpen.value = true
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
      history.pushState({ fundSheet: code }, '')
    } else {
      history.replaceState({ fundSheet: code }, '')
    }
    sheetScroller.value?.scrollTo({ top: 0, behavior: 'smooth' })
  } else {
    if (page.value !== 'dashboard') {
      setPage('dashboard')
    }
    nextTick(() => {
      detail.value?.focus({ preventScroll: true })
      if ((detail.value?.getBoundingClientRect().top ?? 0) < 0) detail.value?.scrollIntoView()
    })
  }
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape' && detailSheetOpen.value) {
    closeDetailSheet()
  }
}

const pullThreshold = 76
const pullDistance = shallowRef(0)
const refreshMessage = shallowRef('')
let touchOrigin: Touch | undefined
let hideMessage: number | undefined
let mediaQuery: MediaQueryList | undefined

function cancelPull() {
  touchOrigin = undefined
  pullDistance.value = 0
  window.removeEventListener('touchmove', movePull)
}

function startPull(event: TouchEvent) {
  cancelPull()
  if (detailSheetOpen.value || loading.value || reading.value || saving.value || window.scrollY > 0 || event.touches.length !== 1) return
  if (event.target instanceof Element && event.target.closest('input, textarea, select, dialog, canvas, .mobile-sheet, [contenteditable]')) return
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
  refreshMessage.value = '正在同步最新估值…'
  const previousVersion = version.value
  const [message] = await Promise.all([refresh(true), sync(true)])
  refreshMessage.value = error.value ? '报告刷新失败' : readError.value ? '已读取报告，持仓未核实'
    : previousVersion !== version.value ? '持仓已同步' : message || '报告已更新'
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
  if (history.state?.fundSheet) onHashChange()
  mediaQuery = window.matchMedia('(max-width: 960px)')
  syncMedia()
  mediaQuery.addEventListener('change', syncMedia)
  window.addEventListener('vite:preloadError', chunkFailed)
  checkTimer = window.setInterval(checkBook, 15_000)
  document.addEventListener('visibilitychange', checkBook)
  window.addEventListener('hashchange', onHashChange)
  window.addEventListener('popstate', onHashChange)
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('touchstart', startPull, { passive: true })
  window.addEventListener('touchend', endPull)
  window.addEventListener('touchcancel', cancelPull)
})

onUnmounted(() => {
  cancelPull()
  document.documentElement.classList.remove('sheet-lock')
  mediaQuery?.removeEventListener('change', syncMedia)
  window.removeEventListener('vite:preloadError', chunkFailed)
  window.clearInterval(checkTimer)
  document.removeEventListener('visibilitychange', checkBook)
  clearTimeout(hideMessage)
  window.removeEventListener('hashchange', onHashChange)
  window.removeEventListener('popstate', onHashChange)
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('touchstart', startPull)
  window.removeEventListener('touchend', endPull)
  window.removeEventListener('touchcancel', cancelPull)
})
</script>

<template>
  <header :inert="sheetVisible" id="home" class="app-header">
    <div class="bar wrap">
      <button class="brand" type="button" aria-label="FundQuant 首页" @click="setPage('dashboard')">
        <span class="brand-logo" aria-hidden="true">
          <svg viewBox="0 0 34 34" width="34" height="34">
            <rect width="34" height="34" rx="10" fill="#083d33" />
            <path d="M8 23V12L16 7H26L13 15V20Z" fill="#b7f29d" />
            <path d="M16 17L26 11V17L16 23Z" fill="white" />
            <path d="M8 26L13 23V28H8Z" fill="#7be0c3" />
          </svg>
        </span>
        <span class="brand-copy">
          <span class="brand-name">FundQuant</span>
          <span class="brand-sub">
            <i class="live-dot" :class="{ on: overview.live.length > 0 }" aria-hidden="true" />
            {{ pageLabels[page] }} · {{ overview.status }}
          </span>
        </span>
      </button>

      <nav class="nav-tabs" aria-label="桌面端页面切换">
        <button type="button" :class="{ active: page === 'dashboard' }" @click="setPage('dashboard')">
          <LayoutDashboard :size="15" />今日决策
        </button>
        <button type="button" :class="{ active: page === 'planner' }" @click="setPage('planner')">
          <Calculator :size="15" />加仓试算
        </button>
        <button type="button" :class="{ active: page === 'research' }" @click="setPage('research')">
          <BarChart3 :size="15" />组合研究
        </button>
        <button type="button" :class="{ active: page === 'holdings' }" @click="setPage('holdings')">
          <Wallet :size="15" />持仓记账
          <i v-if="holdings && !bookStatus" class="nav-dot" aria-hidden="true" />
        </button>
      </nav>

      <div class="bar-actions">
        <button class="manual" type="button" title="买卖规则说明" aria-label="买卖规则说明" @click="guide?.showModal()">
          <BookOpen :size="16" /><span class="manual-text">规则说明</span>
        </button>
        <button class="icon" type="button" title="刷新行情与持仓" aria-label="刷新行情与持仓" :disabled="loading || reading || saving" @click="refreshReport">
          <RefreshCw :size="16" :class="{ spin: loading || reading }" />
        </button>
      </div>
    </div>
  </header>

  <div role="status" aria-live="polite">
    <div v-if="pullDistance || refreshMessage" class="pull-notice"
      :style="{ top: (pullDistance ? Math.min(70, pullDistance * 0.8) : 64) + 'px' }">
      <template v-if="pullDistance">
        <ArrowDown :size="16" :class="{ ready: pullDistance >= pullThreshold }" />
        {{ pullDistance >= pullThreshold ? '松开立即同步' : '下拉刷新估值' }}
      </template>
      <template v-else>
        <RefreshCw v-if="loading || reading" :size="15" class="spin" />
        {{ refreshMessage }}
      </template>
    </div>
  </div>

  <main :inert="sheetVisible" class="wrap app-main">
    <p v-if="updateNeeded && page !== 'holdings'" role="alert" class="status-banner warning">
      <span>发现新版本资源，请重新加载页面。</span>
      <button type="button" class="banner-action" @click="reloadPage">立即刷新</button>
    </p>
    <p v-if="error" role="alert" class="alert">刷新失败，已暂停盘中信号。当前数据仅供复盘参考，请稍后重试。</p>

    <p v-if="readError" role="alert" class="status-banner warning">{{ readError }}</p>
    <p v-else-if="reading && data" role="status" class="status-pill">正在同步 GitHub 最新持仓…</p>
    <p v-if="data && bookStatus && !reading && page !== 'holdings'" class="status-pill">
      {{ holdings === remote ? '上次核对持仓 · ' + checkedAt : '持仓快照 · ' + data.generated.slice(5, 16).replace('T', ' ') }}{{ readError ? '' : isMobile ? ' · 下拉同步' : ' · 点击刷新同步' }}
    </p>

    <!-- Tab 4: Holdings & Bookkeeping -->
    <HoldingsPage
      v-if="data && holdings && page === 'holdings'"
      :funds="data.funds"
      :initial-code="chosen?.fund.code"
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

    <!-- Research -->
    <ResearchPage
      v-else-if="page === 'research'"
      :mobile="isMobile"
      :observation="observation"
      :rows="rows"
      :portfolio="holdings"
      :market="overview"
      :pulse="data?.pulse"
      :ma500="data?.ma500"
      :review="data?.review"
      :funds="data?.funds ?? []"
    />

    <!-- Tab 2: Dedicated Budget & Stress Simulator -->
    <section v-else-if="data && holdings && page === 'planner'" class="planner-screen view-enter" aria-label="今日加仓试算专页">
      <div class="screen-intro">
        <div>
          <span class="screen-kicker">仅供试算，不会修改账本</span>
          <h1 class="screen-title">今天想加多少钱？</h1>
        </div>
        <button type="button" class="ghost-pill" @click="setPage('holdings')">
          <SlidersHorizontal :size="13" />编辑现金池
        </button>
      </div>
      <BudgetPlanner
        :ma500="data.ma500"
        :key="'screen-' + overview.day"
        :market="overview"
        :rows="rows"
        :portfolio="holdings"
        standalone
        @select="choose"
      />
    </section>

    <!-- Tab 1: Home Decision Feed (Mobile App Cards / Desktop 2-Column) -->
    <div v-else-if="data && chosen" class="layout view-enter">
      <aside class="left-stack">
        <PulsePanel
          :bands="bands"
          :pulse="data.pulse"
          :cached-navs="data.cachedNavs"
          :rows="rows"
          :market="overview"
          :cash-pool="holdings?.cashPool ?? 0"
          @edit="setPage('holdings')"
        />

        <!-- Desktop Inline Budget Planner -->
        <div v-if="holdings && !isMobile" class="desktop-only-card">
          <BudgetPlanner
            :ma500="data.ma500"
            :key="'inline-' + overview.day"
            :market="overview"
            :rows="rows"
            :portfolio="holdings"
            @select="choose"
          />
        </div>

        <FundList :bands="bands" :rows="rows" :code="chosen.fund.code" @select="choose" />
      </aside>

      <!-- Desktop Inline Detail Column -->
      <div v-if="!isMobile" id="fund-detail" ref="detail" tabindex="-1">
        <FundDetail
          :row="chosen"
          :zone="bands[chosen.fund.code]"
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
      <span v-if="data">
        行情 {{ (data.pulse?.generated ?? data.generated).slice(0, 16).replace('T', ' ') }} 更新<span v-if="checkedAt && !bookStatus"> · 持仓 {{ checkedAt }} 核对</span>
      </span>
      <a href="https://github.com/Caiyingao/fund-quant">FundQuant · xalpha {{ data?.engine }} · experimental ↗</a>
    </footer>
  </main>

  <!-- Mobile Native Slide-Over Fund Detail Sheet -->
  <Transition name="sheet-slide">
    <div
      v-if="isMobile && detailSheetOpen && data && chosen"
      id="fund-detail" class="mobile-sheet"
      role="dialog"
      aria-modal="true"
      :aria-label="chosen.name + ' 详情'"
    >
      <div class="sheet-topbar">
        <button type="button" ref="backButton" class="sheet-back" @click="closeDetailSheet">
          <ArrowLeft :size="18" />
          <span>返回</span>
        </button>
        <div class="sheet-title">
          <strong>{{ shortNames[chosen.fund.code] }}</strong>
          <small>{{ chosen.fund.code }}</small>
        </div>
        <button type="button" class="sheet-edit" @click="setPage('holdings')">
          <SlidersHorizontal :size="14" />记账
        </button>
      </div>

      <!-- 1-Tap 5-Fund Switcher inside Mobile Sheet -->
      <div class="sheet-switcher" role="group" aria-label="快速切换五只基金">
        <button
          v-for="r in rows"
          :key="r.fund.code"
          type="button"
          class="sw-pill"
          :aria-pressed="r.fund.code === chosen.fund.code"
          :class="{ active: r.fund.code === chosen.fund.code }"
          @click="choose(r.fund.code)"
        >
          <i class="sw-dot" :class="r.guide ? 'dot-hold' : 'dot-' + r.verdict" aria-hidden="true" />
          <span>{{ shortNames[r.fund.code].slice(0, 2) }}</span>
        </button>
      </div>

      <div ref="sheetScroller" class="sheet-body">
        <FundDetail
          :row="chosen"
          :zone="bands[chosen.fund.code]"
          :ma500="data.ma500"
          :evidence="data.review?.evidence?.[chosen.fund.code]"
          :market="overview"
          :expired="expired(chosen.fund)"
          in-sheet
          @edit="setPage('holdings')"
        />
      </div>
    </div>
  </Transition>

  <!-- Mobile Fixed Frosted Bottom Tab Bar (Thumb Zone) -->
  <nav :inert="sheetVisible" class="app-tabbar" aria-label="主导航栏">
    <button
      type="button"
      class="tab-item"
      :class="{ active: page === 'dashboard' }"
      :aria-current="page === 'dashboard' ? 'page' : undefined"
      @click="setPage('dashboard')"
    >
      <span class="tab-icon">
        <LayoutDashboard :size="20" />
        <em v-if="activeSignalCount > 0" class="tab-badge">{{ activeSignalCount }}</em>
      </span>
      <span class="tab-label">今日决策</span>
    </button>

    <button
      type="button"
      class="tab-item"
      :class="{ active: page === 'planner' }"
      :aria-current="page === 'planner' ? 'page' : undefined"
      @click="setPage('planner')"
    >
      <span class="tab-icon"><Calculator :size="20" /></span>
      <span class="tab-label">加仓试算</span>
    </button>

    <button
      type="button"
      class="tab-item"
      :class="{ active: page === 'research' }"
      :aria-current="page === 'research' ? 'page' : undefined"
      @click="setPage('research')"
    >
      <span class="tab-icon"><BarChart3 :size="20" /></span>
      <span class="tab-label">组合研究</span>
    </button>

    <button
      type="button"
      class="tab-item"
      :class="{ active: page === 'holdings' }"
      :aria-current="page === 'holdings' ? 'page' : undefined"
      @click="setPage('holdings')"
    >
      <span class="tab-icon">
        <Wallet :size="20" />
        <i v-if="holdings && !bookStatus" class="tab-dot" aria-hidden="true" />
      </span>
      <span class="tab-label">持仓记账</span>
    </button>
  </nav>

  <dialog ref="guide" aria-labelledby="guide-title">
    <div class="dialog-bar">
      <h2 id="guide-title">今日买卖规则说明</h2>
      <button class="icon" type="button" aria-label="关闭" @click="guide?.close()"><X :size="18" /></button>
    </div>
    <p>优先显示发布时的持仓快照。收到有效估算、进入编辑页或下拉刷新时，核对 GitHub 最新持仓。市值按确认份额和最新正式净值计算，盘中估算单独展示。随机定投或减仓后在「持仓记账」登记，确认份额后入账。下拉可同步持仓和云端行情。交易时段会尝试用最新报价在本机重算，结果仅在本机展示。</p>

    <h3>一、三态滞回风控（绝不带亏卖出 + 利润保护）</h3>
    <ol>
      <li v-for="rule in ruleGuide" :key="rule.title"><strong>{{ rule.title }}</strong> · {{ rule.text }}</li>
    </ol>

    <h3>二、盘中前十大重仓（含港股）+ ETF 融合估算与 40 日验证</h3>
    <p>计划按北京时间 09:45、10:30、11:15、13:10、13:47、14:45 采样，实际时间看各基金标记。15:15 尝试核对参考 ETF 收盘行情。2 只指数基金用单跟踪 ETF 60 日岭回归；3 只主动混合基金自动拉取最新季报前十大重仓股（含广发持有的港股）与 7 只科技宽基 ETF 做指数衰减加权融合回归。同时监测近 15 日与前期残差，识别疑似调仓漂移。</p>
    <p>采用<strong>近 40 个交易日</strong>逐日样本外验证（同时监控近 20 日防近期失真），取误差第 90 百分位作为扰动带。当估算涨跌在误差带上下扰动会翻转结论时，显示<strong>临界核对</strong>，可直接对照页面算出的「今日企稳/转强临界线」判断。</p>

    <h3>三、MA100 / MA250 长期位置参考</h3>
    <p>参考支付宝均线定投思路，额外展示 100 日线与 250 日线（年线）偏离度用于判断大位置高低，但主买卖开关仍由 {{ rules.maFast }}/{{ rules.maSlow }} 均线控制，避免高波动 C 类基金在长均线滞后下承受过大回撤。</p>
  </dialog>
</template>

<style scoped>
:global(html) {
  overscroll-behavior-y: none;
}

.pull-notice {
  position: fixed;
  left: 50%;
  transform: translateX(-50%);
  z-index: 75;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 18px;
  color: #fff;
  background: var(--brand-dark);
  box-shadow: 0 8px 22px rgba(7, 56, 47, 0.28);
  border-radius: 999px;
  font-size: 13px;
  font-weight: 580;
  white-space: nowrap;
  pointer-events: none;
}

.pull-notice .ready {
  transform: rotate(180deg);
}

.status-pill {
  margin: 10px 2px 4px;
  font-size: 12px;
  color: var(--soft);
  display: flex;
  align-items: center;
  gap: 6px;
}

.status-banner {
  margin: 10px 0 4px;
  padding: 10px 14px;
  border-radius: 13px;
  font-size: 12.5px;
  line-height: 1.5;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.status-banner.warning {
  background: var(--warn-bg);
  border: 1px solid var(--warn-border);
  color: #92400e;
}

.banner-action {
  padding: 5px 11px;
  border-radius: 999px;
  background: #92400e;
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

/* Dedicated Planner Screen */
.planner-screen {
  max-width: 720px;
  margin: 14px auto 0;
  display: grid;
  gap: 12px;
}

.screen-intro {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 10px;
  padding: 2px 4px;
}

.screen-kicker {
  display: block;
  font-size: 11.5px;
  font-weight: 560;
  color: var(--soft);
}

.screen-title {
  font-size: 20px;
  font-weight: 740;
  letter-spacing: -0.02em;
  margin-top: 2px;
}

.ghost-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 7px 12px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--line);
  font-size: 12.5px;
  font-weight: 620;
  color: var(--brand);
  box-shadow: var(--shadow-card);
  white-space: nowrap;
}

/* Mobile Fixed Bottom Tab Bar */
.app-tabbar {
  display: none;
}

/* Mobile Slide-Over Fund Detail Sheet */
.mobile-sheet {
  position: fixed;
  inset: 0;
  z-index: 65;
  background: var(--bg-app);
  display: flex;
  flex-direction: column;
  overscroll-behavior: contain;
}

.sheet-topbar {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr) 76px;
  align-items: center;
  height: calc(54px + env(safe-area-inset-top));
  padding: env(safe-area-inset-top) 12px 0;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(18px) saturate(180%);
  -webkit-backdrop-filter: blur(18px) saturate(180%);
  border-bottom: 1px solid var(--line);
  flex-shrink: 0;
}

.sheet-back {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-height: 40px;
  font-size: 14px;
  font-weight: 620;
  color: var(--brand);
}

.sheet-title {
  text-align: center;
  min-width: 0;
}

.sheet-title strong {
  display: block;
  font-size: 15px;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sheet-title small {
  display: block;
  font-family: var(--font-num);
  font-size: 11px;
  color: var(--soft);
}

.sheet-edit {
  justify-self: end;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 6px 11px;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand);
  font-size: 12.5px;
  font-weight: 650;
}

.sheet-switcher {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
  padding: 8px 12px;
  background: var(--surface);
  border-bottom: 1px solid var(--line);
  flex-shrink: 0;
}

.sw-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 34px;
  border-radius: 999px;
  background: var(--surface-subtle);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--soft);
}

.sw-pill.active {
  background: var(--brand-dark);
  color: #fff;
  font-weight: 680;
  box-shadow: 0 3px 10px rgba(7, 56, 47, 0.2);
}

.sw-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
.dot-buy { background: var(--up); }
.dot-sell { background: var(--down); }
.dot-pending { background: var(--warn); }
.dot-hold { background: #94a3b8; }
.sw-pill.active .dot-hold { background: #9ef0d0; }

.sheet-body {
  flex: 1;
  overflow-y: auto;
  padding: 12px 10px calc(24px + env(safe-area-inset-bottom));
  -webkit-overflow-scrolling: touch;
}

.sheet-slide-enter-active,
.sheet-slide-leave-active {
  transition: transform 0.26s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease;
}
.sheet-slide-enter-from,
.sheet-slide-leave-to {
  transform: translateX(100%);
  opacity: 0.92;
}

@media (max-width: 960px) {
  .app-tabbar {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 50;
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    padding: 6px 8px calc(6px + env(safe-area-inset-bottom));
    background: rgba(255, 255, 255, 0.9);
    backdrop-filter: blur(20px) saturate(180%);
    -webkit-backdrop-filter: blur(20px) saturate(180%);
    border-top: 1px solid rgba(220, 229, 235, 0.9);
    box-shadow: 0 -6px 24px rgba(15, 31, 28, 0.06);
  }

  .tab-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    min-height: 50px;
    border-radius: 14px;
    color: var(--soft);
  }

  .tab-icon {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 28px;
    border-radius: 999px;
    transition: background-color 0.2s ease, color 0.2s ease;
  }

  .tab-label {
    font-size: 11px;
    font-weight: 580;
    letter-spacing: -0.01em;
  }

  .tab-item.active {
    color: var(--brand);
  }

  .tab-item.active .tab-icon {
    background: var(--brand-soft);
    color: var(--brand);
  }

  .tab-item.active .tab-label {
    font-weight: 700;
  }

  .tab-badge {
    position: absolute;
    top: -2px;
    right: 4px;
    min-width: 15px;
    height: 15px;
    padding: 0 4px;
    border-radius: 999px;
    background: var(--up);
    color: #fff;
    font-style: normal;
    font-size: 10px;
    font-weight: 700;
    line-height: 15px;
    text-align: center;
  }

  .tab-dot {
    position: absolute;
    top: 2px;
    right: 9px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #10b981;
  }
}

</style>
