<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Plus,
  Minus,
  RotateCcw,
  Trash2,
  Upload,
  Download,
} from '@lucide/vue'
import { last, money, pct, price, signedMoney, type Fund } from './report'
import type { DecisionRow } from './conditions'
import { buildHoldingsJson, resolveUserHolding, type OverrideMap, type TradeLog } from './portfolio'

const props = defineProps<{
  funds: Fund[]
  rows: DecisionRow[]
  overrides: OverrideMap
  logs: TradeLog[]
  hasOverrides: boolean
}>()

const emit = defineEmits<{
  back: []
  saveAll: [next: OverrideMap]
  recordTrade: [fund: Fund, type: 'buy' | 'sell', amount: number, nav?: number]
  undoLog: [entry: TradeLog, fund: Fund]
  clearLogs: []
  reset: []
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
const copied = ref(false)
const toast = ref('')
const importInput = ref<HTMLInputElement | null>(null)

function showToast(msg: string) {
  toast.value = msg
  window.setTimeout(() => {
    if (toast.value === msg) toast.value = ''
  }, 2600)
}

function syncDrafts() {
  for (const f of props.funds) {
    const h = resolveUserHolding(f, props.overrides[f.code])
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

watch(() => [props.funds, props.overrides], syncDrafts, { immediate: true, deep: true })

const totals = computed(() => {
  const amount = props.rows.reduce((s, r) => s + r.holding.amount, 0)
  const cost = props.rows.reduce((s, r) => s + r.holding.cost, 0)
  const extra = props.rows.reduce((s, r) => s + r.holding.extraCash, 0)
  const profit = amount - cost
  const ret = cost > 0 ? (amount / cost - 1) * 100 : null
  return { amount, cost, extra, profit, ret }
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

function submitQuick(fund: Fund) {
  const d = drafts[fund.code]
  if (!d) return
  const amt = Number(d.quickAmount)
  const nav = Number(d.quickNav)
  if (!Number.isFinite(amt) || amt <= 0) {
    showToast('请输入大于 0 的随机定投或减仓金额')
    return
  }
  emit('recordTrade', fund, d.quickType, amt, Number.isFinite(nav) && nav > 0 ? nav : undefined)
  d.quickAmount = ''
  showToast(`已记录 ${d.quickType === 'buy' ? '追加定投' : '减仓'} ${money(amt)}，信号已重算`)
}

function saveCalibration(fund?: Fund) {
  const next: OverrideMap = { ...props.overrides }
  const targets = fund ? [fund] : props.funds
  const nowIso = new Date().toISOString()
  for (const f of targets) {
    const d = drafts[f.code]
    if (!d) continue
    const nav = last(f)[1]
    const amount = Math.max(0, Number(d.amount) || 0)
    const profit = Number(d.profit)
    const ret = Number(d.returnPct)
    let cost = 0
    if (amount > 0) {
      if (Number.isFinite(profit) && amount - profit > 0.01) {
        cost = amount - profit
      } else if (Number.isFinite(ret) && 1 + ret / 100 > 0.01) {
        cost = amount / (1 + ret / 100)
      } else {
        cost = amount
      }
    }
    const shares = amount > 0 ? Math.round((amount / nav) * 100) / 100 : 0
    next[f.code] = {
      shares,
      amount: Math.round(amount * 100) / 100,
      cost: Math.round(cost * 100) / 100,
      extraCash: Math.max(0, Math.round((Number(d.extraCash) || 0) * 100) / 100),
      refNav: nav,
      updatedAt: nowIso,
    }
  }
  emit('saveAll', next)
  showToast(fund ? `已保存 ${fund.code} 持仓校准` : '已保存全部 5 只持仓并重算买卖信号')
}

function clearPosition(fund: Fund) {
  const d = drafts[fund.code]
  if (!d) return
  d.amount = '0'
  d.returnPct = '0'
  d.profit = '0'
  saveCalibration(fund)
}

async function copyHoldingsJson() {
  const text = buildHoldingsJson(props.funds, props.overrides)
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    showToast('已复制 holdings.json，可点右侧去 GitHub 粘贴提交')
    window.setTimeout(() => { copied.value = false }, 2200)
  } catch {
    showToast('复制失败，请使用「导出 JSON」按钮')
  }
}

function exportJson() {
  const text = buildHoldingsJson(props.funds, props.overrides)
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }))
  link.download = 'holdings.json'
  link.click()
  URL.revokeObjectURL(link.href)
}

function triggerImport() {
  importInput.value?.click()
}

function handleImport(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || '{}'))
      const source = parsed.funds ?? parsed
      const next: OverrideMap = { ...props.overrides }
      const nowIso = new Date().toISOString()
      let count = 0
      for (const f of props.funds) {
        const entry = source[f.code]
        if (!entry || typeof entry !== 'object') continue
        const nav = last(f)[1]
        const amount = Math.max(0, Number(entry.amount) || 0)
        const ret = Number(entry.returnPct)
        const cost = amount > 0 && Number.isFinite(ret) && 1 + ret / 100 > 0.01
          ? amount / (1 + ret / 100)
          : Math.max(0, Number(entry.cost) || amount)
        next[f.code] = {
          shares: amount > 0 ? Math.round((amount / nav) * 100) / 100 : 0,
          amount: Math.round(amount * 100) / 100,
          cost: Math.round(cost * 100) / 100,
          extraCash: Math.max(0, Math.round((Number(entry.extraCash) || 0) * 100) / 100),
          refNav: nav,
          updatedAt: nowIso,
        }
        count++
      }
      if (!count) throw new Error('no valid funds')
      emit('saveAll', next)
      showToast(`已导入 ${count} 只基金持仓`)
    } catch {
      showToast('JSON 格式不匹配，请选择导出的 holdings.json')
    } finally {
      if (importInput.value) importInput.value.value = ''
    }
  }
  reader.readAsText(file)
}

const fundMap = computed(() => Object.fromEntries(props.funds.map(f => [f.code, f])))
const rowMap = computed(() => Object.fromEntries(props.rows.map(r => [r.fund.code, r])))
</script>

<template>
  <section class="editor-page" aria-label="持仓管理与随机定投记账">
    <div class="editor-hero panel">
      <div class="hero-top">
        <button class="back-btn" @click="$emit('back')">
          <ArrowLeft :size="15" />返回今日决策
        </button>
        <span class="sync-pill" :class="{ custom: hasOverrides }">
          {{ hasOverrides ? '本地持仓生效中（已覆盖默认）' : '使用仓库默认持仓' }}
        </span>
      </div>

      <div class="hero-body">
        <div>
          <h1>持仓管理 · 随机定投记账与校准</h1>
          <p class="hero-desc">
            支持两种更新方式：每次在支付宝随机定投后用<strong>「快速记一笔」</strong>直接累加份额与成本，或直接照支付宝最新数字<strong>「一键校准」</strong>。修改立即在本机生效，也可一键复制 JSON 同步到 GitHub 让 14:50 定时提醒同步生效。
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
            <span>预留加仓金</span>
            <strong>{{ money(totals.extra) }}</strong>
          </div>
        </div>
      </div>

      <div class="hero-actions">
        <button class="btn-primary" @click="saveCalibration()">保存全部校准</button>
        <button class="btn-ghost" @click="copyHoldingsJson">
          <Check v-if="copied" :size="14" /><Copy v-else :size="14" />
          {{ copied ? '已复制 JSON' : '复制 holdings.json' }}
        </button>
        <a
          class="btn-ghost"
          href="https://github.com/Caiyingao/fund-quant/edit/main/backend/holdings.json"
          target="_blank"
          rel="noopener"
        >
          去 GitHub 同步更新 <ExternalLink :size="13" />
        </a>
        <button class="btn-ghost" @click="exportJson"><Download :size="14" />导出</button>
        <button class="btn-ghost" @click="triggerImport"><Upload :size="14" />导入</button>
        <input ref="importInput" type="file" accept=".json,application/json" hidden @change="handleImport" />
        <button v-if="hasOverrides" class="btn-danger-ghost" @click="$emit('reset')">
          <RotateCcw :size="14" />恢复仓库默认
        </button>
      </div>
      <p v-if="toast" role="status" class="toast">{{ toast }}</p>
    </div>

    <div class="fund-editor-grid">
      <article v-for="fund in funds" :key="fund.code" class="panel fund-editor-card">
        <div class="card-head">
          <div>
            <small>{{ fund.code }} · 最新确认净值 {{ price(last(fund)[1]) }}（{{ fund.latest }}）</small>
            <h2>{{ rowMap[fund.code]?.name ?? fund.name }}</h2>
          </div>
          <span v-if="rowMap[fund.code]" class="badge" :class="'tone-' + rowMap[fund.code].tone">
            {{ rowMap[fund.code].shortAction }}
          </span>
        </div>

        <!-- Quick DCA / Reduce Bar -->
        <div v-if="drafts[fund.code]" class="quick-box">
          <div class="quick-label">方式 1 · 随机定投 / 临时加减仓（自动折算份额与成本）</div>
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
            <button type="button" class="btn-teal-sm" @click="submitQuick(fund)">记一笔</button>
          </div>
        </div>

        <!-- Full Calibration Form -->
        <div v-if="drafts[fund.code]" class="calib-box">
          <div class="calib-head">
            <span>方式 2 · 照支付宝持仓直接校准</span>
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
              <span>预留加仓金 (元，0=满仓)</span>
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
            <button type="button" class="btn-link" @click="clearPosition(fund)">清零为空仓</button>
            <button type="button" class="btn-save-sm" @click="saveCalibration(fund)">保存此只校准</button>
          </div>
        </div>
      </article>
    </div>

    <!-- Local Trade Log -->
    <section v-if="logs.length" class="panel log-panel">
      <div class="heading">
        <h3>最近本地定投 / 减仓记录（{{ logs.length }} 笔）</h3>
        <button class="btn-link" @click="$emit('clearLogs')"><Trash2 :size="13" />清空记录</button>
      </div>
      <div class="log-table-wrap">
        <table>
          <thead>
            <tr>
              <th>记录时间</th>
              <th>基金</th>
              <th>操作</th>
              <th>金额</th>
              <th>成交净值</th>
              <th>份额变动</th>
              <th>撤销</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="entry in logs" :key="entry.id">
              <td>{{ entry.createdAt.slice(5, 16).replace('T', ' ') }}</td>
              <td>{{ rowMap[entry.code]?.name ?? entry.code }}</td>
              <td>
                <span class="mini-tag" :class="entry.type === 'buy' ? 'tone-buy' : 'tone-sell'">
                  {{ entry.type === 'buy' ? '追加定投' : '减仓' }}
                </span>
              </td>
              <td>{{ money(entry.amount) }}</td>
              <td>{{ price(entry.nav) }}</td>
              <td>{{ entry.deltaShares > 0 ? '+' : '' }}{{ entry.deltaShares.toFixed(2) }}</td>
              <td>
                <button
                  v-if="fundMap[entry.code]"
                  class="btn-link"
                  @click="$emit('undoLog', entry, fundMap[entry.code])"
                >
                  撤销
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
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
  background: #eef3f0;
  color: var(--soft);
}
.sync-pill.custom { background: #dff5eb; color: #06694e; font-weight: 600; }
.hero-body {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: 18px;
  align-items: center;
  margin-top: 14px;
}
h1 { font-size: 22px; font-weight: 680; letter-spacing: -.3px; }
.hero-desc { font-size: 13px; color: var(--soft); margin-top: 6px; line-height: 1.65; }
.hero-desc strong { color: var(--ink); }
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
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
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
.btn-primary { padding: 8px 15px; background: var(--teal); color: white; }
.btn-primary:hover { background: #085c4c; }
.btn-ghost { padding: 8px 13px; background: var(--paper); color: var(--ink); }
.btn-ghost:hover { background: #e3efe8; }
.btn-danger-ghost { padding: 8px 13px; background: #fff1ef; color: #b4281b; margin-left: auto; }
.btn-danger-ghost:hover { background: #ffe2de; }
.toast {
  margin-top: 11px;
  font-size: 12.5px;
  color: #06684d;
  background: #e3f7ee;
  padding: 7px 12px;
  border-radius: 8px;
}

.fund-editor-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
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

.quick-box {
  padding: 12px;
  border-radius: 12px;
  background: #eef7f3;
  border: 1px solid #d5e8df;
}
.quick-label { font-size: 12px; font-weight: 620; color: #154e41; margin-bottom: 8px; }
.quick-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1.35fr) 88px auto;
  gap: 7px;
  align-items: center;
}
.seg {
  display: inline-flex;
  background: white;
  border: 1px solid #cde0d6;
  border-radius: 8px;
  padding: 2px;
}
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
.btn-teal-sm {
  padding: 8px 12px;
  background: var(--teal);
  color: white;
  white-space: nowrap;
}
.btn-teal-sm:hover { background: #085c4c; }

.calib-box {
  padding: 12px;
  border-radius: 12px;
  background: #f8fbf9;
  border: 1px solid var(--line);
}
.calib-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
  margin-bottom: 9px;
}
.shares-hint { color: var(--soft); font-weight: 500; }
.calib-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px;
}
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
.calib-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 10px;
}
.btn-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12.5px;
  color: var(--soft);
  padding: 4px 6px;
  border-radius: 6px;
}
.btn-link:hover { color: #b4281b; background: #fff0ee; }
.btn-save-sm {
  padding: 6px 12px;
  background: #e4f2eb;
  color: #085e4d;
  font-size: 12.5px;
}
.btn-save-sm:hover { background: #d3eadf; }

.log-panel { padding: 18px 22px; }
.log-table-wrap { overflow-x: auto; }
.mini-tag { font-size: 11.5px; font-weight: 600; padding: 2px 7px; border-radius: 5px; }

@media (max-width: 960px) {
  .hero-body, .fund-editor-grid { grid-template-columns: 1fr; }
}
@media (max-width: 580px) {
  .editor-hero, .fund-editor-card, .log-panel { padding: 14px; }
  .quick-row { grid-template-columns: 1fr 1fr; }
  .seg { grid-column: 1 / -1; justify-content: stretch; }
  .seg button { flex: 1; justify-content: center; }
  .quick-amt { grid-column: 1 / -1; }
  .calib-fields { grid-template-columns: 1fr; }
  .btn-danger-ghost { margin-left: 0; }
}
</style>
