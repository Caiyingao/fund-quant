import { recordBrowser } from './browserHealth'
import { refreshPrices, type QuoteModel } from './instant'
import { FUND_CODES, parsePortfolio, type HoldingsFile } from './portfolio'
import { computed, onMounted, onUnmounted, shallowRef } from 'vue'

export type Mode = 'step' | 'hold' | 'cross'
export type ActionTone = 'sell' | 'reduce' | 'buy' | 'add' | 'hold' | 'wait' | 'pause'
export type HoldingState = 'LOSS' | 'PENDING' | 'ARMED' | 'EMPTY'
export const modes: Mode[] = ['step', 'cross', 'hold']
export const labels = { step: '分批趋势', cross: '双均线', hold: '买入持有' }
export const colors = ['#147967', '#ca812c', '#7c87ad']

export interface Order { day: string; action: string; nav: number; cash: number; units: number }
export interface Result { gain: number; drawdown: number; orders: Order[]; curve: number[] }

export interface HoldingLot {
  confirmDate: string | null
  heldBy?: string
  shares: number
  cost: number
}

export interface EpisodeState {
  id: number
  buys: number
  addDone: boolean
  lastNav: number
  lastBuyDay?: string
}

export interface PoolDraw {
  day: string
  amount: number
}

export interface HoldingData {
  asOf: string
  lots: HoldingLot[]
  armed: boolean
  peakProfit: number
  halfDone: boolean
  episode: EpisodeState
  shares: number
  cost: number
  amount: number
  netValue: number
  estimatedFee: number
  uncertainShares: number
  minimumFee: number
  profit: number
  netProfit: number
  returnPct: number | null
  netReturnPct: number | null
  freeShares: number
  fee05Shares: number
  fee15Shares: number
  fee15UnlockDate: string | null
  breakevenPct: number
  extraCash: number
}

export interface VolatilityInfo {
  annVol60: number | null
  sigma20: number | null
  regime: string
}

export interface ActionAdvice {
  state: HoldingState
  action: string
  tone: ActionTone
  dcaTier: 'stable' | 'strong' | null
  reason: string
}

export interface AllocationPlan {
  priority: number | null
  costSharePct: number
  cappedByConcentration: boolean
  suggestedPct: number
  suggestedAmount: number
  mom20Pct: number
  used20dAmount?: number
  rem20dAmount?: number
}

export interface Triggers {
  standMa20Pct: number
  cross2060Pct: number | null
}

export interface LongMA {
  ma100: number | null
  ma250: number | null
  dev100: number | null
  dev250: number | null
  historyDays: number
}

export interface Fund {
  code: string
  name: string
  latest: string
  forDay: string
  nextConfirmDay?: string
  after15ConfirmDay?: string
  stage: number
  locked: boolean
  signal: string
  change: number
  mom20Pct: number
  episodeId: number
  series: [string, number, number, number, number | null, number | null][]
  runs: Record<Mode, Result>
  triggers: Triggers
  longMA: LongMA
  volatility?: VolatilityInfo
}

interface Trend {
  symbol: string
  below: boolean
  move20: number
}

export interface RiskLayers {
  day: string
  broad: (Trend | null)[]
  sector: (Trend & { crowding?: { volumeRank: number; hot: boolean; downVolume?: number | null } | null }) | null
  correlation: number | null
  quarter: string | null
  proxy: string | null
  breadth: number | null
  coverage: number
  total: number
  weak: number
  flags: (boolean | null)[]
  block: boolean | null
  overlap: { code: string; weight: number }[]
  stocks: (Trend & {
    name: string
    weight: number
    change: number
    contribution: number
    volumeRatio: number | null
    live?: { at: string; move: number }
  })[]
}

export interface ImpliedExposureInfo {
  asOf: string
  disclaimer: string
  method: string
  exposures: { symbol: string; name: string; weight: number; ci90: [number, number] }[]
  unexplainedSharePct: number
}

export interface DriftMonitorInfo {
  asOf: string
  alert: boolean
  label: string
  metrics: {
    quarter: string
    corr20: number | null
    cusum: number
    resRatio?: number
    knownOverlapPct?: number | null
    excluded: string | null
  }
  excludedAnomalies: Record<string, number>
}

export interface Snapshot {
  quoteModel?: QuoteModel & { version?: string; diagnostics?: { quality: string; band?: number } }
  valuationModel?: QuoteModel & { version?: string; diagnostics: { quality: string } }
  impliedExposure?: ImpliedExposureInfo
  driftMonitor?: DriftMonitorInfo
  valuation?: { move: number; asOf: string; expires: string }
  lastAdvice?: { at: string; verdict: 'hold' | 'buy' | 'sell' }
  noonEstimate?: { day: string; move: number; adaptive?: boolean }
  closeEstimate?: { day: string; move: number; adaptive?: boolean }
  lastEstimate?: { asOf: string; move: number; latest: string }
  sectorClose?: { symbol: string; move: number; at: string }
  risk?: RiskLayers
  code: string
  name: string
  latest: string
  stage: number
  signal: string
  tone?: ActionTone
  reason: string
  quality: string
  closeMAE?: number
  recentMAE?: number
  holdoutEtfMAE?: number
  holdoutDays?: number
  valDays?: number
  weighted?: boolean
  method?: string
  styleDrift?: boolean
  driftNote?: string
  bandMultiplier?: number
  reportAgeDays?: number
  band?: number
  estMove?: number | null
  asOf?: string
  expires?: string
  history: { day: string; error: number }[]
  tailMAE: number | null
  pending: string[]
}

export interface Pulse {
  source?: 'browser'
  day: string
  generated: string
  base: string
  attempts?: number
  session: string
  funds: Snapshot[]
}

export interface Evidence {
  count: number
  median: number | null
  positive: number
  errorCount: number
  mae: number | null
  outside: number
  level: string
}

export interface DeliveryStats {
  onTime: number
  late: number
  incomplete: number
  missingDays: number
  closedDays: number
}

export interface FrozenSnapshotRecord {
  displayMove?: number | null
  day: string
  at: string
  code: string
  move: number | null
  band?: number | null
  verdict: 'hold' | 'buy' | 'sell' | 'pending'
  version?: string
  quoteSource?: string
  quoteTime?: string | null
  calcTime?: string
  quality?: string
  coverage?: number | null
  amount?: number
  shares?: number
  pauseReason?: string | null
  actual: number | null
  error?: number | null
  signedError?: number | null
  outsideBand?: boolean | null
  forward?: (number | null)[]
}

interface WindowReturn {
  days: number; n: number; negative: number; gain: number | null; worst: number | null
}
interface ContestRow {
  probes?: number
  horizons?: WindowReturn[]
  matched?: number; excess?: number; exposureEffect?: number; timing?: number; selectionNet?: number
  name: string; gain: number; dd: number; loss: number; turn: number; buys: number; usage: number
  value: number; fees: number; trades: number; breakEven: string | null; stress?: number[]
}
export interface Arena {
  rebound?: {
    version: string; simulationOnly: true; sessions: number; cooldown: number
    latest: { code: string; rsi: number; dev: number; draw: number; hits: number; dip: boolean
      turn: boolean; linked: boolean | null; breadthTurn: boolean; covered: number }[]
    events: { name: string; n: number; horizons: WindowReturn[]
      byFund: { code: string; n: number; horizons: WindowReturn[] }[] }[]
    forward: { start: string; days: number; missed: number; rows: ContestRow[] }
  }
  sensitivity?: { key: string; factor: number; gain: number; dd: number; rank: number; trades: number }[]
  coverage: number
  start: string; day: string; rows: ContestRow[]
  forecasts: { days: number; brier?: number; baseline?: number; values: number[] | null; median?: number[] | null }[]
  breadth: null | { n: number; rising: number; above: number; limit: number; lows: number
    volume: number | null; dispersion: number; margin: number | null; basis: number | null }
  forward: { start: string; days: number; missed: number; rows: ContestRow[] }
}
export interface SignalReview {
  sources?: { name: string; latest: string | null; success: string | null; failures: number; status: string; alert: boolean
    via?: string | null; due?: string | null; total?: number; covered?: number
    missing?: string[]; recovered?: string[]; affected?: string[] }[]
  derivatives?: { day: string; contract?: string; basis?: number; near?: string; nearBasis?: number; roll?: boolean; margin?: number }
  score?: {
    version: string; parameters: string; sourceDates?: Record<string, string | null>; pairedEnd?: string; dailyEnd: string; minuteEnd: string; expected: number; forwardSessions: number
    maturedSignals: number; distinctRegimes: number; equalDca?: number
    checkpoints: {days: number; day: string | null}[]
    outcomes: {days: number; actions: number; wrongBuy: number; wrongSell: number; missedRise: number; missedDrop: number}[]
    candidates: {candidateId: string; reasons: string[]}[]
  }
  arena?: Arena
  quality?: { end: string | null; sessions: number; complete: number; byCutoff: number; count: number
    missing: number; mae: number | null; bias: number | null; p90: number | null; outside: number
    delivery?: DeliveryStats }
  records?: FrozenSnapshotRecord[]
  evidence?: Record<string, Evidence>
  daily?: { day: string; at: string | null; valid: number; rows: {
    code: string; verdict: 'buy' | 'hold' | 'sell' | 'pending'; forward: (number | null)[]
  }[] }[]
  byFund?: { code: string; count: number; mae: number | null; outside: number; actions: number; correct: number }[]
  count: number
  days: number
  mae: number | null
  outside: number
  horizons: { days: number; count: number; positive: number; mean: number | null }[]
  recent: FrozenSnapshotRecord[]
}

export interface Ma500 {
  day: string
  levels: Record<string, { name: string; close: number; ma: number; gap: number; multiple: number }>
  missing: string[]
  matches: Record<string, { symbol: string; tracked: boolean; correlations: Record<number, number>
    correlation: number; multiple: number }>
}

export interface Report {
  ma500?: Ma500 | null
  review?: SignalReview
  start: string
  generated: string
  engine: string
  scope: 'portfolio'
  cachedNavs?: string[]
  portfolio: HoldingsFile
  funds: Fund[]
  pulse?: Pulse
}

export const pct = (n: number, digits = 2) => (n > 0 ? '+' : '') + n.toFixed(digits) + '%'
export const price = (n: number) => n.toFixed(4)
export const money = (n: number) => '¥' + n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const signedMoney = (n: number) => (n > 0 ? '+' : n < 0 ? '-' : '') + money(Math.abs(n))
export const last = (f: Fund) => f.series[f.series.length - 1]

const cnTime = (time: number) => new Date(time + 8 * 3600000).toISOString().slice(0, 16)

export function reportInterval(time: number) {
  const clock = cnTime(time).slice(11)
  if (clock >= '14:45' && clock < '15:00') return 30_000
  if ((clock >= '09:30' && clock < '11:30') || (clock >= '13:00' && clock < '15:30')) return 60_000
  return 5 * 60_000
}

// Dashboard, publisher and reminder share the same report boundary.
export function validateReport(content: Report, previous?: Report) {
  const { funds, pulse, generated } = content
  if (content.scope !== 'portfolio' || !Array.isArray(funds) || funds.length !== FUND_CODES.length ||
      funds.some((f, i) => f.code !== FUND_CODES[i] || !(f.forDay > f.latest) || !Array.isArray(f.series) ||
        last(f)?.[0] !== f.latest || f.series.some(([day, nav], j) => !Number.isFinite(nav) || nav <= 0 ||
          (j > 0 && day <= f.series[j - 1][0])))) {
    throw new Error('基金代码或净值日期异常')
  }
  if (!pulse || pulse.base !== generated || !Number.isFinite(Date.parse(generated)) ||
      !(Date.parse(pulse.generated) >= Date.parse(generated)) ||
      !Array.isArray(pulse.funds) || pulse.funds.length !== funds.length ||
      pulse.funds.some((f, i) => f.code !== funds[i].code || f.latest !== funds[i].latest || !Array.isArray(f.history))) {
    throw new Error('盘中数据版本不一致')
  }
  if (previous && (Date.parse(pulse.generated) < Date.parse(previous.pulse?.generated ?? previous.generated) ||
      funds.some((f, i) => f.latest < previous.funds[i].latest))) {
    throw new Error('报告时间倒退')
  }
  content.portfolio = parsePortfolio(content.portfolio)
}

export function trustedClock(generated: string, httpDate: string | null, now = Date.now()) {
  const server = Date.parse(httpDate ?? '')
  return Number.isFinite(server) && Math.abs(server - now) <= 60000 &&
    Date.parse(generated) <= server + 60000
}

export function useReport() {
  const data = shallowRef<Report>()
  const code = shallowRef(localStorage.getItem('fundquant-code') || '')
  const current = computed(() => data.value?.funds.find(x => x.code === code.value) ?? data.value?.funds[0])
  const error = shallowRef(false)
  const loading = shallowRef(false)
  const now = shallowRef(Date.now())

  function select(c: string) {
    code.value = c
    localStorage.setItem('fundquant-code', c)
  }

  function expired(f: Fund) {
    return error.value || cnTime(now.value) >= f.forDay + 'T15:00'
  }

  let published: Report | undefined
  async function refresh(manual = false) {
    if (loading.value) return
    lastPoll = Date.now()
    loading.value = true
    try {
      const res = await fetch('./report.json?t=' + Math.floor(Date.now() / 30000), {
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok) throw new Error(String(res.status))
      const content: Report = await res.json()
      validateReport(content, published)
      recordBrowser('Pages 报告', true)
      const trusted = trustedClock(content.generated, res.headers.get('Date'))
      const initial = !published
      published = content
      const local = data.value?.pulse
      const view = trusted && local?.source === 'browser' && local.base === content.generated &&
        local.generated >= content.pulse!.generated ? { ...content, pulse: local } : content
      data.value = view
      error.value = !trusted
      if (!trusted) return '无法核准设备时间，行情仅供参考'
      if (manual || initial) {
        const result = await refreshPrices(view)
        if (result.attempted) recordBrowser('腾讯即时行情', !!result.pulse)
        if (result.pulse) data.value = { ...view, pulse: result.pulse }
        return result.message
      }
    } catch {
      recordBrowser('Pages 报告', false)
      error.value = true
    } finally {
      loading.value = false
      now.value = Date.now()
    }
  }

  let clock: number
  let timer: number
  let lastPoll = 0

  function poll() {
    now.value = Date.now()
    if (document.hidden) return
    const interval = error.value ? 30_000 : reportInterval(now.value)
    if (now.value - lastPoll >= interval || reportInterval(lastPoll) > interval) void refresh()
  }

  onMounted(() => {
    poll()
    clock = window.setInterval(() => { now.value = Date.now() }, 1000)
    timer = window.setInterval(poll, 10000)
    document.addEventListener('visibilitychange', poll)
  })

  onUnmounted(() => {
    clearInterval(clock)
    clearInterval(timer)
    document.removeEventListener('visibilitychange', poll)
  })

  return { data, now, current, select, expired, loading, error, refresh }
}
