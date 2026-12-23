<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import {
  ArrowLeft,
  Check,
  CloudUpload,
  Copy,
  ExternalLink,
  KeyRound,
  Minus,
  Plus,
  RefreshCw,
} from '@lucide/vue'
import { last, money, pct, price, signedMoney, type Fund, type HoldingLot, type PoolDraw } from './report'
import type { DecisionRow } from './conditions'
import {
  buildHoldingsPayload,
  calibrateLots,
  GITHUB_ACTIONS_URL,
  GITHUB_EDIT_URL,
  GITHUB_TOKEN_CREATE_URL,
  resolveUserHolding,
  type CommitResult,
  type HoldingsFile,
  type HoldingsFileEntry,
  type SyncState,
} from './portfolio'

const props = defineProps<{
  funds: Fund[]
  rows: DecisionRow[]
  defaultCashPool: number
  defaultPoolDraws: PoolDraw[]
  token: string
  hasToken: boolean
  remoteHoldings: HoldingsFile | null
  syncing: boolean
  syncState: SyncState
  syncMessage: string
  syncError: string
  lastCommit: CommitResult | null
}>()

const emit = defineEmits<{
  back: []
  refreshReport: []
  setToken: [token: string]
  fetchRemote: []
  commit: [payload: HoldingsFile, message: string]
}>()

interface FundDraft {
  amount: string
  returnPct: string
  profit: string
  extraCash: string
  quickAmount: string
  quickType: 'buy' | 'sell'
  quickNav: string
}

const drafts = reactive<Record<string, FundDraft>>({})
const cashPoolInput = ref('0')
const tokenInput = ref(props.token)
const copied = ref(false)
const toast = ref('')

function showToast(msg: string) {
  toast.value = msg
  window.setTimeout(() => {
    if (toast.value === msg) toast.value = ''
  }, 3200)
}

function syncDrafts() {
  const pool = props.remoteHoldings?.cashPool ?? props.defaultCashPool ?? 0
  cashPoolInput.value = pool > 0 ? pool.toFixed(2) : '0'
  for (const f of props.funds) {
    const h = resolveUserHolding(f, props.remoteHoldings)
    const nav = last(f)[1]
    const prev = drafts[f.code]
    drafts[f.code] = {
      amount: h.amount > 0 ? h.amount.toFixed(2) : '0',
      returnPct: h.returnPct !== null ? h.returnPct.toFixed(2) : '0',
      profit: h.shares > 0 ? h.profit.toFixed(2) : '0',
      extraCash: h.extraCash > 0 ? h.extraCash.toFixed(2) : '0',
      quickAmount: prev?.quickAmount ?? '',
      quickType: prev?.quickType ?? 'buy',
      quickNav: nav.toFixed(4),
    }
  }
}

watch(() => [props.funds, props.remoteHoldings, props.defaultCashPool], syncDrafts, { immediate: true, deep: true })
watch(() => props.token, v => { tokenInput.value = v })

onMounted(() => {
  if (props.hasToken && !props.remoteHoldings) {
    emit('fetchRemote')
  }
})

const totals = computed(() => {
  const amount = props.rows.reduce((s, r) => s + r.holding.amount, 0)
  const cost = props.rows.reduce((s, r) => s + r.holding.cost, 0)
  const profit = amount - cost
  const ret = cost > 0 ? (amount / cost - 1) * 100 : null
  const pool = Math.max(0, Number(cashPoolInput.value) || 0)
  return { amount, cost, profit, ret, pool }
})

function onAmountOrRetChange(code: string) {
  const d = drafts[code]
  if (!d) return
  const amount = Math.max(0, Number(d.amount) || 0)
  const ret = Number(d.returnPct)
  if (amount <= 0) {
    d.profit = '0'
    return
  }
  if (Number.isFinite(ret) && 1 + ret / 100 > 0.01) {
    const cost = amount / (1 + ret / 100)
    d.profit = (amount - cost).toFixed(2)
  }
}

function onProfitChange(code: string) {
  const d = drafts[code]
  if (!d) return
  const amount = Math.max(0, Number(d.amount) || 0)
  const profit = Number(d.profit)
  if (amount <= 0 || !Number.isFinite(profit)) {
    d.returnPct = '0'
    return
  }
  const cost = amount - profit
  if (cost > 0.01) {
    d.returnPct = ((amount / cost - 1) * 100).toFixed(2)
  }
}

function getConfirmDate(fund: Fund): string {
  const cn = new Date(Date.now() + 8 * 3600000).toISOString()
  const clock = cn.slice(11, 16)
  // P1-2: orders before 15:00 confirm at T+1 (nextConfirmDay); at/after 15:00 confirm at T+2 (after15ConfirmDay)
  if (clock >= '15:00' && fund.after15ConfirmDay) return fund.after15ConfirmDay
  return fund.nextConfirmDay ?? fund.forDay
}

function getTodayBeijing(): string {
  return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
}

function collectEntries(): Record<string, HoldingsFileEntry> {
  const entries: Record<string, HoldingsFileEntry> = {}
  for (const f of props.funds) {
    const d = drafts[f.code]
    const cur = resolveUserHolding(f, props.remoteHoldings)
    const nav = last(f)[1]
    const amount = Math.max(0, Number(d?.amount) || 0)
    const profit = Number(d?.profit)
    const ret = Number(d?.returnPct)
    let cost = 0
    let returnPct = 0
    if (amount > 0) {
      if (Number.isFinite(profit) && amount - profit > 0.01) {
        cost = amount - profit
        returnPct = (amount / cost - 1) * 100
      } else if (Number.isFinite(ret) && 1 + ret / 100 > 0.01) {
        cost = amount / (1 + ret / 100)
        returnPct = ret
      } else {
        cost = amount
      }
    }
    const targetShares = amount > 0 ? Math.round((amount / nav) * 100) / 100 : 0
    // P1-3: conservative confirmDate for any newly added shares found during Alipay calibration
    const nextLots = calibrateLots(cur.lots, getConfirmDate(f), targetShares, cost)
    entries[f.code] = {
      amount: Math.round(amount * 100) / 100,
      returnPct: Math.round(returnPct * 100) / 100,
      extraCash: Math.max(0, Math.round((Number(d?.extraCash) || 0) * 100) / 100),
      armed: amount > 0 ? cur.armed : false,
      peakProfit: amount > 0 ? cur.peakProfit : 0,
      halfDone: amount > 0 ? cur.halfDone : false,
      episode: cur.episode,
      lots: nextLots,
    }
  }
  return entries
}

function submitCalibration(fund?: Fund) {
  const pool = Math.max(0, Number(cashPoolInput.value) || 0)
  const draws = props.remoteHoldings?.poolDraws ?? props.defaultPoolDraws ?? []
  const payload = buildHoldingsPayload(props.funds, collectEntries(), pool, draws)
  const msg = fund
    ? `Update ${fund.code} holding in backend/holdings.json`
    : 'Update holdings and cashPool in backend/holdings.json'
  emit('commit', payload, msg)
}

function submitQuick(fund: Fund) {
  const d = drafts[fund.code]
  if (!d) return
  const tradeAmt = Number(d.quickAmount)
  const tradeNav = Number(d.quickNav)
  if (!Number.isFinite(tradeAmt) || tradeAmt <= 0) {
    showToast('请输入大于 0 的随机定投或减仓金额')
    return
  }
  const latestNav = last(fund)[1]
  const execNav = Number.isFinite(tradeNav) && tradeNav > 0 ? tradeNav : latestNav
  const cur = resolveUserHolding(fund, props.remoteHoldings)
  const curRow = rowMap.value[fund.code]
  let pool = Math.max(0, Number(cashPoolInput.value) || 0)
  const draws: PoolDraw[] = [...(props.remoteHoldings?.poolDraws ?? props.defaultPoolDraws ?? [])]
  let nextLots: HoldingLot[] = cur.lots.map(l => ({ ...l }))
  let nextEpisode = { ...cur.episode }
  let nextArmed = cur.armed
  let nextPeak = cur.peakProfit
  let nextHalf = cur.halfDone
  const todayCn = getTodayBeijing()

  if (d.quickType === 'buy') {
    const addShares = Math.round((tradeAmt / execNav) * 100) / 100
    // P1-2: T+1 confirmation date (or T+2 after 15:00 Beijing time)
    nextLots.push({ confirmDate: getConfirmDate(fund), shares: addShares, cost: Math.round(tradeAmt * 100) / 100 })
    // Re-distribute cost by weighted average across lots so cost accounting stays consistent with Alipay
    const totSh = nextLots.reduce((s, l) => s + l.shares, 0)
    const totC = nextLots.reduce((s, l) => s + l.cost, 0)
    const avg = totSh > 0 ? totC / totSh : 0
    nextLots = nextLots.map(l => ({ ...l, cost: Math.round(l.shares * avg * 100) / 100 }))

    const epId = fund.episodeId ?? 0
    if (nextEpisode.id !== epId) {
      nextEpisode = { id: epId, buys: 0, addDone: false, lastNav: 0, lastBuyDay: '' }
    }
    if (curRow?.dcaTier === 'strong') {
      nextEpisode.addDone = true
    } else {
      nextEpisode.buys += 1
    }
    nextEpisode.lastNav = execNav
    nextEpisode.lastBuyDay = todayCn
    // P1-5: record draw for 20-trading-day 50% rolling cap
    draws.push({ day: todayCn, amount: Math.round(tradeAmt * 100) / 100 })
    if (pool > 0) pool = Math.max(0, Math.round((pool - tradeAmt) * 100) / 100)
  } else {
    if (cur.shares <= 0) {
      showToast('当前为空仓，无法减仓')
      return
    }
    // P0-1: FIFO shares for redemption fee tiers, but allocate remaining cost by weighted average cost (matching Alipay)
    const origShares = cur.lots.reduce((s, l) => s + l.shares, 0)
    const origCost = cur.lots.reduce((s, l) => s + l.cost, 0)
    const avgCost = origShares > 0 ? origCost / origShares : 0
    const sellSharesTarget = Math.min(origShares, Math.round((tradeAmt / execNav) * 100) / 100)
    let remShares = sellSharesTarget
    const kept: HoldingLot[] = []
    for (const lot of nextLots) {
      if (remShares <= 0.005) {
        kept.push({ confirmDate: lot.confirmDate, shares: lot.shares, cost: Math.round(lot.shares * avgCost * 100) / 100 })
        continue
      }
      const take = Math.min(lot.shares, remShares)
      remShares = Math.max(0, remShares - take)
      if (lot.shares - take > 0.005) {
        const remain = Math.round((lot.shares - take) * 100) / 100
        kept.push({
          confirmDate: lot.confirmDate,
          shares: remain,
          cost: Math.round(remain * avgCost * 100) / 100,
        })
      }
    }
    nextLots = kept
    if (!nextLots.length) {
      nextArmed = false
      nextPeak = 0
      nextHalf = false
    } else if (cur.armed && origShares > 0 && sellSharesTarget >= origShares * 0.3) {
      // P2: mark halfDone whenever trimming >= 30% while armed (even during intraday boundary check)
      nextHalf = true
    }
  }

  const totShares = Math.round(nextLots.reduce((s, l) => s + l.shares, 0) * 100) / 100
  const totCost = Math.round(nextLots.reduce((s, l) => s + l.cost, 0) * 100) / 100
  const nextAmount = Math.round(totShares * latestNav * 100) / 100
  const nextRet = totShares > 0 && totCost > 0 ? Math.round((nextAmount / totCost - 1) * 10000) / 100 : 0

  const entries = collectEntries()
  entries[fund.code] = {
    amount: nextAmount,
    returnPct: nextRet,
    extraCash: Math.max(0, Math.round((Number(d.extraCash) || 0) * 100) / 100),
    armed: nextArmed,
    peakProfit: nextPeak,
    halfDone: nextHalf,
    episode: nextEpisode,
    lots: nextLots,
  }
  const actionLabel = d.quickType === 'buy' ? `DCA +${tradeAmt.toFixed(2)}` : `Redeem -${tradeAmt.toFixed(2)}`
  const payload = buildHoldingsPayload(props.funds, entries, pool, draws)
  d.quickAmount = ''
  cashPoolInput.value = pool > 0 ? pool.toFixed(2) : '0'
  emit('commit', payload, `${actionLabel} ${fund.code} in backend/holdings.json`)
}

function clearPosition(fund: Fund) {
  const d = drafts[fund.code]
  if (!d) return
  d.amount = '0'
  d.returnPct = '0'
  d.profit = '0'
  submitCalibration(fund)
}

function saveToken() {
  const cleaned = tokenInput.value.trim()
  if (!cleaned) {
    showToast('请先粘贴 GitHub Token')
    return
  }
  emit('setToken', cleaned)
  emit('fetchRemote')
}

function clearToken() {
  tokenInput.value = ''
  emit('setToken', '')
  showToast('已清除本机 Token')
}

async function copyJson() {
  const pool = Math.max(0, Number(cashPoolInput.value) || 0)
  const draws = props.remoteHoldings?.poolDraws ?? props.defaultPoolDraws ?? []
  const text = JSON.stringify(buildHoldingsPayload(props.funds, collectEntries(), pool, draws), null, 2)
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    showToast('已复制最新 holdings.json')
    window.setTimeout(() => { copied.value = false }, 2200)
  } catch {
    showToast('复制失败，请手动复制')
  }
}

const rowMap = computed(() => Object.fromEntries(props.rows.map(r => [r.fund.code, r])))
</script>

<template>
  <section class="editor-page" aria-label="持仓编辑并直连 GitHub 更新 holdings.json">
    <div class="editor-hero panel">
      <div class="hero-top">
        <button class="back-btn" @click="$emit('back')">
          <ArrowLeft :size="15" />返回今日决策
        </button>
        <span class="sync-pill" :class="{ custom: syncState === 'connected', err: syncState === 'error' }">
          {{ syncState === 'connected' ? '✓ 已连上 GitHub（读写正常）' : syncState === 'connecting' ? '正在验证连接…' : syncState === 'error' ? '✗ 连接失败，请看下方原因' : hasToken ? '已填 Token（点击测试连接）' : '未配置 Token' }}
        </span>
      </div>

      <div class="hero-body">
        <div>
          <h1>持仓与现金池管理 · 直连 GitHub</h1>
          <p class="hero-desc">
            修改直接写入仓库 <code>backend/holdings.json</code>。追加定投会自动新增带确认日的份额批次（精确追踪 7 天 / 30 天赎回费），照支付宝校准会保留盈利武装状态与峰值利润，不再被重置。
          </p>
        </div>

        <div class="hero-stats">
          <div>
            <span>当前总市值</span>
            <strong>{{ money(totals.amount) }}</strong>
          </div>
          <div>
            <span>估算总成本</span>
            <strong>{{ money(totals.cost) }}</strong>
          </div>
          <div>
            <span>累计盈亏</span>
            <strong :class="totals.profit >= 0 ? 'up' : 'down'">
              {{ signedMoney(totals.profit) }}
              <small v-if="totals.ret !== null">{{ pct(totals.ret, 1) }}</small>
            </strong>
          </div>
          <div>
            <span>现金池余额 P（待投）</span>
            <div class="pool-input-wrap">
              <input v-model="cashPoolInput" type="number" step="500" min="0" inputmode="decimal" aria-label="现金池余额" />
            </div>
          </div>
        </div>
      </div>

      <!-- GitHub Direct Sync Auth Box -->
      <div class="token-box">
        <div class="token-head">
          <span><KeyRound :size="14" />GitHub 直连鉴权（仅存本机浏览器，不入仓库）</span>
          <a :href="GITHUB_TOKEN_CREATE_URL" target="_blank" rel="noopener">
            生成最小权限 Token ↗
          </a>
        </div>
        <p class="token-tip">
          创建 Fine-grained Token 时：Repository access 仅选 <b>Caiyingao/fund-quant</b>，Repository permissions 仅给 <b>Contents: Read and write</b>。
        </p>
        <div class="token-row">
          <input
            v-model="tokenInput"
            type="password"
            autocomplete="off"
            placeholder="粘贴 github_pat_... 后点保存"
          />
          <button type="button" class="btn-teal-sm" :disabled="syncing" @click="saveToken">
            {{ syncing ? '连接中…' : '保存并连接' }}
          </button>
          <button v-if="hasToken" type="button" class="btn-ghost" :disabled="syncing" @click="$emit('fetchRemote')">
            <RefreshCw :size="13" :class="{ spin: syncing }" />重新测试
          </button>
          <button v-if="hasToken" type="button" class="btn-danger-ghost" @click="clearToken">清除</button>
        </div>
        <p v-if="syncError" role="alert" class="token-status err">✗ {{ syncError }}</p>
        <p v-else-if="syncMessage" role="status" class="token-status ok">
          {{ syncState === 'connected' ? '✓ ' : '' }}{{ syncMessage }}
        </p>
      </div>

      <div class="hero-actions">
        <button class="btn-primary" :disabled="!hasToken || syncing" @click="submitCalibration()">
          <CloudUpload :size="15" />{{ syncing ? '正在提交 GitHub…' : '提交全部修改（含现金池）到 GitHub' }}
        </button>
        <button class="btn-ghost" @click="copyJson">
          <Check v-if="copied" :size="14" /><Copy v-else :size="14" />
          {{ copied ? '已复制 JSON' : '复制 JSON（备用）' }}
        </button>
        <a class="btn-ghost" :href="GITHUB_EDIT_URL" target="_blank" rel="noopener">
          网页手改 holdings.json <ExternalLink :size="13" />
        </a>
        <a class="btn-ghost" :href="GITHUB_ACTIONS_URL" target="_blank" rel="noopener">
          查看 Actions 部署 <ExternalLink :size="13" />
        </a>
      </div>

      <p v-if="syncError" role="alert" class="toast toast-err">{{ syncError }}</p>
      <p v-else-if="lastCommit" role="status" class="toast">
        已提交到 GitHub（<a :href="lastCommit.url" target="_blank" rel="noopener">{{ lastCommit.sha }}</a> · {{ lastCommit.at }}），Actions 约 1 分钟后更新 <code>report.json</code>。
        <button class="inline-refresh" @click="$emit('refreshReport')">刷新报告</button>
      </p>
      <p v-else-if="toast" role="status" class="toast">{{ toast }}</p>
    </div>

    <div class="fund-editor-grid">
      <article v-for="fund in funds" :key="fund.code" class="panel fund-editor-card">
        <div class="card-head">
          <div>
            <small>
              {{ fund.code }} · 净值 {{ price(last(fund)[1]) }} · 状态 {{ rowMap[fund.code]?.state }}
              <template v-if="rowMap[fund.code]?.holding.lots.length">
                · {{ rowMap[fund.code].holding.lots.length }} 批次（免赎回费 {{ rowMap[fund.code].holding.freeShares.toFixed(0) }} 份）
              </template>
            </small>
            <h2>{{ rowMap[fund.code]?.name ?? fund.name }}</h2>
          </div>
          <span v-if="rowMap[fund.code]" class="badge" :class="'v-' + rowMap[fund.code].verdict">
            {{ rowMap[fund.code].verdictLabel }}
          </span>
        </div>

        <div v-if="drafts[fund.code]" class="quick-box">
          <div class="quick-label">方式 1 · 随机定投 / 减仓（自动记入份额批次与周期冷却，并扣减现金池）</div>
          <div class="quick-row">
            <div class="seg">
              <button
                type="button"
                :class="{ active: drafts[fund.code].quickType === 'buy' }"
                @click="drafts[fund.code].quickType = 'buy'"
              >
                <Plus :size="13" />追加定投
              </button>
              <button
                type="button"
                :class="{ active: drafts[fund.code].quickType === 'sell', sell: drafts[fund.code].quickType === 'sell' }"
                @click="drafts[fund.code].quickType = 'sell'"
              >
                <Minus :size="13" />减仓卖出
              </button>
            </div>
            <input
              v-model="drafts[fund.code].quickAmount"
              type="number"
              step="0.01"
              min="0"
              inputmode="decimal"
              placeholder="输入本次随机金额（元）"
              class="quick-amt"
            />
            <input
              v-model="drafts[fund.code].quickNav"
              type="number"
              step="0.0001"
              min="0.0001"
              inputmode="decimal"
              title="成交净值（默认最新确认净值）"
              class="quick-nav"
            />
            <button
              type="button"
              class="btn-teal-sm"
              :disabled="!hasToken || syncing"
              @click="submitQuick(fund)"
            >
              记账并提交
            </button>
          </div>
        </div>

        <div v-if="drafts[fund.code]" class="calib-box">
          <div class="calib-head">
            <span>方式 2 · 照支付宝持仓校准（保留武装状态与未满期批次）</span>
            <span class="shares-hint">约 {{ rowMap[fund.code]?.holding.shares.toFixed(2) }} 份</span>
          </div>
          <div class="calib-fields">
            <label>
              <span>当前持有金额 (元)</span>
              <input
                v-model="drafts[fund.code].amount"
                type="number"
                step="0.01"
                min="0"
                inputmode="decimal"
                @input="onAmountOrRetChange(fund.code)"
              />
            </label>
            <label>
              <span>持有收益率 (%)</span>
              <input
                v-model="drafts[fund.code].returnPct"
                type="number"
                step="0.01"
                min="-99"
                max="999"
                inputmode="decimal"
                @input="onAmountOrRetChange(fund.code)"
              />
            </label>
            <label>
              <span>持有收益 (元，与收益率联动)</span>
              <input
                v-model="drafts[fund.code].profit"
                type="number"
                step="0.01"
                inputmode="decimal"
                @input="onProfitChange(fund.code)"
              />
            </label>
            <label>
              <span>盈利期预留加仓金 (元)</span>
              <input
                v-model="drafts[fund.code].extraCash"
                type="number"
                step="100"
                min="0"
                inputmode="decimal"
              />
            </label>
          </div>
          <div class="calib-actions">
            <button type="button" class="btn-link" :disabled="!hasToken || syncing" @click="clearPosition(fund)">
              清零为空仓
            </button>
            <button type="button" class="btn-save-sm" :disabled="!hasToken || syncing" @click="submitCalibration(fund)">
              提交此只到 GitHub
            </button>
          </div>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.editor-page { margin-top: 20px; display: grid; gap: 18px; }
.editor-hero { padding: 20px 24px; }
.hero-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--teal);
  padding: 6px 11px;
  border-radius: 9px;
  background: #e7f4ee;
}
.back-btn:hover { background: #d6ece2; }
.sync-pill {
  font-size: 12px;
  padding: 4px 10px;
  border-radius: 999px;
  background: #fff3df;
  color: #8f5306;
}
.sync-pill.custom { background: #dff5eb; color: #06694e; font-weight: 600; }
.sync-pill.err { background: #ffece9; color: #b4281b; font-weight: 600; }
.token-status {
  margin-top: 9px;
  font-size: 12.5px;
  font-weight: 560;
  padding: 7px 10px;
  border-radius: 8px;
}
.token-status.ok { background: #dff5eb; color: #06684d; }
.token-status.err { background: #ffece9; color: #b4281b; }
.hero-body {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: 18px;
  align-items: center;
  margin-top: 14px;
}
h1 { font-size: 22px; font-weight: 680; letter-spacing: -.3px; }
.hero-desc { font-size: 13px; color: var(--soft); margin-top: 6px; line-height: 1.65; }
.hero-desc code, .toast code {
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 4px;
  background: #edf3f0;
  color: var(--ink);
}
.hero-stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 13px 15px;
  border-radius: 13px;
  background: #f5faf7;
  border: 1px solid var(--line);
}
.hero-stats span { display: block; font-size: 11.5px; color: var(--soft); }
.hero-stats strong { display: block; font-size: 16.5px; font-weight: 650; margin-top: 2px; }
.hero-stats small { margin-left: 4px; font-size: 12px; font-weight: 550; }
.pool-input-wrap { margin-top: 3px; }
.pool-input-wrap input { padding: 5px 8px; font-size: 14px; font-weight: 620; }

.token-box {
  margin-top: 14px;
  padding: 13px 15px;
  border-radius: 12px;
  background: #f6faf8;
  border: 1px solid #d9e7e0;
}
.token-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12.5px;
  font-weight: 620;
}
.token-head span { display: inline-flex; align-items: center; gap: 6px; }
.token-head a { color: var(--teal); font-weight: 600; }
.token-tip { font-size: 12px; color: var(--soft); margin: 5px 0 9px; line-height: 1.55; }
.token-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.token-row input { flex: 1; min-width: 220px; }

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}
.btn-primary, .btn-ghost, .btn-danger-ghost, .btn-teal-sm, .btn-save-sm {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border-radius: 9px;
  font-size: 13px;
  font-weight: 580;
}
button:disabled { opacity: .48; cursor: not-allowed; }
.btn-primary { padding: 8px 15px; background: var(--teal); color: white; }
.btn-primary:hover:not(:disabled) { background: #085c4c; }
.btn-ghost { padding: 8px 13px; background: var(--paper); color: var(--ink); }
.btn-ghost:hover:not(:disabled) { background: #e3efe8; }
.btn-danger-ghost { padding: 8px 12px; background: #fff1ef; color: #b4281b; }
.btn-danger-ghost:hover { background: #ffe2de; }

.toast {
  margin-top: 11px;
  font-size: 12.5px;
  color: #06684d;
  background: #e3f7ee;
  padding: 8px 12px;
  border-radius: 8px;
  line-height: 1.55;
}
.toast a { text-decoration: underline; font-weight: 600; }
.toast-err { color: #a7281c; background: #ffece9; }
.inline-refresh {
  margin-left: 8px;
  padding: 2px 8px;
  border-radius: 6px;
  background: white;
  color: var(--teal);
  font-weight: 600;
  font-size: 12px;
}

.fund-editor-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.fund-editor-card { padding: 18px 20px; display: grid; gap: 13px; align-content: start; }
.card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
.card-head h2 { font-size: 17.5px; margin-top: 2px; }
.badge {
  display: inline-flex;
  font-size: 12px;
  font-weight: 650;
  padding: 4px 9px;
  border-radius: 7px;
  white-space: nowrap;
}

.quick-box { padding: 12px; border-radius: 12px; background: #eef7f3; border: 1px solid #d5e8df; }
.quick-label { font-size: 12px; font-weight: 620; color: #154e41; margin-bottom: 8px; }
.quick-row { display: grid; grid-template-columns: auto minmax(0, 1.35fr) 88px auto; gap: 7px; align-items: center; }
.seg { display: inline-flex; background: white; border: 1px solid #cde0d6; border-radius: 8px; padding: 2px; }
.seg button {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 12px;
  padding: 5px 8px;
  border-radius: 6px;
  color: var(--soft);
  white-space: nowrap;
}
.seg button.active { background: var(--teal); color: white; font-weight: 600; }
.seg button.active.sell { background: #c43a2b; color: white; }
.btn-teal-sm { padding: 8px 12px; background: var(--teal); color: white; white-space: nowrap; }
.btn-teal-sm:hover:not(:disabled) { background: #085c4c; }

.calib-box { padding: 12px; border-radius: 12px; background: #f8fbf9; border: 1px solid var(--line); }
.calib-head { display: flex; justify-content: space-between; align-items: center; font-size: 12px; font-weight: 600; color: var(--ink); margin-bottom: 9px; }
.shares-hint { color: var(--soft); font-weight: 500; }
.calib-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
label span { display: block; font-size: 11.5px; color: var(--soft); margin-bottom: 4px; }
input {
  width: 100%;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid #cddad3;
  background: white;
  font: inherit;
  font-size: 13.5px;
  color: var(--ink);
}
input:focus { outline: 2px solid var(--teal); border-color: var(--teal); }
.calib-actions { display: flex; justify-content: space-between; align-items: center; margin-top: 10px; }
.btn-link { display: inline-flex; align-items: center; gap: 4px; font-size: 12.5px; color: var(--soft); padding: 4px 6px; border-radius: 6px; }
.btn-link:hover:not(:disabled) { color: #b4281b; background: #fff0ee; }
.btn-save-sm { padding: 6px 12px; background: #e4f2eb; color: #085e4d; font-size: 12.5px; }
.btn-save-sm:hover:not(:disabled) { background: #d3eadf; }

@media (max-width: 960px) { .hero-body, .fund-editor-grid { grid-template-columns: 1fr; } }
@media (max-width: 580px) {
  .editor-hero, .fund-editor-card { padding: 14px; }
  .quick-row { grid-template-columns: 1fr 1fr; }
  .seg { grid-column: 1 / -1; justify-content: stretch; }
  .seg button { flex: 1; justify-content: center; }
  .quick-amt { grid-column: 1 / -1; }
  .calib-fields { grid-template-columns: 1fr; }
}
</style>
