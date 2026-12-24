import { shallowRef } from 'vue'
import { last, type EpisodeState, type Fund, type HoldingData, type HoldingLot, type PoolDraw } from './report'

export const TRACKING_START = '2026-12-23'
const STORAGE_KEY = 'fundquant-local-v2'
const FEE30_CODES = new Set(['024481', '007491', '016874'])
const ARM_RETURN_PCT = 10.0

export interface PendingOrder {
  side: 'buy' | 'sell'
  amount: number
  day: string
  tier: 'stable' | 'strong' | null
}

export interface HoldingsFileEntry {
  amount: number
  returnPct: number
  extraCash: number
  armed?: boolean
  peakProfit?: number
  halfDone?: boolean
  episode?: EpisodeState
  lots?: HoldingLot[]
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
    } else if (p >= (ARM_RETURN_PCT / 100) * cost) {
      armed = true
    }
    if (armed) peak = Math.max(peak, p)
  }
  return { armed, peakProfit: round2(peak), halfDone }
}

export function resolveUserHolding(fund: Fund, portfolio: HoldingsFile | null): HoldingData {
  const entry: Partial<HoldingsFileEntry> = portfolio?.funds[fund.code] ?? {}
  const latestNav = last(fund)[1]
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

function parsePortfolio(raw: string): HoldingsFile {
  const file: HoldingsFile = JSON.parse(raw)
  const nonnegative = (v: number) => Number.isFinite(v) && v >= 0
  const valid = file && validDay(file.asOf) && file.asOf >= TRACKING_START && typeof file.note === 'string' &&
    nonnegative(file.cashPool ?? 0) && Array.isArray(file.poolDraws ?? []) &&
    (file.poolDraws ?? []).every(d => validDay(d.day) && nonnegative(d.amount)) &&
    file.funds && !Array.isArray(file.funds) && typeof file.funds === 'object' &&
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
        Array.isArray(entry.lots) && (!entry.amount || entry.lots.length > 0) &&
        entry.lots.every(l => nonnegative(l.shares) && l.shares >= 0.01 && nonnegative(l.cost) &&
          (l.confirmDate === null ? !!l.heldBy && validDay(l.heldBy) : validDay(l.confirmDate)))
    })
  if (!valid) throw new Error('持仓文件格式不正确')
  return file
}

export function usePortfolio() {
  const holdings = shallowRef<HoldingsFile | null>(null)
  const storageError = shallowRef('')
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) holdings.value = parsePortfolio(raw)
  } catch {
    storageError.value = '无法读取本地持仓，请核对浏览器存储或导入备份。'
  }

  function save(payload: HoldingsFile) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
      holdings.value = payload
      storageError.value = ''
      return true
    } catch {
      storageError.value = '本机存储不可用，持仓未保存。'
      return false
    }
  }

  async function importFile(file: File, codes: string[]) {
    try {
      const payload = parsePortfolio(await file.text())
      const keys = Object.keys(payload.funds)
      if (!keys.length || keys.some(code => !codes.includes(code))) throw new Error()
      if (holdings.value && !window.confirm('导入会替换此浏览器的持仓，确认已备份并继续？')) return false
      return save(payload)
    } catch {
      storageError.value = '文件无效，请选择本项目的本地持仓备份。'
      return false
    }
  }
  return { holdings, storageError, save, importFile }
}
