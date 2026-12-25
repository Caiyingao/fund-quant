import { recordBrowser } from './browserHealth'
import rules from './params.json' with { type: 'json' }
import { computed, onMounted, shallowRef } from 'vue'
import type { EpisodeState, Fund, HoldingData, HoldingLot, PoolDraw } from './report'

export const TRACKING_START = '2026-12-23'
const TOKEN_KEY = 'fundquant.Caiyingao.fund-quant.session'
const CONTENTS = 'https://api.github.com/repos/Caiyingao/fund-quant/contents/backend/holdings.json'
export const FUND_CODES = ['024481', '020900', '017470', '007491', '016874']
const FEE30_CODES = new Set(['024481', '007491', '016874'])

export interface PendingOrder {
  side: 'buy' | 'sell'
  amount: number
  day: string
  tier: 'stable' | 'strong' | null
}

export interface HoldingsFileEntry {
  executions?: { day: string; applied?: string; pricing?: string; paid?: string; side: 'buy' | 'sell'; amount: number; shares: number }[]
  amount: number
  returnPct: number
  extraCash: number
  armed?: boolean
  peakProfit?: number
  halfDone?: boolean
  episode?: EpisodeState
  lots: HoldingLot[]
  pending?: PendingOrder
}

export interface HoldingsFile {
  asOf: string
  cashPool?: number
  poolDraws?: PoolDraw[]
  note: string
  funds: Record<string, HoldingsFileEntry>
}

const round2 = (n: number) => Math.round(n * 100) / 100

function daysBetween(startIso: string, endIso: string): number {
  const a = Date.parse(startIso.slice(0, 10) + 'T00:00:00Z')
  const b = Date.parse(endIso.slice(0, 10) + 'T00:00:00Z')
  return Math.floor((b - a) / 86400000)
}

function addDays(iso: string, days: number): string {
  const ms = Date.parse(iso.slice(0, 10) + 'T00:00:00Z') + days * 86400000
  return new Date(ms).toISOString().slice(0, 10)
}

export function lotFeeRate(code: string, confirmDate: string, evalDate: string): number {
  const days = daysBetween(confirmDate, evalDate)
  if (days < 7) return 0.015
  if (days < 30 && FEE30_CODES.has(code)) return 0.005
  return 0
}

export function analyzeLots(code: string, lots: HoldingLot[], nav: number, evalDate: string) {
  let freeSh = 0
  let fee05Sh = 0
  let fee15Sh = 0
  let totalSh = 0
  let totalCost = 0
  let netVal = 0
  let totalFee = 0
  let uncertainShares = 0
  let minimumFee = 0
  let earliestUnlock: string | null = null

  for (const lot of lots) {
    const sh = Math.max(0, Number(lot.shares) || 0)
    const c = Math.max(0, Number(lot.cost) || 0)
    const cd = lot.confirmDate ?? lot.heldBy ?? evalDate
    if (sh <= 0) continue
    const fr = lotFeeRate(code, cd, evalDate)
    const gross = sh * nav
    const fee = gross * fr
    totalSh += sh
    totalCost += c
    netVal += gross - fee
    totalFee += fee
    // An opening lot was already held by this date. Use the maximum possible fee for decisions.
    if (lot.confirmDate === null && fee > 0) uncertainShares += sh
    else minimumFee += fee
    if (fr >= 0.014) {
      fee15Sh += sh
      const unlock = addDays(cd, 7)
      if (unlock > evalDate && (!earliestUnlock || unlock < earliestUnlock)) {
        earliestUnlock = unlock
      }
    } else if (fr > 0) {
      fee05Sh += sh
    } else {
      freeSh += sh
    }
  }

  const grossVal = round2(totalSh * nav)
  netVal = round2(netVal)
  totalCost = round2(totalCost)
  const netProfit = round2(netVal - totalCost)
  const profit = round2(grossVal - totalCost)
  const netReturnPct = totalSh > 0 && totalCost > 0 ? Math.round((netVal / totalCost - 1) * 10000) / 100 : null
  const returnPct = totalSh > 0 && totalCost > 0 ? Math.round((grossVal / totalCost - 1) * 10000) / 100 : null
  return {
    shares: round2(totalSh),
    cost: totalCost,
    amount: grossVal,
    netValue: netVal,
    estimatedFee: round2(totalFee),
    uncertainShares: round2(uncertainShares),
    minimumFee: round2(minimumFee),
    profit,
    netProfit,
    returnPct,
    netReturnPct,
    freeShares: round2(freeSh),
    fee05Shares: round2(fee05Sh),
    fee15Shares: round2(fee15Sh),
    fee15UnlockDate: earliestUnlock,
  }
}

function replayArm(
  lots: HoldingLot[],
  series: Fund['series'],
  code: string,
  seedArmed: boolean,
  seedPeak: number,
  seedHalf: boolean,
) {
  if (!lots.length || !series.length) return { armed: false, peakProfit: 0, halfDone: false }
  const cost = lots.reduce((s, l) => s + Math.max(0, Number(l.cost) || 0), 0)
  if (cost <= 0) return { armed: false, peakProfit: 0, halfDone: false }
  const since = lots.reduce((day, lot) => lot.confirmDate && lot.confirmDate > day ? lot.confirmDate : day, TRACKING_START)
  let armed = Boolean(seedArmed)
  let peak = Number(seedPeak) || 0
  let halfDone = Boolean(seedHalf)
  for (const row of series) {
    const day = row[0]
    if (day < since) continue
    const nav = row[1]
    let netVal = 0
    for (const l of lots) {
      const sh = Math.max(0, Number(l.shares) || 0)
      if (sh <= 0) continue
      netVal += sh * nav * (1 - lotFeeRate(code, l.confirmDate ?? l.heldBy ?? day, day))
    }
    const p = netVal - cost
    if (p < 0) {
      armed = false
      peak = 0
      halfDone = false
    } else if (p >= (rules.armReturnPct / 100) * cost) {
      armed = true
    }
    if (armed) peak = Math.max(peak, p)
  }
  return { armed, peakProfit: round2(peak), halfDone }
}

export function resolveUserHolding(fund: Fund, portfolio: HoldingsFile | null): HoldingData {
  const entry: Partial<HoldingsFileEntry> = portfolio?.funds[fund.code] ?? {}
  const latestNav = fund.series.at(-1)![1]
  const lots = entry.lots ?? []
  const metrics = analyzeLots(fund.code, lots, latestNav, fund.forDay)
  const breakevenPct = metrics.netValue > 0 && metrics.cost > metrics.netValue
    ? Math.round((metrics.cost / metrics.netValue - 1) * 10000) / 100
    : 0
  const replayed = replayArm(
    lots,
    fund.series,
    fund.code,
    Boolean(entry.armed),
    Number(entry.peakProfit) || 0,
    Boolean(entry.halfDone),
  )
  return {
    asOf: portfolio?.asOf ?? TRACKING_START,
    lots,
    armed: replayed.armed,
    peakProfit: replayed.peakProfit,
    halfDone: replayed.halfDone,
    episode: entry.episode ?? { id: 0, buys: 0, addDone: false, lastNav: 0, lastBuyDay: '' },
    breakevenPct,
    extraCash: Math.max(0, round2(Number(entry.extraCash) || 0)),
    ...metrics,
  }
}

export function calibrateLots(
  existingLots: HoldingLot[],
  confirmDate: string,
  targetShares: number,
  targetCost: number,
): HoldingLot[] {
  if (targetShares <= 0.005) return []
  const cleaned = existingLots
    .filter(l => l.shares >= 0.01)
    .map(l => ({ ...l, shares: round2(l.shares), cost: round2(l.cost) }))
  const oldTotal = round2(cleaned.reduce((s, l) => s + l.shares, 0))
  let adjusted: Omit<HoldingLot, 'cost'>[] = []

  if (!cleaned.length) {
    adjusted = [{ confirmDate, shares: round2(targetShares) }]
  } else if (targetShares > oldTotal + 0.005) {
    adjusted = [
      ...cleaned,
      { confirmDate, shares: round2(targetShares - oldTotal) },
    ]
  } else if (targetShares < oldTotal - 0.005) {
    // P1-3: reduced shares consume oldest lots FIFO, preserving remaining recent lots' confirmDates
    let toRemove = round2(oldTotal - targetShares)
    for (const lot of cleaned) {
      if (toRemove <= 0.005) {
        adjusted.push(lot)
        continue
      }
      const take = Math.min(lot.shares, toRemove)
      toRemove = round2(toRemove - take)
      if (lot.shares - take > 0.005) {
        adjusted.push({ ...lot, shares: round2(lot.shares - take) })
      }
    }
  } else {
    adjusted = cleaned
  }

  // P0-1: always distribute total cost across lots by weighted average cost (matching Alipay)
  const finalTotal = adjusted.reduce((s, l) => s + l.shares, 0)
  const avg = finalTotal > 0 ? Math.max(0, targetCost) / finalTotal : 0
  const result = adjusted.map(l => ({
    ...l,
    shares: round2(l.shares),
    cost: round2(l.shares * avg),
  }))
  const remainder = targetCost - result.reduce((sum, lot) => sum + lot.cost, 0)
  const largest = result.reduce((a, b) => a.shares >= b.shares ? a : b)
  largest.cost = round2(largest.cost + remainder)
  return result
}

export function beijingDay() {
  return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
}

export function validDay(value: string) {
  const ms = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value && value <= beijingDay()
}

export function parsePortfolio(raw: unknown): HoldingsFile {
  const file = raw as HoldingsFile
  const nonnegative = (v: number) => Number.isFinite(v) && v >= 0
  const valid = file && validDay(file.asOf) && file.asOf >= TRACKING_START && typeof file.note === 'string' &&
    nonnegative(file.cashPool!) && Array.isArray(file.poolDraws) &&
    (file.poolDraws ?? []).every(d => validDay(d.day) && nonnegative(d.amount)) &&
    file.funds && !Array.isArray(file.funds) && typeof file.funds === 'object' &&
    Object.keys(file.funds).length === FUND_CODES.length && FUND_CODES.every(code => file.funds[code]) &&
    Object.entries(file.funds).every(([code, entry]) => {
      const pending = entry.pending
      const ep = entry.episode
      return /^\d{6}$/.test(code) && nonnegative(entry.amount) && Number.isFinite(entry.returnPct) &&
        nonnegative(entry.extraCash) && nonnegative(entry.peakProfit ?? 0) &&
        typeof (entry.armed ?? false) === 'boolean' && typeof (entry.halfDone ?? false) === 'boolean' &&
        (!ep || (nonnegative(ep.id) && nonnegative(ep.buys) && nonnegative(ep.lastNav) &&
          typeof ep.addDone === 'boolean' && (!ep.lastBuyDay || validDay(ep.lastBuyDay)))) &&
        (!pending || (['buy', 'sell'].includes(pending.side) && validDay(pending.day) &&
          nonnegative(pending.amount) && pending.amount > 0 && [null, 'strong', 'stable'].includes(pending.tier))) &&
        (entry.executions === undefined || (Array.isArray(entry.executions) && entry.executions.every(t =>
          t && validDay(t.day) &&
          (t.applied === undefined || validDay(t.applied) && t.applied <= t.day) &&
          (t.pricing === undefined || validDay(t.pricing) && t.pricing <= t.day && (!t.applied || t.pricing >= t.applied)) &&
          (t.paid === undefined || t.side === 'sell' && validDay(t.paid) && t.paid >= t.day) &&
          ['buy', 'sell'].includes(t.side) && nonnegative(t.amount) && t.amount > 0 &&
          nonnegative(t.shares) && t.shares > 0))) &&
        Array.isArray(entry.lots) && (!entry.amount || entry.lots.length > 0) &&
        entry.lots.every(l => nonnegative(l.shares) && l.shares >= 0.01 && nonnegative(l.cost) &&
          (l.confirmDate === null ? !!l.heldBy && validDay(l.heldBy) : validDay(l.confirmDate)))
    })
  if (!valid) throw new Error('持仓文件格式不正确')
  return file
}


function apiError(status: number) {
  if (status === 401) return 'GitHub 令牌无效或已过期，请重新授权。'
  if (status === 403 || status === 429) return 'GitHub 限制访问，请检查仓库权限或稍后重试。'
  if (status === 409 || status === 422) return '持仓已变更或提交被拒绝。请下拉刷新，核对后再保存。'
  return 'GitHub 请求失败（' + status + '）'
}

const LIMIT_KEY = 'fundquant.Caiyingao.fund-quant.retry'
export const VERIFY_MS = 5 * 60_000

function readCooldown() {
  try {
    const until = Number(localStorage.getItem(LIMIT_KEY))
    return Number.isFinite(new Date(until).getTime()) ? until : 0
  } catch { return 0 }
}

export function retryTime(headers: Headers, now: number, backoff: number) {
  const retry = headers.get('retry-after')
  const wait = retry && /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry ?? '')
  const reset = headers.get('x-ratelimit-remaining') === '0'
    ? Number(headers.get('x-ratelimit-reset')) * 1000 : 0
  const earliest = Math.max(Number.isFinite(wait) ? wait : 0, reset || 0)
  return earliest > now ? earliest + 1000 : now + backoff
}

export function usePortfolio() {
  const remote = shallowRef<HoldingsFile | null>(null)
  const version = shallowRef('')
  const saving = shallowRef(false)
  const reading = shallowRef(false)
  const readError = shallowRef('')
  const saveError = shallowRef('')
  const token = shallowRef('')
  const authorized = computed(() => !!token.value)
  const verifiedAt = shallowRef(0)
  const checkedAt = computed(() => verifiedAt.value ? new Date(verifiedAt.value + 28800000).toISOString().slice(11, 19) : '')
  let cooldown = readCooldown()
  let backoff = 60_000
  let nextRead = 0

  function limitNotice() {
    const when = new Date(cooldown + 28800000).toISOString().slice(11, 19)
    return 'GitHub 持仓读取受限，' + when + ' 后可重试。持仓仅供参考，暂停交易提示与保存。'
  }

  function authorize(value: string) {
    const key = value.trim()
    if (key && !/^github_pat_[A-Za-z0-9_]+$/.test(key)) {
      saveError.value = '请输入 GitHub 细粒度个人访问令牌。'
      return false
    }
    try {
      if (key) sessionStorage.setItem(TOKEN_KEY, key)
      else sessionStorage.removeItem(TOKEN_KEY)
    } catch {
      saveError.value = '浏览器禁止会话存储，请允许后重试。'
      return false
    }
    token.value = key
    saveError.value = ''
    return true
  }

  async function sync(manual = false, generated = 0) {
    const now = Date.now()
    if (saving.value || reading.value || now < nextRead) return
    if (!manual && !readError.value && verifiedAt.value >= generated && now - verifiedAt.value < VERIFY_MS) return
    cooldown = Math.max(cooldown, readCooldown())
    if (now < cooldown) {
      readError.value = limitNotice()
      return
    }
    reading.value = true
    nextRead = now + 30_000
    try {
      // A stable URL permits HTTP revalidation. The write token never accompanies a read.
      const response = await fetch(CONTENTS + '?ref=main', {
        cache: 'no-cache', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000),
      })
      if (response.status === 403 || response.status === 429) {
        recordBrowser('GitHub 持仓读取', false)
        cooldown = retryTime(response.headers, Date.now(), backoff)
        backoff = Math.min(15 * 60_000, backoff * 2)
        try { localStorage.setItem(LIMIT_KEY, String(cooldown)) } catch { /* In-memory delay still applies. */ }
        readError.value = limitNotice()
        return
      }
      if (!response.ok) throw new Error(apiError(response.status))
      const file = await response.json()
      if (file.encoding !== 'base64' || !file.sha || typeof file.content !== 'string') throw new Error()
      if (version.value !== file.sha) {
        const bytes = Uint8Array.from(atob(file.content), c => c.charCodeAt(0))
        remote.value = parsePortfolio(JSON.parse(new TextDecoder().decode(bytes)))
        version.value = file.sha
        saveError.value = ''
      }
      verifiedAt.value = Date.now()
      recordBrowser('GitHub 持仓读取', true)
      readError.value = ''
      backoff = 60_000
    } catch {
      recordBrowser('GitHub 持仓读取', false)
      nextRead = Date.now() + 60_000
      readError.value = '持仓核对失败，暂用上次记录。暂停交易提示与保存，稍后自动重试。'
    } finally {
      reading.value = false
    }
  }

  async function save(payload: HoldingsFile, baseVersion: string): Promise<boolean> {
    if (saving.value) return false
    if (Date.now() - verifiedAt.value >= VERIFY_MS) {
      saveError.value = '持仓核对已过期，请先下拉刷新。'
      return false
    }
    if (!authorized.value || !baseVersion || version.value !== baseVersion || readError.value || reading.value) {
      saveError.value = '暂时无法提交，请检查授权并刷新持仓。'
      return false
    }
    saving.value = true
    saveError.value = ''
    try {
      const raw = JSON.stringify(parsePortfolio(payload), null, 2) + '\n'
      const bytes = new TextEncoder().encode(raw)
      let text = ''
      for (const byte of bytes) text += String.fromCharCode(byte)
      const response = await fetch(CONTENTS, {
        method: 'PUT', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', Authorization: 'Bearer ' + token.value },
        body: JSON.stringify({ branch: 'main', sha: baseVersion, message: 'Update confirmed portfolio and pending transactions', content: btoa(text) }),
      })
      if (!response.ok) {
        recordBrowser('GitHub 持仓保存', false)
        if (response.status === 401) authorize('')
        saveError.value = apiError(response.status)
        if (response.status === 409 || response.status === 422) readError.value = '请刷新并核对 GitHub 最新持仓，未覆盖远端数据。'
        return false
      }
      const result = await response.json()
      if (!result.content?.sha) throw new Error()
      recordBrowser('GitHub 持仓保存', true)
      version.value = result.content.sha
      remote.value = payload
      verifiedAt.value = Date.now()
      return true
    } catch {
      recordBrowser('GitHub 持仓保存', false)
      readError.value = '未收到保存确认，请先下拉刷新核对 GitHub，避免重复记账。'
      return false
    } finally {
      saving.value = false
    }
  }

  onMounted(() => {
    try { token.value = sessionStorage.getItem(TOKEN_KEY) ?? '' } catch { token.value = '' }
  })
  return { remote, version, readError, saveError, reading, saving, checkedAt, verifiedAt, authorized, authorize, save, sync }
}
