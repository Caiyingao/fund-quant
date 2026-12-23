import { computed, ref } from 'vue'
import { last, type Fund, type HoldingData } from './report'

const STORAGE_KEY = 'fundquant-holdings-v1'

export interface HoldingOverride {
  amount: number
  cost: number
  extraCash: number
  refNav: number
  updatedAt: string
}

export type OverrideMap = Record<string, HoldingOverride>

function loadStored(): OverrideMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function resolveUserHolding(fund: Fund, override?: HoldingOverride): HoldingData {
  if (!override) return fund.holding
  const nav = last(fund)[1]
  const refNav = override.refNav > 0 ? override.refNav : nav
  const shares = override.amount > 0 ? Math.round((override.amount / refNav) * 100) / 100 : 0
  const amount = Math.round(shares * nav * 100) / 100
  const cost = Math.max(0, Math.round(override.cost * 100) / 100)
  const profit = Math.round((amount - cost) * 100) / 100
  const returnPct = shares > 0 && cost > 0 ? Math.round((amount / cost - 1) * 10000) / 100 : null
  return {
    asOf: override.updatedAt.slice(0, 10),
    shares,
    cost,
    amount,
    profit,
    returnPct,
    extraCash: Math.max(0, Math.round(override.extraCash * 100) / 100),
  }
}

export function usePortfolio() {
  const overrides = ref<OverrideMap>(loadStored())
  const hasOverrides = computed(() => Object.keys(overrides.value).length > 0)

  function save(next: OverrideMap) {
    overrides.value = next
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }

  function reset() {
    overrides.value = {}
    localStorage.removeItem(STORAGE_KEY)
  }

  return { overrides, hasOverrides, save, reset }
}
