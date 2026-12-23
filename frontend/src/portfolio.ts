import { computed, ref } from 'vue'
import { last, type Fund, type HoldingData } from './report'

const STORAGE_KEY = 'fundquant-holdings-v1'
const LOG_KEY = 'fundquant-holding-logs-v1'

export interface HoldingOverride {
  shares?: number
  amount: number
  cost: number
  extraCash: number
  refNav: number
  updatedAt: string
}

export type OverrideMap = Record<string, HoldingOverride>

export interface TradeLog {
  id: string
  code: string
  day: string
  type: 'buy' | 'sell'
  amount: number
  nav: number
  deltaShares: number
  deltaCost: number
  createdAt: string
}

const round2 = (n: number) => Math.round(n * 100) / 100

function loadStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    return parsed ?? fallback
  } catch {
    return fallback
  }
}

export function resolveUserHolding(fund: Fund, override?: HoldingOverride): HoldingData {
  if (!override) return fund.holding
  const nav = last(fund)[1]
  const refNav = override.refNav > 0 ? override.refNav : nav
  const shares = override.shares !== undefined
    ? Math.max(0, round2(override.shares))
    : override.amount > 0
      ? round2(override.amount / refNav)
      : 0
  const amount = round2(shares * nav)
  const cost = Math.max(0, round2(override.cost))
  const profit = round2(amount - cost)
  const returnPct = shares > 0 && cost > 0 ? Math.round((amount / cost - 1) * 10000) / 100 : null
  return {
    asOf: override.updatedAt.slice(0, 10),
    shares,
    cost,
    amount,
    profit,
    returnPct,
    extraCash: Math.max(0, round2(override.extraCash)),
  }
}

export function buildHoldingsJson(funds: Fund[], overrides: OverrideMap): string {
  const latestDay = funds[0]?.latest ?? new Date().toISOString().slice(0, 10)
  const map: Record<string, { amount: number; returnPct: number; extraCash: number }> = {}
  for (const f of funds) {
    const h = resolveUserHolding(f, overrides[f.code])
    map[f.code] = {
      amount: round2(h.amount),
      returnPct: h.returnPct !== null ? round2(h.returnPct) : 0,
      extraCash: round2(h.extraCash),
    }
  }
  return JSON.stringify(
    {
      asOf: latestDay,
      note: `更新于 ${new Date().toLocaleDateString('zh-CN')}（对应 ${latestDay} 确认净值），可在页面本地覆盖调整`,
      funds: map,
    },
    null,
    2,
  )
}

export function usePortfolio() {
  const overrides = ref<OverrideMap>(loadStored<OverrideMap>(STORAGE_KEY, {}))
  const logs = ref<TradeLog[]>(loadStored<TradeLog[]>(LOG_KEY, []))
  const hasOverrides = computed(() => Object.keys(overrides.value).length > 0)

  function persistOverrides(next: OverrideMap) {
    overrides.value = next
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }

  function persistLogs(next: TradeLog[]) {
    logs.value = next.slice(0, 50)
    localStorage.setItem(LOG_KEY, JSON.stringify(logs.value))
  }

  function save(next: OverrideMap) {
    persistOverrides(next)
  }

  function updateOne(fund: Fund, patch: { shares: number; cost: number; extraCash: number }) {
    const nav = last(fund)[1]
    const shares = Math.max(0, round2(patch.shares))
    const cost = shares > 0 ? Math.max(0, round2(patch.cost)) : 0
    const next: OverrideMap = {
      ...overrides.value,
      [fund.code]: {
        shares,
        amount: round2(shares * nav),
        cost,
        extraCash: Math.max(0, round2(patch.extraCash)),
        refNav: nav,
        updatedAt: new Date().toISOString(),
      },
    }
    persistOverrides(next)
  }

  function recordTrade(fund: Fund, type: 'buy' | 'sell', tradeAmount: number, tradeNav?: number) {
    const amt = round2(tradeAmount)
    if (amt <= 0) return
    const nav = tradeNav && tradeNav > 0 ? tradeNav : last(fund)[1]
    const current = resolveUserHolding(fund, overrides.value[fund.code])
    let nextShares = current.shares
    let nextCost = current.cost
    let deltaShares = 0
    let deltaCost = 0

    if (type === 'buy') {
      deltaShares = round2(amt / nav)
      deltaCost = amt
      nextShares = round2(current.shares + deltaShares)
      nextCost = round2(current.cost + deltaCost)
    } else {
      if (current.shares <= 0) return
      const curVal = current.shares * nav
      if (amt >= curVal * 0.999) {
        deltaShares = -current.shares
        deltaCost = -current.cost
        nextShares = 0
        nextCost = 0
      } else {
        const ratio = amt / curVal
        deltaShares = -Math.min(current.shares, round2(amt / nav))
        deltaCost = -round2(current.cost * ratio)
        nextShares = Math.max(0, round2(current.shares + deltaShares))
        nextCost = Math.max(0, round2(current.cost + deltaCost))
      }
    }

    updateOne(fund, { shares: nextShares, cost: nextCost, extraCash: current.extraCash })
    const entry: TradeLog = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      code: fund.code,
      day: fund.latest,
      type,
      amount: amt,
      nav,
      deltaShares,
      deltaCost,
      createdAt: new Date().toISOString(),
    }
    persistLogs([entry, ...logs.value])
  }

  function undoLog(entry: TradeLog, fund: Fund) {
    const current = resolveUserHolding(fund, overrides.value[fund.code])
    const nextShares = Math.max(0, round2(current.shares - entry.deltaShares))
    const nextCost = nextShares > 0 ? Math.max(0, round2(current.cost - entry.deltaCost)) : 0
    updateOne(fund, { shares: nextShares, cost: nextCost, extraCash: current.extraCash })
    persistLogs(logs.value.filter(l => l.id !== entry.id))
  }

  function clearLogs() {
    persistLogs([])
  }

  function reset() {
    overrides.value = {}
    logs.value = []
    localStorage.removeItem(STORAGE_KEY)
    localStorage.removeItem(LOG_KEY)
  }

  return {
    overrides,
    logs,
    hasOverrides,
    save,
    updateOne,
    recordTrade,
    undoLog,
    clearLogs,
    reset,
  }
}
