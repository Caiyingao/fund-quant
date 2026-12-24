<script setup lang="ts">
import { computed, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { ChevronDown, ChevronRight, Wallet, X, Download, KeyRound } from '@lucide/vue'
import { last, money, pct, price, signedMoney, type Fund } from './report'
import type { DecisionRow } from './conditions'
import { beijingDay, validDay, calibrateLots, resolveUserHolding, TRACKING_START,
  type HoldingsFile, type HoldingsFileEntry } from './portfolio'

const props = defineProps<{
  funds: Fund[]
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
      confirmDay: prev?.confirmDay ?? '',
      calibratedShares: h.shares.toFixed(2),
      openingDay: '', addedDay: '',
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

async function saveEntry(entry?: HoldingsFileEntry, pool = Number(cashPoolInput.value), draw = 0) {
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
  if (entry) funds[fund.value.code] = entry
  const poolDraws = [...(props.portfolio?.poolDraws ?? [])]
  if (draw > 0) poolDraws.push({ day: beijingDay(), amount: draw })
  // Values are convenient snapshots. Shares and costs come only from confirmed lots.
  for (const f of props.funds) {
    const e = funds[f.code]
    const shares = e.lots.reduce((sum, lot) => sum + lot.shares, 0)
    const cost = e.lots.reduce((sum, lot) => sum + lot.cost, 0)
    const amount = cents(shares * last(f)[1])
    funds[f.code] = { ...e, amount, returnPct: cost > 0 ? cents((amount / cost - 1) * 100) : 0 }
  }
  submitting.value = true
  const saved = await props.save({
    asOf: beijingDay(), funds, cashPool: cents(pool), poolDraws,
    note: '按已确认份额记账，市值和收益按最新正式净值重算。',
  }, baseVersion.value)
  submitting.value = false
  if (saved) syncDrafts()
  return saved
}

async function saveCash() {
  if (await saveEntry()) showToast('现金池已保存到 GitHub')
}

async function recordPending() {
  const code = fund.value.code
  const amount = cents(Number(draft.value.quickAmount[side.value]))
  if (pending.value || !Number.isFinite(amount) || amount <= 0) return showToast('请填写有效金额')
  if (side.value === 'sell' && !current.value.holding.shares) return showToast('当前没有可减仓份额')
  const entry = props.portfolio?.funds[code] ?? { amount: 0, returnPct: 0, extraCash: 0, lots: [] }
  if (await saveEntry({ ...entry, pending: { side: side.value, amount, day: beijingDay(), tier: current.value.dcaTier } })) {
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
    amount: value, returnPct: cost > 0 ? cents((value / cost - 1) * 100) : 0,
    lots, episode, extraCash: h.extraCash, armed: nextShares > 0 && h.armed,
    peakProfit: nextShares > 0 ? h.peakProfit : 0,
    halfDone: nextShares > 0 && (h.halfDone || (!buy && h.armed && shares >= h.shares * 0.3)),
  }, pool - draw, draw)) {
    draft.value.confirmedShares = ''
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
  lots.sort((a,b) => (a.confirmDate ?? '').localeCompare(b.confirmDate ?? ''))
  if (await saveEntry({ amount: navAmount, returnPct: cents((navAmount / cost - 1) * 100), extraCash, lots,
    armed: h.armed, peakProfit: h.peakProfit, halfDone: h.halfDone, episode: h.episode })) showToast('已校准并保存到 GitHub')
}

async function clearPosition() {
  if (window.confirm('确定清零这只基金的 GitHub 持仓？')) {
    if (await saveEntry({ amount: 0, returnPct: 0, extraCash: 0, lots: [] })) showToast('已清零并同步至 GitHub')
  }
}

function downloadBackup() {
  if (!props.portfolio) return
  const url = URL.createObjectURL(new Blob([JSON.stringify(props.portfolio, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'holdings.local-' + beijingDay() + '.json'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const rowMap = computed(() => Object.fromEntries(props.rows.map(r => [r.fund.code, r])))

const selectedCode = shallowRef(props.funds[0]?.code)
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
  <section class="editor-page" aria-label="编辑持仓">
    <section class="panel overview">
      <div class="summary">
        <div class="summary-top">
          <h1>持仓总市值（元）</h1>
          <button type="button" class="connection" :class="{ connected: authorized }" :disabled="saving" @click="settings?.showModal()">
            <span aria-hidden="true"></span>{{ authorized ? '编辑授权' : '授权编辑' }}<ChevronRight :size="14"/>
          </button>
        </div>
        <strong class="total">{{ money(totals.amount) }}</strong>
        <div class="stats-line">
          <div>估算总成本<b>{{ money(totals.cost) }}</b></div>
          <div>累计盈亏 <span v-if="totals.ret !== null">{{ pct(totals.ret, 1) }}</span>
            <b :class="totals.profit < 0 ? 'loss' : 'gain'">{{ signedMoney(totals.profit) }}</b>
          </div>
        </div>
      </div>
      <div class="pool" :inert="saving" @input="editing = true">
        <label for="cash"><Wallet :size="17"/>现金池</label>
        <div class="amount-field">
          <span>¥</span>
          <input id="cash" v-model="cashPoolInput" type="number" min="0" step="0.01" inputmode="decimal" aria-label="现金池余额（元）"/>
        </div>
        <button class="secondary" type="button" :disabled="blocked" @click="saveCash">保存余额</button>
      </div>
    </section>
    <div v-if="conflict" class="feedback error" role="alert">
      GitHub 持仓已变化，当前草稿没有提交。
      <button type="button" @click="reloadDrafts">载入新持仓</button>
    </div>
    <div v-else-if="saving || saveError || toast" class="feedback" :class="{ error: !!saveError }" role="status">
      {{ saving ? '正在保存到 GitHub…' : saveError || toast }}
      <button v-if="saveError && !saving" type="button" @click="settings?.showModal()">检查授权</button>
    </div>
    <nav :inert="saving" class="panel funds" aria-label="选择编辑的基金">
      <h2>我的基金 <small>{{ funds.length }} 只</small></h2>
      <button v-for="r in rows" :key="r.fund.code" type="button" :aria-pressed="fund.code === r.fund.code"
        @click="selectedCode = r.fund.code">
        <span><strong>{{ r.name }}</strong><small>{{ r.fund.code }}</small></span>
        <b>{{ money(r.holding.amount) }}</b>
        <ChevronRight :size="16"/>
      </button>
    </nav>

    <article v-if="fund && draft && current" class="panel editor" :inert="saving" @input="markEdited">
      <div class="fund-title">
        <h2>{{ current.name }}</h2>
        <span class="badge" :class="'v-' + current.verdict">{{ current.verdictLabel }}</span>
        <label class="picker">
          <span>切换基金</span><ChevronDown :size="16"/>
          <select v-model="selectedCode" aria-label="切换基金">
            <option v-for="r in rows" :key="r.fund.code" :value="r.fund.code">{{ r.name }} · {{ r.fund.code }}</option>
          </select>
        </label>
      </div>
      <p class="metadata">{{ fund.code }}　{{ fund.latest.slice(5) }} 净值 {{ price(last(fund)[1]) }} · {{ pending ? '交易待确认' : current.holding.shares ? '持有中' : '暂无持仓' }}</p>
      <div class="position">
        <div>持有金额<b>{{ money(current.holding.amount) }}</b></div>
        <div>持有份额<b>{{ current.holding.shares.toFixed(2) }}</b></div>
        <div v-if="current.holding.uncertainShares">原份额费率<b>0～0.5%</b></div>
        <div v-else>免赎回费份额<b>{{ current.holding.freeShares.toFixed(2) }}</b></div>
      </div>

      <p v-if="openingPeriod" class="hint">自 {{ TRACKING_START }} 开始跟踪。{{ openingPeriod }}新增份额单独计时。</p>
      <div v-if="pending" class="operation pending">
        <strong>{{ pending.side === 'buy' ? '定投' : '减仓' }}待确认 · {{ money(pending.amount) }}</strong>
        <p class="hint">登记于 {{ pending.day }}。收到支付宝确认后再入账。</p>
        <div class="fields">
          <label>实际金额（元）<input type="number" min="0" step="0.01" inputmode="decimal" v-model="draft.quickAmount[pending.side]" :placeholder="String(pending.amount)"/></label>
          <label>实际确认份额<input type="number" min="0" step="0.01" inputmode="decimal" v-model="draft.confirmedShares" placeholder="按成交记录填写"/></label>
          <label>确认日<input type="date" v-model="draft.confirmDay" :min="pending.day" :max="beijingDay()"/></label>
        </div>
        <p class="hint">{{ pending.side === 'buy' ? '确认时优先扣现金池，不足部分视作外部投入。' : '按实际份额扣减，赎回款不自动转入现金池。' }}</p>
        <button type="button" class="primary" :disabled="blocked" @click="confirmOrder">确认入账</button>
        <button type="button" class="secondary" :disabled="blocked" @click="cancelPending">撤销待确认记录</button>
      </div>
      <template v-else>
        <div class="switch" role="group" aria-label="编辑方式">
          <button v-for="mode in modes" :key="mode.key" type="button" :class="mode.key"
            :aria-pressed="mode.key === (calibrating ? 'calibrate' : side)" @click="chooseMode(mode.key)">{{ mode.label }}</button>
        </div>
        <div v-if="!calibrating" :key="fund.code + side" class="operation">
          <label>{{ side === 'buy' ? '定投金额' : '减仓金额' }}（元）
            <input v-model="draft.quickAmount[side]" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00"/>
          </label>
          <p class="hint">在支付宝提交后登记。确认前不改份额或成本，同一只基金暂停新建议。</p>
          <button class="primary" type="button" :class="{ redeem: side === 'sell' }" :disabled="blocked" @click="recordPending">已提交，记为待确认</button>
        </div>

        <div v-else :key="'calibrate-' + fund.code" class="operation">
          <div class="fields">
            <label>
              <span>持有金额（元）</span>
              <input v-model="draft.amount" type="number" min="0" step="0.01" inputmode="decimal" @input="onAmountOrRetChange(fund.code)"/>
            </label>
            <label>
              <span>持有收益率（%）</span>
              <input v-model="draft.returnPct" type="number" step="0.01" min="-99" max="999" inputmode="decimal" @input="onAmountOrRetChange(fund.code)"/>
            </label>
            <label>
              <span>持有收益（元）</span>
              <input v-model="draft.profit" type="number" step="0.01" inputmode="decimal" @input="onProfitChange(fund.code)"/>
            </label>
            <label>
              <span>预留加仓金（元）</span>
              <input v-model="draft.extraCash" type="number" min="0" step="100" inputmode="decimal"/>
            </label>
          </div>
          <div class="fields">
            <label>实际总份额<input v-model="draft.calibratedShares" type="number" min="0" step="0.01" inputmode="decimal"/></label>
            <label v-if="Number(draft.calibratedShares) > current.holding.shares">新增份额确认日<input v-model="draft.addedDay" type="date" :max="beijingDay()"/></label>
            <label v-if="openingPeriod">原份额确认日<input v-model="draft.openingDay" type="date" :max="beijingDay()"/></label>
          </div>
          <p class="hint">仅校准这一只。市值按实际份额和最新净值计算，成本按填写金额与收益计算。</p>
          <button class="primary" type="button" :disabled="blocked" @click="submitCalibration">保存校准到 GitHub</button>
          <details class="reset"><summary>清零持仓</summary>
            <button class="danger" type="button" :disabled="blocked" @click="clearPosition">清零{{ current.name }}</button>
          </details>
        </div>
      </template>
      <p v-if="pendingTotal" class="hint">待确认定投共 {{ money(pendingTotal) }}，已预留预算。</p>
      <p class="notice">保存会更新公开 GitHub 持仓，不会在支付宝下单。<span v-if="checkedAt && !readError">上次核对 {{ checkedAt }}</span></p>
    </article>

    <dialog ref="settings" aria-labelledby="sync-title" @close="tokenInput = ''">
      <div class="dialog-top">
        <h2 id="sync-title">GitHub 编辑授权</h2>
        <button class="icon" type="button" aria-label="关闭设置" @click="settings?.close()"><X :size="18"/></button>
      </div>
      <p>查看持仓无需授权。保存时使用细粒度令牌，仅选择 Caiyingao/fund-quant，并将 Contents 设为 Read and write。</p>
      <p><a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">在 GitHub 创建令牌 ↗</a></p>
      <label><span>本次标签页会话内使用</span>
        <input v-model="tokenInput" type="password" autocomplete="off" autocapitalize="off" :spellcheck="false"
          :placeholder="authorized ? '已设置，可在此更换' : '粘贴细粒度令牌'" @keydown.enter.prevent="configureToken"/>
      </label>
      <div class="auth-actions">
        <button class="primary" type="button" :disabled="!tokenInput.trim()" @click="configureToken">
          <KeyRound :size="16"/>{{ authorized ? '更换令牌' : '启用编辑' }}
        </button>
        <button v-if="authorized" class="secondary" type="button" @click="authorize(''); tokenInput = ''">清除令牌</button>
      </div>
      <p v-if="saveError" role="alert">{{ saveError }}</p>
      <p>令牌只发给 GitHub API，不写入仓库。请在可信设备上使用，离开时可手动清除。</p>
      <div class="tools">
        <button type="button" @click="downloadBackup"><Download :size="16"/>导出持仓备份</button>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.editor-page dialog p { margin: 12px 0; line-height: 1.6; }
.fields + .fields { margin-top: 12px; }
.operation label { font-size: 13px; color: #3a5149; font-weight: 550; }
.operation label > input { margin-top: 5px; }
.pending { display: grid; gap: 10px; }
.pending strong { color: var(--teal); }
input[hidden] { display: none; }
.fields input[type=date] { min-width: 0; max-width: 100%; }
.editor-page {
  display:grid;grid-template-columns:minmax(310px, .8fr) minmax(0, 1.35fr);
  align-items:start;gap:18px;margin:20px auto 0;max-width:1060px;
  padding-bottom:env(safe-area-inset-bottom)
}
.editor-page :where(button, label, input, select, div, h2) {min-width:0}
.editor-page button, .tools a {min-height:44px}
.editor-page button:disabled {opacity:.52;cursor:wait}
.overview,.feedback {grid-column:1/-1}
.overview {display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr)}
.summary {
  color:#f6fff9;padding:18px 24px 22px;position:relative;isolation:isolate;overflow:hidden;
  background:linear-gradient(118deg,#103d36 12%,#0e594a 88%,#146951)
}
.summary::after {
  content:'';position:absolute;z-index:-1;inset:0;pointer-events:none;
  background:repeating-radial-gradient(ellipse 54% 119% at 125% -10%,transparent 0 9px,#bdecc519 10px,transparent 11px)
}
.summary-top,.connection,.pool label,.pool .amount-field,.primary,.secondary,.danger,
.dialog-top,.auth-actions,.tools a,.tools button,.fund-title {display:flex;align-items:center;gap:7px}
.summary-top,.dialog-top {justify-content:space-between}
h1 {font-size:14px;font-weight:500;color:#d3e9dd}
.editor-page .connection {
  min-height:40px;border-radius:24px;padding:0 10px 0 13px;color:#f1faf5;
  background:#ffffff14;font-size:12px;gap:5px
}
.connection span {height:7px;width:7px;border-radius:50%;background:#f5c47e}
.connection.connected span {background:#b9ee9f}
.connection.error span {background:#ffa094}
.total {font-size:32px;line-height:1.15;letter-spacing:-.6px;font-weight:630;overflow-wrap:anywhere}
.stats-line,.position,.fields {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.stats-line {margin-top:16px;color:#cce4db;font-size:13px}
.stats-line div+div {padding-left:18px;border-left:1px solid #ffffff33}
.stats-line span {white-space:nowrap}
.stats-line b,.position b {display:block;font-size:17px;margin-top:2px;font-weight:600;overflow-wrap:anywhere}
.stats-line b {color:white}
.stats-line .loss {color:#b9efcf}
.stats-line .gain {color:#ffd0a5}
.pool {
  display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;
  align-items:center;align-content:center;padding:24px
}
.pool.offline .amount-field {grid-column:1/-1}
.pool label {grid-column:1/-1;font-size:15px;font-weight:620}
.amount-field,input {
  font:500 16px/1.4 'Avenir Next','PingFang SC',sans-serif;color:var(--ink);
  border:1px solid #ccdcd4;background:#fff;min-height:46px;width:100%;border-radius:10px;
  padding:9px 11px;scroll-margin-block:82px
}
.amount-field {padding:0 11px}
.amount-field span {color:var(--soft)}
.amount-field input {flex:1;border:0;min-height:42px;padding:0;outline:none}
input:focus,.amount-field:focus-within {outline:2px solid var(--teal);outline-offset:-1px}
.amount-field input:focus {outline:none}
input::placeholder {color:#81958c}
.secondary,.primary,.danger {justify-content:center;padding:9px 15px;border-radius:10px;font-size:14px;font-weight:600}
.primary {width:100%;background:var(--teal);color:white;font-size:15px;min-height:46px}
.primary.redeem {background:#b54031}
.secondary {background:#e6f3ed;color:#09634e}
.danger {background:#fff0ec;color:#af3727}
.feedback {padding:12px 15px;background:#e2f4ea;border-radius:10px;color:#075e49;font-size:13px}
.feedback.error {background:#ffebe7;color:#9e3223}
.feedback a,.feedback button {font-weight:650;text-decoration:underline}
.feedback,dialog,code {overflow-wrap:anywhere}
.funds h2 {display:flex;justify-content:space-between;align-items:center;padding:18px 20px;font-size:16px}
.funds button {
  display:grid;grid-template-columns:minmax(0,1fr) auto 15px;align-items:center;gap:8px;
  width:100%;text-align:left;padding:15px 18px;border-top:1px solid var(--line)
}
.funds button[aria-pressed=true] {background:#eaf6ef;box-shadow:inset 3px 0 var(--teal);color:#095c4c}
.funds strong,.funds b {font-size:14px;font-weight:600}
.funds small {display:block;font-weight:450}
.editor {padding:22px 24px}
.fund-title {flex-wrap:wrap;gap:8px}
.fund-title h2 {font-size:20px}
.badge {font-size:12px;border-radius:6px;padding:3px 7px;font-weight:600}
.picker {display:none}
.metadata {font-size:12px;color:var(--soft);margin-top:4px}
.position {
  grid-template-columns:1.2fr 1fr 1fr;margin:16px 0 20px;
  font-size:13px;color:var(--soft);background:#f5f8f6;border-radius:10px;padding:14px
}
.position b {font-size:16px;color:var(--ink)}
.switch {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border-radius:12px;padding:4px;gap:3px;background:#edf2ef}
.switch button {display:block;border-radius:9px;font-size:14px;font-weight:550;color:#51645d}
.switch button[aria-pressed=true] {background:white;box-shadow:0 1px 5px #173b2b1a;color:#05634f;font-weight:650}
.switch .sell[aria-pressed=true] {color:#b4392e}
.operation {margin-top:18px}
.fields {gap:15px}
.fields label span,dialog label span {display:block;font-size:13px;color:#3a5149;font-weight:550;margin-bottom:6px}
.hint,.notice {font-size:12px;line-height:1.65;color:var(--soft)}
.hint {margin:11px 0 15px}
.notice {text-align:center;margin-top:11px}
.reset {margin-top:8px;font-size:13px}
.reset summary {padding:10px 0;color:#864b40}
dialog {padding:0 20px 18px;max-height:86dvh}
.dialog-top {background:white;position:sticky;top:0;padding:12px 0;border-bottom:1px solid var(--line)}
.dialog-top h2 {font-size:17px}
.auth-actions {margin-top:10px;flex-wrap:wrap}
.auth-actions .primary {flex:1 1 102px;font-size:14px;padding-inline:8px}
.auth-actions button {padding-inline:11px}
.tools {display:grid;border-top:1px solid var(--line);padding-top:9px}
.tools button:first-child {flex-direction:row-reverse}
.tools a,.tools button {justify-content:space-between;font-size:14px;font-weight:550;color:var(--teal)}
@media(hover:hover){
  .primary:hover,.secondary:hover,.connection:hover {filter:brightness(.94)}
  .funds button:hover {background:#f0f8f3}
}
@media(max-width:960px){
  .editor-page {grid-template-columns:minmax(0,1fr);gap:12px;margin-top:12px}
  .overview {grid-template-columns:minmax(0,1fr)}
  .summary {padding:12px 18px 16px}
  .total {font-size:29px}
  .stats-line {margin-top:13px;font-size:12px}
  .stats-line b {font-size:16px}
  .pool {padding:11px 16px;grid-template-columns:auto minmax(0,1fr) auto;gap:10px}
  .pool.offline .amount-field {grid-column:2/-1}
  .pool label {grid-column:auto;font-size:14px}
  .funds {display:none}
  .editor {padding:16px}
  .fund-title {position:relative;padding-right:93px;min-height:30px}
  .fund-title h2 {font-size:17px}
  .picker {
    display:flex;align-items:center;gap:3px;position:absolute;right:0;top:-6px;
    min-height:44px;font-size:13px;font-weight:600;color:var(--teal)
  }
  .picker select {position:absolute;inset:0;opacity:0;width:100%;height:100%;font-size:16px;cursor:pointer}
  .picker:focus-within {outline:2px solid var(--teal);outline-offset:2px;border-radius:6px}
  .metadata {margin-top:2px}
  .position {font-size:12px;gap:8px;padding:11px 10px;margin:12px 0 14px}
  .position b {font-size:15px}
  .operation {margin-top:14px}
  .fields {gap:11px}
  .fields label span {font-size:12.5px}
  .hint {margin:9px 0 12px}
  .switch {padding:3px}
  .switch button {font-size:13px}
  dialog {margin:auto 0 0;max-width:none;width:100%;padding:0 18px calc(16px + env(safe-area-inset-bottom));border-radius:18px 18px 0 0}
}
@media(max-width:420px){
  .editor-page {gap:10px;margin-top:9px}
  .editor,.pool {padding-inline:13px}
  .summary {padding:10px 15px 14px}
  .stats-line div+div {padding-left:12px}
  .stats-line b {font-size:15px}
  .pool {gap:8px}
  .secondary {font-size:13px;padding-inline:10px}
  .position b {font-size:14px}
  .fund-title {padding-right:82px;gap:5px}
  .fund-title h2 {font-size:16px}
  .badge {font-size:11px}
  .fields {gap:10px}
}
@media(max-width:360px){
  .pool label svg {display:none}
  .fund-title h2 {font-size:15px}
  .stats-line b,.position b {font-size:13px}
  .stats-line span {font-size:11px}
  .position {padding-inline:7px;gap:4px}
  .switch button {font-size:12px}
  .fields label span {font-size:12px}
  .fields input {padding-inline:7px}
}
</style>
