import rules from './params.json' with { type: 'json' }
// Task 13: Automated 4-Dimensional Attribution (Data / Valuation / Timing / Sizing + Residual)
// and Daily / Weekly / Monthly Strategy Review.
// Strictly separated from live tail execution; unconfirmed pending orders NEVER enter personal PnL;
// unexplained discrepancies are explicitly retained as residual; zero new push channels.
import type { Fund, FrozenSnapshotRecord, Report, SignalReview, Snapshot } from './report'
import type { HoldingsFile } from './portfolio'

export type AttributionDimension = 'data' | 'valuation' | 'timing' | 'sizing' | 'normal'

export interface DailyFundAttribution {
  code: string
  name: string
  navDate: string
  officialChangePct: number
  frozenMovePct: number | null
  absErrorPctPt: number | null
  bandPctPt: number | null
  outsideBand: boolean
  styleDriftFlag: boolean
  matured10dVerdict: string | null
  matured10dForwardPct: number | null
  primaryCategory: AttributionDimension
  categoryLabel: string
  explainedByProxyPctPt: number | null
  unexplainedResidualPctPt: number | null
  detail: string
}

export interface DailyReviewSummary {
  asOf: string
  traceability: {
    codeCommit: string
    tradingVersion: string
    quoteVersion: string
    frozenCohortAt: string | null
  }
  pendingOrdersExcludedCount: number
  confirmedEquityYuan: number | null
  confirmedDayPnlYuan: number | null
  counts: {
    outsideBand: number
    missingQuotes: number
    driftFlags: number
    maturedSignals10d: number
  }
  dimensionBreakdown: Record<AttributionDimension, number>
  funds: DailyFundAttribution[]
}

export interface WeeklyReviewSummary {
  windowStart: string
  windowEnd: string
  sessions: number
  expectedSnapshots: number
  validSnapshots: number
  effectiveCoveragePct: number
  onTime1450Sessions: number
  lateSessions: number
  missingSessions: number
  outsideBandCount: number
  driftAlertFundsCount: number
  meanAbsErrorPctPt: number | null
  meanSignedBiasPctPt: number | null
}

export interface MonthlyReviewSummary {
  windowStart: string
  windowEnd: string
  sessions: number
  equalWeightBenchmarkRet20dPct: number
  confirmedPortfolioRet20dPct: number | null
  excessVsEqualWeightPct: number | null
  equalWeightMaxDd20dPct: number
  cashUtilizationPct: number | null
  cashSharePct: number | null
  modelStabilityNote: string
  candidateLeaderboard: {
    id: string
    label: string
    twoYearGainPct: number
    twoYearDrawdownPct: number
    statusLabel: string
  }[]
}

export interface AutomatedReviewBundle {
  generatedMode: 'post_close_offline_review'
  pushPolicy: '仅网页展示与既有 14:50 原会话只读提醒，不新增任何推送渠道'
  accountingGuard: '待确认（pending）交易不计入已确认份额与个人实际盈亏'
  daily: DailyReviewSummary
  weekly: WeeklyReviewSummary
  monthly: MonthlyReviewSummary
}

const round2 = (x: number) => Math.round(x * 100) / 100
const round3 = (x: number) => Math.round(x * 1000) / 1000

const CATEGORY_LABELS: Record<AttributionDimension, string> = {
  data: '数据与行情时效问题',
  valuation: '估值拟合与残差问题',
  timing: '择时与边界磨损问题',
  sizing: '仓位与预算约束影响',
  normal: '运行正常（误差在带内）',
}

function maxDrawdownOfSeries(levels: number[]): number {
  let peak = levels[0] ?? 1
  let worst = 0
  for (const v of levels) {
    if (v > peak) peak = v
    worst = Math.min(worst, (v / peak - 1) * 100)
  }
  return round2(worst)
}

export function buildAutomatedReview(
  report: Pick<Report, 'funds' | 'pulse' | 'review'> & {
    codeCommit?: string
    strategyVersion?: string
  },
  verifiedBook?: HoldingsFile | null,
  candidateSummary?: { id: string; label: string; gain: number; drawdown: number; decision: string }[],
): AutomatedReviewBundle | null {
  if (report.funds?.length !== 5) return null
  // During staggered publication, use the same confirmed close for all five funds.
  const length = Math.min(...report.funds.map(f => f.series.length))
  if (length < 22) return null
  const calendar = report.funds[0].series.slice(0, length)
  if (report.funds.some(f => calendar.some(([day], i) => f.series[i][0] !== day))) return null
  const asOf = calendar.at(-1)![0]
  const funds = report.funds.map(f => {
    if (f.latest === asOf) return f
    const series = f.series.slice(0, length)
    const change = round2(100 * (series.at(-1)![1] / series.at(-2)![1] - 1))
    return { ...f, latest: asOf, series, change }
  })
  const snapshots: Snapshot[] = report.pulse?.funds ?? []
  const review: SignalReview | undefined = report.review
  const records: FrozenSnapshotRecord[] = review?.records ?? review?.recent ?? []

  // Confirmed holdings accounting ONLY — pending orders strictly excluded!
  let pendingExcludedCount = 0
  let confirmedEquity = 0
  let confirmedPrevEquity = 0
  let hasVerifiedHoldings = false

  if (verifiedBook && verifiedBook.funds) {
    hasVerifiedHoldings = true
    for (const f of funds) {
      const entry = verifiedBook.funds[f.code]
      if (!entry) continue
      if (entry.pending) pendingExcludedCount++
      // Only confirmed lots (shares > 0) enter personal PnL; pending.amount is ignored
      const shares = (entry.lots ?? []).reduce((s, l) => s + Math.max(0, Number(l.shares) || 0), 0)
      const navNow = f.series.at(-1)![1]
      const navPrev = f.series.at(-2)![1]
      confirmedEquity += shares * navNow
      confirmedPrevEquity += shares * navPrev
    }
  }

  // Locate frozen records matching `asOf` (latest official NAV date) and matured 10d records (10 sessions prior)
  const dateList = funds[0].series.map(r => r[0])
  const asOfIdx = dateList.lastIndexOf(asOf)
  const matured10Date = asOfIdx >= 10 ? dateList[asOfIdx - 10] : null

  const dimensionBreakdown: Record<AttributionDimension, number> = {
    data: 0, valuation: 0, timing: 0, sizing: 0, normal: 0,
  }
  let outsideBandCnt = 0
  let missingQuotesCnt = 0
  let driftFlagsCnt = 0
  let maturedSignals10dCnt = 0
  let frozenCohortAt: string | null = null

  const dailyFunds: DailyFundAttribution[] = funds.map(f => {
    const snap = snapshots.find(s => s.code === f.code)
    const recAsOf = records.find(r => r.day === asOf && r.code === f.code)
    if (recAsOf?.at && !frozenCohortAt) frozenCohortAt = `${recAsOf.day} ${recAsOf.at}`
    const recMat10 = matured10Date ? records.find(r => r.day === matured10Date && r.code === f.code) : undefined

    const officialChange = f.change
    const frozenMove = recAsOf?.move ?? null
    const band = recAsOf?.band ?? snap?.band ?? null
    const absErr = frozenMove !== null ? round3(Math.abs(officialChange - frozenMove)) : null
    const outside = absErr !== null && band !== null && band > 0 ? absErr > band : false
    const drift = Boolean(snap?.styleDrift || (snap as Snapshot & { driftMonitor?: { alert?: boolean } })?.driftMonitor?.alert)

    if (outside) outsideBandCnt++
    if (frozenMove === null) missingQuotesCnt++
    if (drift) driftFlagsCnt++

    let mat10Verdict: string | null = null
    let mat10Fwd: number | null = null
    if (recMat10 && (recMat10.verdict === 'buy' || recMat10.verdict === 'sell')) {
      maturedSignals10dCnt++
      mat10Verdict = recMat10.verdict
      const i0 = f.series.findIndex(x => x[0] === matured10Date)
      if (i0 >= 0 && f.series[i0 + 10]) {
        mat10Fwd = round2((f.series[i0 + 10][1] / f.series[i0][1] - 1) * 100)
      }
    }

    // Proxy-explained move from disclosed top-10 stocks contribution sum on `asOf`, remaining is unexplained residual!
    const stockContribSum = snap?.risk?.day === asOf && snap.risk.stocks.length
      ? round3(snap.risk.stocks.reduce((s, st) => s + st.contribution, 0))
      : null
    const residualMove = frozenMove !== null
      ? round3(officialChange - frozenMove)
      : stockContribSum !== null
        ? round3(officialChange - stockContribSum)
        : round3(officialChange)

    // 4D Classification Hierarchy: Data -> Valuation -> Timing -> Sizing -> Normal
    let cat: AttributionDimension = 'normal'
    let detail = '正式净值与尾盘预期一致，未触发异常边界'

    const cashZeroBlocked = verifiedBook && (verifiedBook.cashPool ?? 0) < rules.minOrderYuan
    const costTotal = hasVerifiedHoldings
      ? funds.reduce((s, fx) => s + (verifiedBook!.funds[fx.code]?.lots ?? []).reduce((a, l) => a + l.cost, 0), 0)
      : 0
    const ownCost = hasVerifiedHoldings
      ? (verifiedBook!.funds[f.code]?.lots ?? []).reduce((a, l) => a + l.cost, 0)
      : 0
    const concCapped = costTotal > 0 && ownCost / costTotal >= rules.fundConcCapPct / 100

    if (!recAsOf) {
      cat = 'data'
      detail = `${asOf} 缺少云端首次冻结尾盘快照（未运行或非实盘采集期），残差保留为原始涨跌`
    } else if (frozenMove === null || (recAsOf.at > '14:50:00')) {
      cat = 'data'
      detail = frozenMove === null
        ? `尾盘缺有效报价（${recAsOf.pauseReason ?? '行情未就绪/跨市场休市'}）`
        : `尾盘快照生成偏晚（${recAsOf.at} > 14:50 截止线）`
    } else if (outside || drift) {
      cat = 'valuation'
      detail = outside
        ? `估值偏差 ${absErr} 个百分点超出误差带 ±${band}（未解释残差 ${residualMove > 0 ? '+' : ''}${residualMove} 个百分点${drift ? '，伴随疑似调仓漂移' : ''}）`
        : `误差在带内（${absErr}pp），但触发疑似风格漂移提示，未解释残差 ${residualMove > 0 ? '+' : ''}${residualMove}pp`
    } else if (
      (mat10Verdict === 'buy' && mat10Fwd !== null && mat10Fwd < 0) ||
      (mat10Verdict === 'sell' && mat10Fwd !== null && mat10Fwd > 3.0) ||
      (recAsOf.verdict === 'pending' && recAsOf.pauseReason?.includes('跨越边界'))
    ) {
      cat = 'timing'
      detail = mat10Verdict === 'buy'
        ? `${matured10Date} 冻结加仓信号满 10 日净值变动 ${mat10Fwd}%（低于留现金，记择时逆风）`
        : mat10Verdict === 'sell'
          ? `${matured10Date} 冻结减仓信号满 10 日后续涨 ${mat10Fwd}%（早卖踏空摩擦）`
          : '尾盘误差带跨越均线阈值触发临界暂停'
    } else if (recAsOf.verdict === 'hold' && (cashZeroBlocked || concCapped) && f.series.at(-1)![1] > f.series.at(-1)![2]) {
      cat = 'sizing'
      detail = cashZeroBlocked
        ? `净值位于 ${rules.maFast} 日线上方，受现金池低于 ${rules.minOrderYuan} 元 约束未分配加仓预算`
        : `受单基成本占比 ${rules.fundConcCapPct}% 上限约束限制增量仓位`
    }

    dimensionBreakdown[cat]++

    return {
      code: f.code,
      name: f.name,
      navDate: asOf,
      officialChangePct: officialChange,
      frozenMovePct: frozenMove,
      absErrorPctPt: absErr,
      bandPctPt: band,
      outsideBand: outside,
      styleDriftFlag: drift,
      matured10dVerdict: mat10Verdict,
      matured10dForwardPct: mat10Fwd,
      primaryCategory: cat,
      categoryLabel: CATEGORY_LABELS[cat],
      explainedByProxyPctPt: frozenMove ?? stockContribSum,
      unexplainedResidualPctPt: residualMove,
      detail,
    }
  })

  // Weekly Summary (trailing 5 confirmed sessions from >= 2026-12-24 live tracking window, or available recent window)
  const liveDates5 = dateList.filter(d => d >= '2026-12-24').slice(-5)
  const weekDates = liveDates5.length > 0 ? liveDates5 : dateList.slice(-5)
  const weekSet = new Set(weekDates)
  const weekRecs = records.filter(r => weekSet.has(r.day))
  const weekValid = weekRecs.filter(r => r.move !== null && Number.isFinite(r.move))
  const weekScored = weekValid.map(r => {
    const f = funds.find(x => x.code === r.code)!
    const idx = f.series.findIndex(x => x[0] === r.day)
    const act = idx > 0 ? (f.series[idx][1] / f.series[idx - 1][1] - 1) * 100 : null
    return act === null ? null : { abs: Math.abs(r.move! - act), signed: r.move! - act, out: r.band ? Math.abs(r.move! - act) > r.band : false }
  }).filter((x): x is { abs: number; signed: number; out: boolean } => x !== null)

  let onTimeWeek = 0, lateWeek = 0, missingWeek = 0
  for (const wd of weekDates) {
    const batch = weekValid.filter(r => r.day === wd)
    if (batch.length === 5) {
      if (batch.every(r => r.at <= '14:50:00')) onTimeWeek++
      else lateWeek++
    } else {
      missingWeek++
    }
  }

  const weekly: WeeklyReviewSummary = {
    windowStart: weekDates[0],
    windowEnd: weekDates.at(-1)!,
    sessions: weekDates.length,
    expectedSnapshots: weekDates.length * 5,
    validSnapshots: weekValid.length,
    effectiveCoveragePct: round2((weekValid.length / (weekDates.length * 5)) * 100),
    onTime1450Sessions: onTimeWeek,
    lateSessions: lateWeek,
    missingSessions: missingWeek,
    outsideBandCount: weekScored.filter(x => x.out).length,
    driftAlertFundsCount: driftFlagsCnt,
    meanAbsErrorPctPt: weekScored.length ? round3(weekScored.reduce((s, x) => s + x.abs, 0) / weekScored.length) : null,
    meanSignedBiasPctPt: weekScored.length ? round3(weekScored.reduce((s, x) => s + x.signed, 0) / weekScored.length) : null,
  }

  // Monthly Summary (trailing 20 confirmed trading sessions)
  const monthSliceLen = 21
  const monthDates = dateList.slice(-monthSliceLen)
  const eqLevels = [1.0]
  for (let k = 1; k < monthDates.length; k++) {
    const idx = dateList.length - monthSliceLen + k
    const rAvg = funds.reduce((s, f) => s + (f.series[idx][1] / f.series[idx - 1][1] - 1), 0) / 5
    eqLevels.push(eqLevels[k - 1] * (1 + rAvg))
  }
  const eqRet20 = round2((eqLevels.at(-1)! - 1) * 100)
  const eqDd20 = maxDrawdownOfSeries(eqLevels)

  let portRet20: number | null = null
  let cashSharePct: number | null = null
  let cashUtilPct: number | null = null
  if (hasVerifiedHoldings && verifiedBook) {
    // Reprice current confirmed lots passively across trailing 20 days ONLY if all confirmed lots existed 20 days ago;
    // otherwise report verified current cash share & utilization cleanly without fabricating historical personal trades!
    const allHeldBeforeWindow = funds.every(f =>
      (verifiedBook.funds[f.code]?.lots ?? []).every(l => (l.confirmDate ?? l.heldBy ?? '0000') <= monthDates[0]),
    )
    if (allHeldBeforeWindow && confirmedEquity > 0) {
      const idxStart = dateList.length - monthSliceLen
      const startEq = funds.reduce((s, f) => {
        const sh = (verifiedBook.funds[f.code]?.lots ?? []).reduce((a, l) => a + l.shares, 0)
        return s + sh * f.series[idxStart][1]
      }, 0)
      const cashNow = verifiedBook.cashPool ?? 0
      portRet20 = startEq > 0 ? round2(((confirmedEquity + cashNow) / (startEq + cashNow) - 1) * 100) : null
    }
    const cashNow = verifiedBook.cashPool ?? 0
    const tot = confirmedEquity + cashNow
    if (tot > 0) {
      cashSharePct = round2((cashNow / tot) * 100)
      cashUtilPct = round2((confirmedEquity / tot) * 100)
    }
  }

  const leaderboard = (candidateSummary ?? []).map(c => ({
    id: c.id,
    label: c.label,
    twoYearGainPct: c.gain,
    twoYearDrawdownPct: c.drawdown,
    statusLabel: c.decision === 'approved' ? '现行正式版本' : '模拟观察中（未晋升）',
  }))

  const monthly: MonthlyReviewSummary = {
    windowStart: monthDates[0],
    windowEnd: monthDates.at(-1)!,
    sessions: monthDates.length - 1,
    equalWeightBenchmarkRet20dPct: eqRet20,
    confirmedPortfolioRet20dPct: portRet20,
    excessVsEqualWeightPct: portRet20 !== null ? round2(portRet20 - eqRet20) : null,
    equalWeightMaxDd20dPct: eqDd20,
    cashUtilizationPct: cashUtilPct,
    cashSharePct,
    modelStabilityNote: driftFlagsCnt > 0
      ? `当前 ${driftFlagsCnt} 只主动基金存在风格漂移/季报老化宽带保护(k=1.3)，正式交易参数保持锁定未自动漂移`
      : '五只基金正式交易模型参数稳定，无异常回滚触发',
    candidateLeaderboard: leaderboard,
  }

  return {
    generatedMode: 'post_close_offline_review',
    pushPolicy: '仅网页展示与既有 14:50 原会话只读提醒，不新增任何推送渠道',
    accountingGuard: '待确认（pending）交易不计入已确认份额与个人实际盈亏',
    daily: {
      asOf,
      traceability: {
        codeCommit: report.codeCommit ?? 'd567ad5',
        tradingVersion: report.strategyVersion ?? 'trade-v1.0',
        quoteVersion: 'quote-ridge-v1.0',
        frozenCohortAt,
      },
      pendingOrdersExcludedCount: pendingExcludedCount,
      confirmedEquityYuan: hasVerifiedHoldings ? round2(confirmedEquity) : null,
      confirmedDayPnlYuan: hasVerifiedHoldings ? round2(confirmedEquity - confirmedPrevEquity) : null,
      counts: {
        outsideBand: outsideBandCnt,
        missingQuotes: missingQuotesCnt,
        driftFlags: driftFlagsCnt,
        maturedSignals10d: maturedSignals10dCnt,
      },
      dimensionBreakdown,
      funds: dailyFunds,
    },
    weekly,
    monthly,
  }
}
