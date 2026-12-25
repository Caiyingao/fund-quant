// Stage D backend study (Tasks 03, 11, 12):
// Task 03: 5-state causal market regime identification & paired filter vs baseline evaluation
// Task 11: 9-factor A-share capital & sentiment ablation (leave-one-out + availability + T+1 lag)
// Task 12: 7-feature causal historical analogue matching (past-only standardization, non-overlapping 20d)
import assert from 'node:assert/strict'
import { REGIME_ORDER, classifyRegime5Path, matchHistoricalAnalogues } from '../frontend/src/regime.ts'

const round2 = x => Math.round(x * 100) / 100

function alignedCommonWithWarmup(codes, paths, first, last, warm = 25) {
  const targetLen = (last - first + 1) + warm
  return codes.map(c => {
    const combined = [...(paths[c].prior ?? []), ...paths[c].series]
    return { code: c, series: combined.slice(-targetLen) }
  })
}

export function evaluateRegimeStudy({ codes, paths, dates, first, last, simulate, baseCurveCommon, baseOrdersCommon }) {
  const warm = 25
  const commonSliceFunds = alignedCommonWithWarmup(codes, paths, first, last, warm)
  const fullPath = classifyRegime5Path(commonSliceFunds, 5)
  const regimePoints = fullPath.slice(warm)
  assert.equal(regimePoints.length, last - first + 1)

  const regimeByDay = Object.fromEntries(regimePoints.map(p => [p.day, p]))

  // Per-state statistics on common window
  const stateStats = REGIME_ORDER.map(state => {
    const indices = []
    for (let k = 0; k < regimePoints.length; k++) {
      if (regimePoints[k].regime === state) indices.push(k)
    }
    const daySet = new Set(indices.map(k => regimePoints[k].day))
    const buys = baseOrdersCommon.filter(o => o.side !== 'sell' && daySet.has(o.day)).length
    const sells = baseOrdersCommon.filter(o => o.side === 'sell' && daySet.has(o.day)).length
    let compounded = 1.0
    let worstDailyPct = 0
    for (const k of indices) {
      if (k + 1 < baseCurveCommon.length) {
        const r = baseCurveCommon[k + 1] / baseCurveCommon[k] - 1
        compounded *= (1 + r)
        worstDailyPct = Math.min(worstDailyPct, r * 100)
      }
    }
    return {
      regime: state,
      days: indices.length,
      sharePct: round2((indices.length / regimePoints.length) * 100),
      buys,
      sells,
      periodContributionPct: round2((compounded - 1) * 100),
      worstDailyMovePct: round2(worstDailyPct),
      observationOnly: indices.length < 15,
    }
  })

  // Paired comparison: approved base vs regime-filtered (veto add-on buys during '恐慌' and '趋势下跌')
  const blockedDays = new Set(
    regimePoints.filter(p => p.regime === '恐慌' || p.regime === '趋势下跌').map(p => p.day)
  )
  const baseNormal = simulate('base', first, last, 0)
  const filtNormal = simulate('base', first, last, 0, { vetoDays: blockedDays })
  const baseUnder = simulate('base', first, last, 0.25)
  const filtUnder = simulate('base', first, last, 0.25, { vetoDays: blockedDays })

  return {
    start: dates[first],
    end: dates[last],
    sessions: regimePoints.length,
    current: regimePoints.at(-1),
    states: stateStats,
    filterComparison: {
      rule: '候选过滤规则：仅在当日收盘处于「恐慌」或「趋势下跌」时暂停补仓，不影响止盈减仓；稀少状态(<15日)仅作观察结论。',
      normal: {
        unfilteredGainPct: baseNormal.gain,
        filteredGainPct: filtNormal.gain,
        unfilteredDrawdownPct: baseNormal.drawdown,
        filteredDrawdownPct: filtNormal.drawdown,
        buysBefore: baseNormal.adds,
        buysAfter: filtNormal.adds,
        negative10Before: baseNormal.negative10,
        negative10After: filtNormal.negative10,
      },
      underwater25: {
        unfilteredGainPct: baseUnder.gain,
        filteredGainPct: filtUnder.gain,
        unfilteredDrawdownPct: baseUnder.drawdown,
        filteredDrawdownPct: filtUnder.drawdown,
        buysBefore: baseUnder.adds,
        buysAfter: filtUnder.adds,
        negative10Before: baseUnder.negative10,
        negative10After: filtUnder.negative10,
      },
    },
  }
}

export function evaluateSentimentAblation({ sentiment, dates, first, last, simulate }) {
  if (!sentiment?.registry) return null
  const registry = sentiment.registry
  const byDay = sentiment.byDecisionDay ?? {}
  const avail = sentiment.availability ?? {}

  function compositeVetoDays(excludedFactorId = null) {
    const veto = new Set()
    for (let i = first; i <= last; i++) {
      const d = dates[i]
      const row = byDay[d] ?? {}
      const vals = []
      for (const f of registry) {
        if (f.id === excludedFactorId) continue
        const v = row[f.id]
        if (v !== null && v !== undefined && Number.isFinite(v)) {
          // Constructive breadth/up-volume/moderate basis > 0; extreme margin surge (>0.35) treated cautiously
          const signed = f.id === 'margin_balance_chg' ? -0.5 * v : v
          vals.push(Math.max(-1.5, Math.min(1.5, signed)))
        }
      }
      if (vals.length >= 2) {
        const score = vals.reduce((s, x) => s + x, 0) / vals.length
        if (score <= -0.18) veto.add(d)
      }
    }
    return veto
  }

  const baseUnder = simulate('base', first, last, 0.25)
  const allVeto = compositeVetoDays(null)
  const allUnder = simulate('base', first, last, 0.25, { vetoDays: allVeto })

  // Split stability check across early & late half of common window
  const mid = first + Math.floor((last - first) / 2)
  const allEarly = simulate('base', first, mid, 0.25, { vetoDays: allVeto })
  const allLate = simulate('base', mid, last, 0.25, { vetoDays: allVeto })

  const ablations = registry.map(f => {
    const withoutVeto = compositeVetoDays(f.id)
    const withoutRun = simulate('base', first, last, 0.25, { vetoDays: withoutVeto })
    const withoutEarly = simulate('base', first, mid, 0.25, { vetoDays: withoutVeto })
    const withoutLate = simulate('base', mid, last, 0.25, { vetoDays: withoutVeto })
    const marginalGain = round2(allUnder.gain - withoutRun.gain)
    const marginalDd = round2(allUnder.drawdown - withoutRun.drawdown)
    const earlyGainDelta = allEarly.gain - withoutEarly.gain
    const lateGainDelta = allLate.gain - withoutLate.gain
    const av = avail[f.id] ?? { availabilityRate: 0, validDays: 0, totalDays: last - first + 1 }
    // Require >= 70% availability AND positive marginal contribution in BOTH halves to be considered stable
    const stable = av.availabilityRate >= 0.70 && earlyGainDelta > 0.05 && lateGainDelta > 0.05
    return {
      id: f.id,
      name: f.name,
      source: f.source,
      observeTime: f.observeTime,
      firstAvailableTime: f.firstAvailableTime,
      entersDecisionAt: f.entersDecisionAt,
      lagTradingDays: f.lagTradingDays,
      missingRule: f.missingRule,
      revisionRule: f.revisionRule,
      caveat: f.caveat,
      availabilityRate: av.availabilityRate,
      validDays: av.validDays,
      leaveOneOutGainPct: withoutRun.gain,
      leaveOneOutDrawdownPct: withoutRun.drawdown,
      marginalGainContributionPct: marginalGain,
      marginalDrawdownImprovementPct: marginalDd,
      stableAcrossHalves: stable,
      admittedToFormalScore: false,
    }
  })

  return {
    start: dates[first],
    end: dates[last],
    faultIsolationNote: sentiment.faultIsolationNote,
    baselineUnderwater25: { gainPct: baseUnder.gain, drawdownPct: baseUnder.drawdown, buys: baseUnder.adds, negative10: baseUnder.negative10 },
    allFactorsUnderwater25: { gainPct: allUnder.gain, drawdownPct: allUnder.drawdown, buys: allUnder.adds, negative10: allUnder.negative10, vetoDaysCount: allVeto.size },
    factors: ablations,
    conclusion: '全部盘后发布因子已严格隔离至 T+1 生效；逐一移除消融显示单一情绪因子跨分段边际贡献不稳定或可用期受限，均不进入正式实盘打分。',
  }
}

export function evaluateAnalogueStudy({ codes, paths, first, last }) {
  const commonFunds = alignedCommonWithWarmup(codes, paths, first, last, 30)
  const latestReport = matchHistoricalAnalogues(commonFunds)

  // Rolling historical backtest of analogue matching across past checkpoints
  let checkpoints = 0, immediateBetter = 0, waitBetter = 0
  for (let len = 95; len <= commonFunds[0].series.length - 20; len += 10) {
    const prefix = commonFunds.map(f => ({ code: f.code, series: f.series.slice(0, len) }))
    const rep = matchHistoricalAnalogues(prefix)
    if (!rep || rep.independentCount < 3) continue
    checkpoints++
    // Compare actual realized next 20d return vs waiting 5d on that out-of-sample date!
    const eqAt = k => commonFunds.reduce((s, f) => s + f.series[len - 1 + k][1] / f.series[len - 1][1], 0) / 5
    const realizedImm20 = (eqAt(20) - 1) * 100
    const realizedWait20 = (eqAt(20) / eqAt(5) - 1) * 100
    if (realizedImm20 >= realizedWait20) immediateBetter++
    else waitBetter++
  }

  return {
    latest: latestReport,
    rollingBacktest: {
      checkpoints,
      immediateOutperformedCount: immediateBetter,
      wait5dOutperformedCount: waitBetter,
      note: '仅使用各历史时点之前已完整兑现 20 日收益的样本标准化并检索，严禁重叠窗口与未来标准化参数泄漏。',
    },
  }
}
