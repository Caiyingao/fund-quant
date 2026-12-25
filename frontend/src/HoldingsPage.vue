<script setup lang="ts">
import { computed, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { ChevronDown, ChevronRight, Wallet, X, KeyRound } from '@lucide/vue'
import { last, money, pct, price, signedMoney, type Fund } from './report'
import { shortNames, type DecisionRow } from './conditions'
import {
  beijingDay,
  validDay,
  calibrateLots,
  resolveUserHolding,
  TRACKING_START,
  type HoldingsFile,
  type HoldingsFileEntry,
} from './portfolio'

const props = defineProps<{
  funds: Fund[]
  initialCode?: string
  rows: DecisionRow[]
  portfolio: HoldingsFile
  version: string
  reading: boolean
  saving: boolean
  authorized: boolean
  authorize: (token: string) => boolean
  save: (payload: HoldingsFile, baseVersion: string) => Promise<boolean>
  readError: string
  saveError: string
  checkedAt: string
}>()

interface FundDraft {
  amount: string
  returnPct: string
  profit: string
  extraCash: string
  quickAmount: Record<'buy' | 'sell', string>
  confirmedShares: string
  applied: string
  payment: string
  pricing: string
  paid: string
  confirmDay: string
  calibratedShares: string
  openingDay: string
  addedDay: string
}

const drafts = reactive<Record<string, FundDraft>>({})
const side = shallowRef<'buy' | 'sell'>('buy')
const cashPoolInput = ref('0')
const toast = ref('')
const tokenInput = shallowRef('')
const editing = shallowRef(false)
const submitting = shallowRef(false)
const baseVersion = shallowRef('')
const conflict = computed(() => editing.value && baseVersion.value !== props.version && !submitting.value)
const blocked = computed(() => props.saving || props.reading || !!props.readError || !props.version || conflict.value)
const settings = useTemplateRef<HTMLDialogElement>('settings')

function configureToken() {
  if (!tokenInput.value.trim() || !props.authorize(tokenInput.value)) return
  tokenInput.value = ''
  settings.value?.close()
  showToast('已设置本次会话的令牌，请确认并保存记录')
}

function showToast(msg: string) {
  toast.value = msg
  window.setTimeout(() => {
    if (toast.value === msg) toast.value = ''
  }, 3200)
}

function markEdited(event: Event) {
  if (event.target instanceof HTMLInputElement) editing.value = true
}

function syncDrafts() {
  baseVersion.value = props.version
  editing.value = false
  const pool = props.portfolio?.cashPool ?? 0
  cashPoolInput.value = pool > 0 ? pool.toFixed(2) : '0'
  for (const f of props.funds) {
    const h = resolveUserHolding(f, props.portfolio)
    const prev = drafts[f.code]
    drafts[f.code] = {
      amount: h.amount > 0 ? h.amount.toFixed(2) : '0',
      returnPct: h.returnPct !== null ? h.returnPct.toFixed(2) : '0',
      profit: h.shares > 0 ? h.profit.toFixed(2) : '0',
      extraCash: h.extraCash > 0 ? h.extraCash.toFixed(2) : '0',
      quickAmount: prev?.quickAmount ?? { buy: '', sell: '' },
      confirmedShares: prev?.confirmedShares ?? '',
      applied: prev?.applied ?? beijingDay(),
      payment: prev?.payment ?? '',
      pricing: prev?.pricing ?? '',
      paid: prev?.paid ?? '',
      confirmDay: prev?.confirmDay ?? '',
      calibratedShares: h.shares.toFixed(2),
      openingDay: '',
      addedDay: '',
    }
  }
}

watch(() => props.version, () => {
  if (!editing.value || submitting.value) syncDrafts()
}, { immediate: true })

function reloadDrafts() {
  if (!window.confirm('放弃未保存的输入，按 GitHub 最新持仓重新填写？')) return
  for (const code in drafts) delete drafts[code]
  syncDrafts()
}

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

const cents = (n: number) => Math.round(n * 100) / 100
const pending = computed(() => props.portfolio?.funds[fund.value.code]?.pending)
const pendingTotal = computed(() => Object.values(props.portfolio?.funds ?? {})
  .reduce((sum, e) => sum + (e.pending?.side === 'buy' ? e.pending.amount : 0), 0))

async function saveEntry(entry?: HoldingsFileEntry, pool = Number(cashPoolInput.value), draw = 0, drawDay = beijingDay()) {
  if (blocked.value || submitting.value) return false
  if (!props.authorized) {
    settings.value?.showModal()
    return false
  }
  if (!Number.isFinite(pool) || pool < 0) {
    showToast('请输入有效的现金池余额')
    return false
  }
  const funds = { ...props.portfolio?.funds }
  if (entry) funds[fund.value.code] = { executions: funds[fund.value.code].executions, ...entry }
  const poolDraws = [...(props.portfolio?.poolDraws ?? [])]
  if (draw > 0) poolDraws.push({ day: drawDay, amount: draw })
  for (const f of props.funds) {
    const e = funds[f.code]
    const shares = e.lots.reduce((sum, lot) => sum + lot.shares, 0)
    const cost = e.lots.reduce((sum, lot) => sum + lot.cost, 0)
    const amount = cents(shares * last(f)[1])
    funds[f.code] = { ...e, amount, returnPct: cost > 0 ? cents((amount / cost - 1) * 100) : 0 }
  }
  submitting.value = true
  const saved = await props.save({
    asOf: beijingDay(),
    funds,
    cashPool: cents(pool),
    poolDraws,
    note: '按已确认份额记账，市值和收益按最新正式净值重算。',
  }, baseVersion.value)
  submitting.value = false
  if (saved) syncDrafts()
  return saved
}

async function saveCash() {
  if (await saveEntry()) showToast('现金池已保存到 GitHub')
}

const unpaidIndex = computed(() => props.portfolio?.funds[fund.value.code].executions
  ?.findIndex(t => t.side === 'sell' && !t.paid) ?? -1)

async function recordPayment() {
  const entry = props.portfolio?.funds[fund.value.code]
  const executions = entry?.executions?.slice()
  const i = unpaidIndex.value
  if (!entry || !executions || i < 0) return
  const paid = draft.value.payment
  if (!validDay(paid) || paid < executions[i].day) return showToast('到账日须在确认日和今天之间')
  executions[i] = { ...executions[i], paid }
  if (await saveEntry({ ...entry, executions })) draft.value.payment = ''
}

async function recordPending() {
  const code = fund.value.code
  const amount = cents(Number(draft.value.quickAmount[side.value]))
  if (!validDay(draft.value.applied)) return showToast('请填写实际申请日')
  if (pending.value || !Number.isFinite(amount) || amount <= 0) return showToast('请填写有效金额')
  if (side.value === 'sell' && !current.value.holding.shares) return showToast('当前没有可减仓份额')
  const entry = props.portfolio?.funds[code] ?? { amount: 0, returnPct: 0, extraCash: 0, lots: [] }
  if (await saveEntry({ ...entry, pending: { side: side.value, amount, day: draft.value.applied, tier: current.value.dcaTier } })) {
    draft.value.quickAmount[side.value] = ''
    showToast('已同步至 GitHub，等待确认份额')
  }
}

async function cancelPending() {
  const entry = props.portfolio?.funds[fund.value.code]
  if (entry?.pending && window.confirm('撤销 GitHub 上的待确认记录？此操作不会撤销支付宝订单。')) {
    if (await saveEntry({ ...entry, pending: undefined })) showToast('已撤销 GitHub 待确认记录')
  }
}

async function confirmOrder() {
  const order = pending.value
  if (!order) return
  const d = draft.value
  const h = current.value.holding
  const shares = cents(Number(d.confirmedShares))
  const input = d.quickAmount[order.side]
  const amount = cents(input === '' ? order.amount : Number(input))
  if (!Number.isFinite(shares) || shares <= 0 || !Number.isFinite(amount) || amount <= 0) return showToast('请填写实际金额与份额')
  if (!validDay(d.confirmDay) || d.confirmDay < order.day) return showToast('确认日应在登记日与今天之间')
  const buy = order.side === 'buy'
  if (!buy && shares > h.shares) return showToast('减仓份额超过持仓，请核对')
  const nextShares = cents(h.shares + (buy ? shares : -shares))
  const cost = buy ? cents(h.cost + amount) : cents(h.cost * nextShares / h.shares)
  if (!validDay(d.pricing) || d.pricing < order.day || d.pricing > d.confirmDay) return showToast('请按成交记录核对计价日，应在申请和确认日之间')
  if (!buy && d.paid && (!validDay(d.paid) || d.paid < d.confirmDay)) return showToast('到账日不能早于确认日')
  const lots = calibrateLots(h.lots, d.confirmDay, nextShares, cost)
  const episode = { ...h.episode }
  if (buy) {
    const id = fund.value.episodeId
    if (episode.id !== id) Object.assign(episode, { id, buys: 0, addDone: false })
    if (order.tier === 'strong') episode.addDone = true
    else episode.buys++
    episode.lastNav = amount / shares
    episode.lastBuyDay = d.confirmDay
  }
  const value = cents(nextShares * last(fund.value)[1])
  const pool = Number(cashPoolInput.value)
  const draw = buy ? Math.min(pool, amount) : 0
  if (buy && amount > pool && !window.confirm('本次需从现金池外追加 ' + money(amount - pool) + '，确认按实际成交记录入账？')) return
  if (await saveEntry({
    executions: [...(props.portfolio.funds[fund.value.code].executions ?? []),
      { day: d.confirmDay, applied: order.day, pricing: d.pricing, paid: !buy && d.paid || undefined, side: order.side, amount, shares }],
    amount: value,
    returnPct: cost > 0 ? cents((value / cost - 1) * 100) : 0,
    lots,
    episode,
    extraCash: h.extraCash,
    armed: nextShares > 0 && h.armed,
    peakProfit: nextShares > 0 ? h.peakProfit : 0,
    halfDone: nextShares > 0 && (h.halfDone || (!buy && h.armed && shares >= h.shares * 0.3)),
  }, pool - draw, draw, order.day)) {
    draft.value.applied = beijingDay()
    draft.value.confirmedShares = ''
    draft.value.pricing = ''
    draft.value.paid = ''
    draft.value.confirmDay = ''
    d.quickAmount[order.side] = ''
    showToast('已按确认份额更新 GitHub 持仓')
  }
}

async function submitCalibration() {
  const d = draft.value
  const h = current.value.holding
  const amount = cents(Number(d.amount))
  const cost = cents(amount - Number(d.profit))
  const shares = cents(Number(d.calibratedShares))
  const extraCash = cents(Number(d.extraCash))
  if (![amount, cost, shares, extraCash].every(n => Number.isFinite(n) && n >= 0) ||
      !amount || !cost || !shares) return showToast('请核对金额、成本和实际份额')
  if (shares > h.shares && !validDay(d.addedDay)) return showToast('新增份额需填写实际确认日')
  const navAmount = cents(shares * last(fund.value)[1])
  if (Math.abs(navAmount - amount) > 0.02 && !window.confirm('填写的市值与最新净值折算结果不一致。将按实际份额计算市值，并按所填金额与收益计算成本，确认保存？')) return
  const lots = calibrateLots(h.lots, d.addedDay, shares, cost)
  if (d.openingDay && h.lots.some(l => l.confirmDate === null)) {
    for (const lot of lots) {
      if (lot.confirmDate !== null) continue
      if (!validDay(d.openingDay) || (lot.heldBy && d.openingDay > lot.heldBy)) return showToast('原份额确认日不能晚于已知持有日 ' + lot.heldBy)
      lot.confirmDate = d.openingDay
      delete lot.heldBy
    }
  }
  lots.sort((a, b) => (a.confirmDate ?? '').localeCompare(b.confirmDate ?? ''))
  if (await saveEntry({
    amount: navAmount,
    returnPct: cents((navAmount / cost - 1) * 100),
    extraCash,
    lots,
    armed: h.armed,
    peakProfit: h.peakProfit,
    halfDone: h.halfDone,
    episode: h.episode,
  })) showToast('已校准并保存到 GitHub')
}

async function clearPosition() {
  if (window.confirm('确定清零这只基金的 GitHub 持仓？')) {
    if (await saveEntry({ amount: 0, returnPct: 0, extraCash: 0, lots: [] })) showToast('已清零并同步至 GitHub')
  }
}

const rowMap = computed(() => Object.fromEntries(props.rows.map(r => [r.fund.code, r])))
const selectedCode = shallowRef(props.initialCode ?? props.funds[0]?.code)
const fund = computed(() => props.funds.find(f => f.code === selectedCode.value) ?? props.funds[0])
const current = computed(() => rowMap.value[fund.value.code])
const openingPeriod = computed(() => {
  const lots = current.value.holding.lots.filter(lot => !lot.confirmDate && lot.heldBy)
  if (!lots.length) return ''
  const latest = Math.max(...lots.map(lot => Date.parse(lot.heldBy!)))
  const days = (Date.parse(TRACKING_START) - latest) / 86400000
  if (days >= 30) return '跟踪时原有份额已满 30 天。'
  if (days >= 7) return '跟踪时原有份额已满 7 天。'
  return '原有份额持有时间待核实。'
})
const draft = computed(() => drafts[fund.value.code])
const calibrating = shallowRef(false)
const modes = [
  { key: 'buy', label: '追加定投' },
  { key: 'sell', label: '减仓卖出' },
  { key: 'calibrate', label: '持仓校准' },
] as const

function chooseMode(key: typeof modes[number]['key']) {
  calibrating.value = key === 'calibrate'
  if (key !== 'calibrate') side.value = key
}
</script>

<template>
  <section class="editor-page view-enter" aria-label="持仓记账与校准">
    <section class="panel overview">
      <div class="summary">
        <div class="summary-top">
          <h1>确认持仓总市值（元）</h1>
          <button type="button" class="connection" :class="{ connected: authorized }" :disabled="saving" @click="settings?.showModal()">
            <span aria-hidden="true" />{{ authorized ? '已授权编辑' : '授权编辑' }}<ChevronRight :size="14" />
          </button>
        </div>
        <strong class="total">{{ money(totals.amount) }}</strong>
        <div class="stats-line">
          <div>估算总成本<b>{{ money(totals.cost) }}</b></div>
          <div>
            持仓盈亏 <span v-if="totals.ret !== null">({{ pct(totals.ret, 1) }})</span>
            <b :class="totals.profit > 0 ? 'hero-up' : totals.profit < 0 ? 'hero-down' : ''">{{ signedMoney(totals.profit) }}</b>
          </div>
        </div>
      </div>

      <div class="pool" :inert="saving" @input="editing = true">
        <label for="cash"><Wallet :size="17" />现金池余额</label>
        <div class="amount-field">
          <span>¥</span>
          <input id="cash" v-model="cashPoolInput" type="number" min="0" step="0.01" inputmode="decimal" aria-label="现金池余额（元）" />
        </div>
        <button class="secondary" type="button" :disabled="blocked" @click="saveCash">保存</button>
      </div>
    </section>

    <div v-if="conflict" class="feedback error" role="alert">
      GitHub 持仓已变化，当前草稿没有提交。
      <button type="button" @click="reloadDrafts">载入新持仓</button>
    </div>
    <div v-else-if="saving || saveError || toast" class="feedback" :class="{ error: !!saveError }" role="status">
      {{ saving ? '正在同步到 GitHub…' : saveError || toast }}
      <button v-if="saveError && !saving" type="button" @click="settings?.showModal()">检查授权</button>
    </div>

    <!-- Mobile App Horizontal 5-Fund Pill Selector -->
    <div :inert="saving" class="mobile-fund-pills" role="group" aria-label="选择要记账的基金">
      <button
        v-for="r in rows"
        :key="r.fund.code"
        type="button"
        class="mfp-btn"
        :aria-pressed="fund.code === r.fund.code"
        :class="{ active: fund.code === r.fund.code }"
        @click="selectedCode = r.fund.code"
      >
        <b>{{ shortNames[r.fund.code].slice(0, 2) }}</b>
        <small>{{ r.holding.shares > 0 ? Math.round(r.holding.amount).toLocaleString() : '空仓' }}</small>
      </button>
    </div>

    <!-- Desktop Left Rail -->
    <nav :inert="saving" class="panel funds" aria-label="选择编辑的基金">
      <h2>我的五只基金 <small>{{ funds.length }} 只</small></h2>
      <button
        v-for="r in rows"
        :key="r.fund.code"
        type="button"
        :aria-pressed="fund.code === r.fund.code"
        @click="selectedCode = r.fund.code"
      >
        <span><strong>{{ r.name }}</strong><small>{{ r.fund.code }}</small></span>
        <b>{{ money(r.holding.amount) }}</b>
        <ChevronRight :size="16" />
      </button>
    </nav>

    <article v-if="fund && draft && current" class="panel editor" :inert="saving" @input="markEdited">
      <div class="fund-title">
        <h2>{{ current.name }}</h2>
        <span class="badge" :class="current.guide ? 'v-hold' : 'v-' + current.verdict">{{ current.guide?.label ?? current.verdictLabel }}</span>
        <label class="picker">
          <span>切换</span><ChevronDown :size="15" />
          <select v-model="selectedCode" aria-label="切换基金">
            <option v-for="r in rows" :key="r.fund.code" :value="r.fund.code">{{ r.name }} · {{ r.fund.code }}</option>
          </select>
        </label>
      </div>
      <p class="metadata">{{ fund.code }} · {{ fund.latest.slice(5) }} 净值 {{ price(last(fund)[1]) }} · {{ pending ? '有待确认交易' : current.holding.shares ? '持有中' : '暂无持仓' }}</p>

      <div class="position">
        <div>持有市值<b>{{ money(current.holding.amount) }}</b></div>
        <div>持有份额<b>{{ current.holding.shares.toFixed(2) }}</b></div>
        <div v-if="current.holding.uncertainShares">原份额费率<b>0～0.5%</b></div>
        <div v-else>免赎费份额<b>{{ current.holding.freeShares.toFixed(2) }}</b></div>
      </div>

      <p v-if="openingPeriod" class="hint">自 {{ TRACKING_START }} 开始跟踪。{{ openingPeriod }}新增份额单独计时。</p>

      <div v-if="unpaidIndex >= 0" class="operation unpaid-box">
        <label>补录赎回到账日 · 确认于 {{ portfolio?.funds[fund.code].executions?.[unpaidIndex]?.day }}
          <input v-model="draft.payment" type="date" :max="beijingDay()" />
        </label>
        <button type="button" class="secondary pay-btn" :disabled="submitting || blocked" @click="recordPayment">保存到账日</button>
      </div>
      <div v-if="pending" class="operation pending">
        <strong>{{ pending.side === 'buy' ? '定投' : '减仓' }}待确认 · {{ money(pending.amount) }}</strong>
        <p class="hint">登记于 {{ pending.day }}。收到支付宝份额确认后再入账。</p>
        <div class="fields">
          <label><span>实际金额（元）</span><input v-model="draft.quickAmount[pending.side]" type="number" min="0" step="0.01" inputmode="decimal" :placeholder="String(pending.amount)" /></label>
          <label><span>实际确认份额</span><input v-model="draft.confirmedShares" type="number" min="0" step="0.01" inputmode="decimal" placeholder="按成交记录填写" /></label>
          <label><span>净值计价日</span><input v-model="draft.pricing" type="date" :min="pending.day" :max="draft.confirmDay || beijingDay()" /></label>
          <label v-if="pending.side === 'sell'"><span>到账日（可选）</span><input v-model="draft.paid" type="date" :min="draft.confirmDay || pending.day" :max="beijingDay()" /></label>
          <label><span>确认日</span><input v-model="draft.confirmDay" type="date" :min="pending.day" :max="beijingDay()" /></label>
        </div>
        <p class="hint">{{ pending.side === 'buy' ? '确认时优先扣减现金池，不足部分视作外部新增投入。' : '按实际份额扣减，赎回款不自动转入现金池。' }}</p>
        <p class="hint">确认后会在公开账本中保留日期、方向、实际金额和份额，用于交易复盘。卖出请填扣费后到账金额。</p>
        <button type="button" class="primary" :disabled="blocked" @click="confirmOrder">确认份额入账</button>
        <button type="button" class="secondary" :disabled="blocked" @click="cancelPending">撤销待确认记录</button>
      </div>

      <template v-else>
        <div class="switch" role="group" aria-label="编辑方式">
          <button
            v-for="mode in modes"
            :key="mode.key"
            type="button"
            :class="mode.key"
            :aria-pressed="mode.key === (calibrating ? 'calibrate' : side)"
            @click="chooseMode(mode.key)"
          >
            {{ mode.label }}
          </button>
        </div>

        <div v-if="!calibrating" :key="fund.code + side" class="operation">
          <label>
            <span>{{ side === 'buy' ? '定投金额' : '减仓金额' }}（元）</span>
            <input v-model="draft.quickAmount[side]" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00" />
          </label>
          <label>申请日<input v-model="draft.applied" type="date" :max="beijingDay()" /></label>
          <p class="hint">在支付宝提交订单后登记。确认份额前不改成本或总份额，期间该基金暂停重复建议。</p>
          <button class="primary" type="button" :class="{ redeem: side === 'sell' }" :disabled="blocked" @click="recordPending">
            已提交，记为待确认
          </button>
        </div>

        <div v-else :key="'calibrate-' + fund.code" class="operation">
          <div class="fields">
            <label>
              <span>持有金额（元）</span>
              <input v-model="draft.amount" type="number" min="0" step="0.01" inputmode="decimal" @input="onAmountOrRetChange(fund.code)" />
            </label>
            <label>
              <span>持有收益率（%）</span>
              <input v-model="draft.returnPct" type="number" step="0.01" min="-99" max="999" inputmode="decimal" @input="onAmountOrRetChange(fund.code)" />
            </label>
            <label>
              <span>持有收益（元）</span>
              <input v-model="draft.profit" type="number" step="0.01" inputmode="decimal" @input="onProfitChange(fund.code)" />
            </label>
            <label>
              <span>预留加仓金（元）</span>
              <input v-model="draft.extraCash" type="number" min="0" step="100" inputmode="decimal" />
            </label>
          </div>
          <div class="fields">
            <label><span>实际总份额</span><input v-model="draft.calibratedShares" type="number" min="0" step="0.01" inputmode="decimal" /></label>
            <label v-if="Number(draft.calibratedShares) > current.holding.shares"><span>新增份额确认日</span><input v-model="draft.addedDay" type="date" :max="beijingDay()" /></label>
            <label v-if="openingPeriod"><span>原份额确认日</span><input v-model="draft.openingDay" type="date" :max="beijingDay()" /></label>
          </div>
          <p class="hint">仅校准当前基金。市值按实际份额 × 最新净值重算，成本按所填金额与收益推算。</p>
          <button class="primary" type="button" :disabled="blocked" @click="submitCalibration">保存校准到 GitHub</button>
          <details class="reset">
            <summary>清零该基金持仓</summary>
            <button class="danger" type="button" :disabled="blocked" @click="clearPosition">确认清零 {{ current.name }}</button>
          </details>
        </div>
      </template>

      <p v-if="pendingTotal" class="hint">待确认定投合计 {{ money(pendingTotal) }}，已自动预留额度。</p>
      <p class="notice">仅同步 GitHub 持仓账本，不会在任何平台自动下单。<span v-if="checkedAt && !readError"> · 上次核对 {{ checkedAt }}</span></p>
    </article>

    <dialog ref="settings" aria-labelledby="sync-title" @close="tokenInput = ''">
      <div class="dialog-bar">
        <h2 id="sync-title">GitHub 编辑授权</h2>
        <button class="icon" type="button" aria-label="关闭设置" @click="settings?.close()"><X :size="18" /></button>
      </div>
      <p>浏览看板无需授权。记账保存时使用 GitHub Fine-grained PAT，仅勾选 <code>Caiyingao/fund-quant</code> 仓库并将 <code>Contents</code> 设为 <code>Read and write</code>。</p>
      <p><a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">前往 GitHub 创建细粒度令牌 ↗</a></p>
      <label class="token-field">
        <span>当前会话专用令牌</span>
        <input
          v-model="tokenInput"
          type="password"
          autocomplete="off"
          autocapitalize="off"
          :spellcheck="false"
          :placeholder="authorized ? '已授权，可在此粘贴新令牌替换' : '粘贴 Fine-grained PAT'"
          @keydown.enter.prevent="configureToken"
        />
      </label>
      <div class="auth-actions">
        <button class="primary" type="button" :disabled="!tokenInput.trim()" @click="configureToken">
          <KeyRound :size="16" />{{ authorized ? '更新令牌' : '启用编辑' }}
        </button>
        <button v-if="authorized" class="secondary" type="button" @click="authorize(''); tokenInput = ''">清除令牌</button>
      </div>
      <p v-if="saveError" role="alert" class="err-msg">{{ saveError }}</p>
      <p>令牌仅在浏览器内存直连 GitHub API，绝不写入仓库。</p>
    </dialog>
  </section>
</template>

<style scoped>
.editor-page {
  display: grid;
  grid-template-columns: minmax(300px, 0.8fr) minmax(0, 1.35fr);
  align-items: start;
  gap: 16px;
  margin: 16px auto 0;
  max-width: 1080px;
}

.editor-page :where(button, label, input, select, div, h2) {
  min-width: 0;
}
.editor-page button {
  min-height: 44px;
}
.editor-page button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.overview, .feedback, .mobile-fund-pills {
  grid-column: 1 / -1;
}

.mobile-fund-pills {
  display: none;
}

.overview {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-elevated);
}

.summary {
  color: #f6fff9;
  padding: 20px 22px;
  position: relative;
  isolation: isolate;
  overflow: hidden;
  background: var(--hero-gradient);
}

.summary-top, .connection, .pool label, .pool .amount-field, .primary, .secondary, .danger,
.dialog-top, .auth-actions, .fund-title {
  display: flex;
  align-items: center;
  gap: 7px;
}
.summary-top, .dialog-top {
  justify-content: space-between;
}

h1 {
  font-size: 13px;
  font-weight: 560;
  color: rgba(214, 245, 234, 0.84);
}

.editor-page .connection {
  min-height: 36px;
  border-radius: 999px;
  padding: 0 11px 0 13px;
  color: #f1faf5;
  background: rgba(255, 255, 255, 0.14);
  border: 1px solid rgba(255, 255, 255, 0.22);
  font-size: 12px;
  font-weight: 600;
  gap: 6px;
}
.connection span {
  height: 7px;
  width: 7px;
  border-radius: 50%;
  background: #fbbf24;
}
.connection.connected span {
  background: #4ade80;
}

.total {
  display: block;
  font-family: var(--font-num);
  font-size: 31px;
  line-height: 1.15;
  letter-spacing: -0.02em;
  font-weight: 760;
  margin-top: 6px;
  overflow-wrap: anywhere;
}

.stats-line, .position, .fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.stats-line {
  margin-top: 16px;
  color: rgba(214, 245, 234, 0.82);
  font-size: 12.5px;
}
.stats-line div + div {
  padding-left: 16px;
  border-left: 1px solid rgba(255, 255, 255, 0.2);
}
.stats-line b, .position b {
  display: block;
  font-family: var(--font-num);
  font-size: 16.5px;
  margin-top: 3px;
  font-weight: 700;
  overflow-wrap: anywhere;
}
.stats-line b {
  color: #fff;
}
.hero-up {
  color: #fda4af !important;
}
.hero-down {
  color: #6ee7b7 !important;
}

.pool {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
  align-items: center;
  align-content: center;
  padding: 20px 22px;
  background: var(--surface);
}
.pool label {
  grid-column: 1 / -1;
  font-size: 14px;
  font-weight: 680;
  color: var(--ink);
}

.amount-field, input {
  font-family: var(--font-num);
  font-size: 16px;
  font-weight: 600;
  color: var(--ink);
  border: 1px solid var(--line-strong);
  background: var(--surface);
  min-height: 46px;
  width: 100%;
  border-radius: 12px;
  padding: 9px 12px;
  scroll-margin-block: 82px;
}
.amount-field {
  padding: 0 12px;
}
.amount-field span {
  color: var(--soft);
}
.amount-field input {
  flex: 1;
  border: 0;
  min-height: 42px;
  padding: 0;
  outline: none;
}
input:focus, .amount-field:focus-within {
  border-color: var(--brand);
  box-shadow: 0 0 0 3px rgba(11, 110, 91, 0.12);
  outline: none;
}
.amount-field input:focus {
  box-shadow: none;
}
input::placeholder {
  font-family: var(--font-sans);
  font-weight: 450;
  color: var(--muted);
}

.secondary, .primary, .danger {
  justify-content: center;
  padding: 9px 16px;
  border-radius: 12px;
  font-size: 14px;
  font-weight: 680;
}
.primary {
  width: 100%;
  background: var(--brand);
  color: #fff;
  font-size: 15px;
  min-height: 48px;
  box-shadow: 0 4px 12px rgba(11, 110, 91, 0.2);
}
.primary.redeem {
  background: #059669;
}
.secondary {
  background: var(--brand-soft);
  color: var(--brand);
}
.danger {
  width: 100%;
  background: var(--up-bg);
  border: 1px solid var(--up-border);
  color: var(--up);
}

.feedback {
  padding: 12px 15px;
  background: var(--brand-soft);
  border-radius: 13px;
  color: var(--brand-dark);
  font-size: 13px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.feedback.error {
  background: var(--up-bg);
  border: 1px solid var(--up-border);
  color: #991b1b;
}
.feedback button {
  font-weight: 680;
  text-decoration: underline;
  min-height: 32px;
}

.funds h2 {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 18px;
  font-size: 15.5px;
}
.funds button {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 15px;
  align-items: center;
  gap: 8px;
  width: 100%;
  text-align: left;
  padding: 14px 18px;
  border-top: 1px solid var(--line);
}
.funds button[aria-pressed='true'] {
  background: var(--surface-tinted);
  box-shadow: inset 3px 0 var(--brand);
  color: var(--brand-dark);
}
.funds strong, .funds b {
  font-size: 14px;
  font-weight: 650;
}
.funds b {
  font-family: var(--font-num);
}
.funds small {
  display: block;
  font-family: var(--font-num);
  margin-top: 2px;
}

.editor {
  padding: 20px 22px;
}
.fund-title {
  flex-wrap: wrap;
  gap: 8px;
}
.fund-title h2 {
  font-size: 19px;
}
.badge {
  font-size: 12px;
  border-radius: 999px;
  padding: 3px 10px;
  font-weight: 680;
}
.picker {
  display: none;
}
.metadata {
  font-size: 12px;
  color: var(--soft);
  margin-top: 5px;
}
.position {
  grid-template-columns: 1.2fr 1fr 1fr;
  margin: 14px 0 18px;
  font-size: 12px;
  color: var(--soft);
  background: var(--surface-subtle);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 13px 14px;
}
.position b {
  font-size: 15.5px;
  color: var(--ink);
}

.switch {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border-radius: 13px;
  padding: 4px;
  gap: 4px;
  background: var(--surface-subtle);
  border: 1px solid var(--line);
}
.switch button {
  display: block;
  min-height: 38px;
  border-radius: 9px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--soft);
}
.switch button[aria-pressed='true'] {
  background: var(--surface);
  box-shadow: 0 2px 6px rgba(15, 31, 28, 0.08);
  color: var(--brand);
  font-weight: 700;
}

.operation {
  margin-top: 16px;
}
.unpaid-box {
  padding: 13px 14px;
  border-radius: var(--radius-md);
  background: var(--surface-subtle);
  border: 1px solid var(--line);
  margin-bottom: 14px;
}
.pay-btn {
  width: 100%;
  margin-top: 10px;
}
.operation label {
  display: block;
  font-size: 13px;
  color: var(--ink-secondary);
  font-weight: 600;
}
.operation label > input {
  margin-top: 6px;
}
.fields + .fields {
  margin-top: 12px;
}
.fields label span, .token-field span {
  display: block;
  font-size: 12.5px;
  color: var(--ink-secondary);
  font-weight: 600;
  margin-bottom: 6px;
}
.fields input[type='date'] {
  min-width: 0;
  max-width: 100%;
}
.pending {
  display: grid;
  gap: 10px;
}
.pending strong {
  color: var(--brand);
}
.hint, .notice {
  font-size: 12px;
  line-height: 1.6;
  color: var(--soft);
}
.hint {
  margin: 10px 0 14px;
}
.notice {
  text-align: center;
  margin-top: 12px;
}
.reset {
  margin-top: 10px;
  font-size: 13px;
}
.reset summary {
  padding: 8px 0;
  color: var(--up);
}

.dialog-top {
  background: var(--surface);
  position: sticky;
  top: 0;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
}
.token-field {
  display: block;
  margin-top: 12px;
}
.auth-actions {
  margin-top: 12px;
  flex-wrap: wrap;
}
.auth-actions .primary {
  flex: 1 1 120px;
}
.err-msg {
  color: var(--up);
  font-weight: 600;
}

@media (max-width: 960px) {
  .editor-page {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    margin-top: 12px;
  }
  .overview {
    grid-template-columns: minmax(0, 1fr);
  }
  .summary {
    padding: 16px 16px 15px;
  }
  .total {
    font-size: 28px;
  }
  .pool {
    padding: 13px 16px;
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 10px;
  }
  .pool label {
    grid-column: auto;
    font-size: 13.5px;
  }
  .funds {
    display: none;
  }
  .mobile-fund-pills {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 6px;
  }
  .mfp-btn {
    min-height: 50px !important;
    padding: 6px 4px;
    border-radius: 14px;
    background: var(--surface);
    border: 1px solid var(--line);
    box-shadow: var(--shadow-card);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
  }
  .mfp-btn b {
    font-size: 13px;
    color: var(--ink);
  }
  .mfp-btn small {
    font-family: var(--font-num);
    font-size: 10.5px;
    color: var(--soft);
  }
  .mfp-btn.active {
    background: var(--brand-dark);
    border-color: var(--brand-dark);
    color: #fff;
  }
  .mfp-btn.active b,
  .mfp-btn.active small {
    color: #fff;
  }
  .editor {
    padding: 16px 15px;
  }
  .fund-title {
    position: relative;
    padding-right: 68px;
  }
  .fund-title h2 {
    font-size: 17px;
  }
  .picker {
    display: flex;
    align-items: center;
    gap: 2px;
    position: absolute;
    right: 0;
    top: -6px;
    min-height: 40px;
    font-size: 12.5px;
    font-weight: 650;
    color: var(--brand);
  }
  .picker select {
    position: absolute;
    inset: 0;
    opacity: 0;
    width: 100%;
    height: 100%;
    font-size: 16px;
    cursor: pointer;
  }
}

@media (max-width: 380px) {
  .pool label svg {
    display: none;
  }
  .position {
    padding: 11px 10px;
    gap: 8px;
  }
  .position b {
    font-size: 14px;
  }
  .fields {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
}
</style>
