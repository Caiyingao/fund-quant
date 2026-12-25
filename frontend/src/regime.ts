// Tasks 03 & 12: Five-State Causal Market Regime Identification
// (趋势上涨 / 震荡 / 趋势下跌 / 恐慌 / 反弹修复)
// and Causal Historical Analogue Matching (7 features, past-only standardization,
// non-overlapping matured 20d windows, immediate add vs wait comparison & low-sample guard).
import type { Fund, Snapshot } from './report'

export type MarketRegime5 = '趋势上涨' | '震荡' | '趋势下跌' | '恐慌' | '反弹修复'

export const REGIME_ORDER: MarketRegime5[] = ['趋势上涨', '反弹修复', '震荡', '趋势下跌', '恐慌']

export interface DailyRegimePoint {
  day: string
  regime: MarketRegime5
  indexLevel: number
  ret5dPct: number
  dd20dPct: number
  ma20Slope5dPct: number
  vol20AnnPct: number
  breadthAbove20: number
  uptrend20Above60: number
  sectorStrengthSpreadPct: number
  volumeActivityRatio: number
  concentrationSpreadPct: number
}

export interface AnalogueMatch {
  day: string
  regime: MarketRegime5
  distance: number
  ret5dPct: number
  ret10dPct: number
  ret20dPct: number
  downside20dPct: number
  wait5dTo20dPct: number
}

export interface HorizonDistribution {
  horizonDays: 5 | 10 | 20
  count: number
  medianPct: number | null
  p25Pct: number | null
  p75Pct: number | null
  p10Pct: number | null
  p90Pct: number | null
  worstDownsidePct: number | null
  upCount: number
  upRatio: number | null
}

export interface AnalogueReport {
  asOf: string
  currentRegime: MarketRegime5
  independentCount: number
  lowSample: boolean
  confidenceLabel: string
  featureNames: string[]
  immediateVsWait20d: {
    immediateMedianPct: number | null
    wait5dMedianPct: number | null
    immediateWorstDdPct: number | null
    wait5dWorstDdPct: number | null
    comparisonNote: string
  }
  horizons: HorizonDistribution[]
  matches: AnalogueMatch[]
}

const round2 = (x: number) => Math.round(x * 100) / 100

function quantileSorted(sorted: number[], q: number): number | null {
  if (!sorted.length) return null
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  const val = lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
  return round2(val)
}

// Strictly causal 5-state classification at every day t using ONLY data at indices <= t.
export function classifyRegime5Path(
  funds: Pick<Fund, 'code' | 'series'>[],
  expectedCount: 4 | 5 = 5,
  extraByDay?: Record<string, { volumeRatio?: number; sectorSpread?: number }>,
): DailyRegimePoint[] {
  if (funds.length !== expectedCount) return []
  const n = funds[0]?.series.length ?? 0
  if (n < 25) return []
  const dates = funds[0].series.map(r => r[0])
  for (const f of funds) {
    if (f.series.length !== n) return []
    for (let i = 0; i < n; i++) {
      if (f.series[i][0] !== dates[i] || !(f.series[i][1] > 0)) return []
    }
  }

  const eqIndex: number[] = [1.0]
  const eqDailyRets: number[] = [0.0]
  const eqMa20: number[] = [1.0]
  const out: DailyRegimePoint[] = []

  for (let i = 0; i < n; i++) {
    const day = dates[i]
    if (i > 0) {
      let rSum = 0
      for (let f = 0; f < expectedCount; f++) {
        rSum += funds[f].series[i][1] / funds[f].series[i - 1][1] - 1
      }
      const rAvg = rSum / expectedCount
      eqDailyRets.push(rAvg)
      eqIndex.push(eqIndex[i - 1] * (1 + rAvg))
      const winStart = Math.max(0, i - 19)
      const slice = eqIndex.slice(winStart, i + 1)
      eqMa20.push(slice.reduce((s, v) => s + v, 0) / slice.length)
    }

    const rowsAtI = funds.map(f => f.series[i])
    const breadth = rowsAtI.filter(r => r[2] > 0 && r[1] >= r[2]).length
    const uptrend = rowsAtI.filter(r => r[2] > 0 && r[3] > 0 && r[2] > r[3]).length
    const peak20 = Math.max(...eqIndex.slice(Math.max(0, i - 20), i + 1))
    const dd20 = (eqIndex[i] / peak20 - 1) * 100
    const ret5 = i >= 5 ? (eqIndex[i] / eqIndex[i - 5] - 1) * 100 : 0
    const ma20Slope5 = i >= 24 ? (eqMa20[i] / eqMa20[i - 5] - 1) * 100 : 0

    let vol20 = 20.0
    let activity = 1.0
    if (i >= 20) {
      const r20 = eqDailyRets.slice(i - 19, i + 1)
      const mu = r20.reduce((s, v) => s + v, 0) / r20.length
      const variance = r20.reduce((s, v) => s + (v - mu) ** 2, 0) / (r20.length - 1)
      vol20 = Math.sqrt(variance * 252) * 100
      const abs5 = eqDailyRets.slice(Math.max(1, i - 4), i + 1).reduce((s, v) => s + Math.abs(v), 0) / 5
      const abs20 = r20.reduce((s, v) => s + Math.abs(v), 0) / 20
      activity = abs20 > 1e-6 ? abs5 / abs20 : 1.0
    }

    // Cross-fund 20d return dispersion & Top-2 dominance (sector relative strength & concentration proxy)
    let sectorSpread = 0
    let concSpread = 0
    if (i >= 20) {
      const fRets20 = funds.map(f => (f.series[i][1] / f.series[i - 20][1] - 1) * 100).sort((a, b) => b - a)
      sectorSpread = fRets20[0] - fRets20[fRets20.length - 1]
      const mean20 = fRets20.reduce((s, v) => s + v, 0) / fRets20.length
      concSpread = ((fRets20[0] + fRets20[1]) / 2) - mean20
    }

    const ext = extraByDay?.[day]
    const volRatio = ext?.volumeRatio ?? activity
    const secStr = ext?.sectorSpread ?? sectorSpread

    // Causal recent 15-day deepest drawdown check for rebound_repair (uses only indices <= i!)
    let recentMinDd15 = dd20
    for (let k = Math.max(0, i - 15); k < i; k++) {
      recentMinDd15 = Math.min(recentMinDd15, out[k].dd20dPct)
    }

    // Normalize breadth thresholds when expectedCount === 4 in early 2-year replay
    const highBreadth = expectedCount === 5 ? 4 : 3
    const highUptrend = expectedCount === 5 ? 3 : 3
    const lowBreadth = 1

    let regime: MarketRegime5 = '震荡'
    if ((dd20 <= -9.0 && breadth <= lowBreadth && ret5 <= -3.0) || (dd20 <= -10.0 && ret5 <= -7.5) || (ret5 <= -9.5 && vol20 >= 28.0)) {
      regime = '恐慌'
    } else if (recentMinDd15 <= -7.0 && ((ret5 >= 2.5) || (ret5 >= 1.0 && breadth >= 2)) && (uptrend <= 2 || ma20Slope5 < 0.25 || dd20 <= -3.5)) {
      regime = '反弹修复'
    } else if (breadth >= highBreadth && uptrend >= highUptrend && ma20Slope5 >= 0.25 && dd20 > -5.5) {
      regime = '趋势上涨'
    } else if (breadth <= lowBreadth && uptrend <= 2 && (ma20Slope5 <= -0.25 || dd20 <= -5.5)) {
      regime = '趋势下跌'
    }

    out.push({
      day,
      regime,
      indexLevel: eqIndex[i],
      ret5dPct: round2(ret5),
      dd20dPct: round2(dd20),
      ma20Slope5dPct: round2(ma20Slope5),
      vol20AnnPct: round2(vol20),
      breadthAbove20: breadth,
      uptrend20Above60: uptrend,
      sectorStrengthSpreadPct: round2(secStr),
      volumeActivityRatio: round2(volRatio),
      concentrationSpreadPct: round2(concSpread),
    })
  }
  return out
}

// Task 12: 7-feature causal historical analogue matching
// Features: [dd20, ret5, ma20Slope5, breadthAbove20, vol20Ann, volumeActivity, sectorStrength+concentration]
export function matchHistoricalAnalogues(
  funds: Pick<Fund, 'code' | 'series'>[],
  snapshots?: Snapshot[],
  maxMatches = 8,
  distanceCap = 2.65,
): AnalogueReport | null {
  const path = classifyRegime5Path(funds, 5)
  if (path.length < 65) return null
  const endIdx = path.length - 1
  const current = path[endIdx]

  // Optional current live/confirmed portfolio holding overlap adjustment on the 7th feature
  const liveOverlapBonus = snapshots
    ? snapshots.reduce((s, sn) => s + ((sn.risk?.overlap?.[0]?.weight ?? 0) / 5), 0)
    : 0

  const featureNames = [
    '20日区间回撤',
    '近5日涨跌幅',
    '均线5日斜率',
    '守住20日线宽度',
    '20日年化波动率',
    '量能活跃比',
    '行业分化与集中度',
  ]

  const extractVec = (idx: number): number[] => {
    const p = path[idx]
    return [
      p.dd20dPct,
      p.ret5dPct,
      p.ma20Slope5dPct,
      p.breadthAbove20 + 0.5 * p.uptrend20Above60,
      p.vol20AnnPct,
      p.volumeActivityRatio,
      p.sectorStrengthSpreadPct + 0.5 * p.concentrationSpreadPct + (idx === endIdx ? liveOverlapBonus * 0.05 : 0),
    ]
  }

  // Strictly exclude indices > endIdx - 20 whose 20-day forward returns have NOT fully materialized yet!
  // Also start at index >= 25 so all 20-day rolling features are fully warmed up.
  const firstCand = 25
  const lastCand = endIdx - 20
  if (lastCand - firstCand < 15) return null

  const pastVectors: { idx: number; vec: number[] }[] = []
  for (let idx = firstCand; idx <= lastCand; idx++) {
    pastVectors.push({ idx, vec: extractVec(idx) })
  }

  // Compute standardization mean & std ONLY from historical matured pool [firstCand .. lastCand]
  const dim = 7
  const means = Array(dim).fill(0)
  const stds = Array(dim).fill(1)
  for (let k = 0; k < dim; k++) {
    const vals = pastVectors.map(x => x.vec[k])
    const mu = vals.reduce((s, v) => s + v, 0) / vals.length
    const v = vals.reduce((s, x) => s + (x - mu) ** 2, 0) / Math.max(1, vals.length - 1)
    means[k] = mu
    stds[k] = Math.max(1e-4, Math.sqrt(v))
  }

  const targetVec = extractVec(endIdx)
  const zDist = (vec: number[]) => {
    let sumSq = 0
    for (let k = 0; k < dim; k++) {
      const z = (vec[k] - targetVec[k]) / stds[k]
      sumSq += z * z
    }
    return Math.sqrt(sumSq / dim)
  }

  const ranked = pastVectors
    .map(item => ({ idx: item.idx, distance: zDist(item.vec) }))
    .sort((a, b) => a.distance - b.distance)

  const chosen: AnalogueMatch[] = []
  for (const cand of ranked) {
    if (cand.distance > distanceCap || chosen.length >= maxMatches) break
    // Enforce >= 20 trading days separation so NO two matched windows share overlapping 20-day outcomes!
    if (chosen.some(_ => false)) continue
    if (chosenIndicesOverlap(chosen, path, cand.idx, 20)) continue

    const baseLvl = path[cand.idx].indexLevel
    const r5 = (path[cand.idx + 5].indexLevel / baseLvl - 1) * 100
    const r10 = (path[cand.idx + 10].indexLevel / baseLvl - 1) * 100
    const r20 = (path[cand.idx + 20].indexLevel / baseLvl - 1) * 100
    let minLvl = baseLvl
    for (let h = 1; h <= 20; h++) minLvl = Math.min(minLvl, path[cand.idx + h].indexLevel)
    const downside20 = (minLvl / baseLvl - 1) * 100
    // Compare waiting 5 trading days: enter at cand.idx + 5 only if causal breadth >= 2 on cand.idx + 5, else stay cash (0%)
    const waitBase = path[cand.idx + 5]
    const waitRet = waitBase.breadthAbove20 >= 2
      ? (path[cand.idx + 20].indexLevel / waitBase.indexLevel - 1) * 100
      : 0

    chosen.push({
      day: path[cand.idx].day,
      regime: path[cand.idx].regime,
      distance: round2(cand.distance),
      ret5dPct: round2(r5),
      ret10dPct: round2(r10),
      ret20dPct: round2(r20),
      downside20dPct: round2(downside20),
      wait5dTo20dPct: round2(waitRet),
    })
  }

  const count = chosen.length
  const lowSample = count < 8
  const summarizeHorizon = (horizonDays: 5 | 10 | 20, getter: (m: AnalogueMatch) => number): HorizonDistribution => {
    const vals = chosen.map(getter).sort((a, b) => a - b)
    const downs = chosen.map(m => m.downside20dPct).sort((a, b) => a - b)
    const upCount = vals.filter(v => v > 0).length
    return {
      horizonDays,
      count,
      medianPct: quantileSorted(vals, 0.50),
      p25Pct: quantileSorted(vals, 0.25),
      p75Pct: quantileSorted(vals, 0.75),
      p10Pct: quantileSorted(vals, 0.10),
      p90Pct: quantileSorted(vals, 0.90),
      worstDownsidePct: downs.length ? downs[0] : null,
      upCount,
      // Suppress high-confidence win-rate percentages when independent sample count < 8
      upRatio: !lowSample && count > 0 ? round2(upCount / count) : null,
    }
  }

  const imm20 = chosen.map(m => m.ret20dPct).sort((a, b) => a - b)
  const wait20 = chosen.map(m => m.wait5dTo20dPct).sort((a, b) => a - b)
  const downs20 = chosen.map(m => m.downside20dPct).sort((a, b) => a - b)

  return {
    asOf: current.day,
    currentRegime: current.regime,
    independentCount: count,
    lowSample,
    confidenceLabel: count === 0
      ? '无匹配样本'
      : lowSample
        ? `独立样本偏少（${count} 段 < 8 段），仅展示分位分布，不报高置信胜率`
        : `共 ${count} 段无重叠独立样本（历史分位参考，非未来收益承诺）`,
    featureNames,
    immediateVsWait20d: {
      immediateMedianPct: quantileSorted(imm20, 0.50),
      wait5dMedianPct: quantileSorted(wait20, 0.50),
      immediateWorstDdPct: downs20.length ? downs20[0] : null,
      wait5dWorstDdPct: wait20.length ? Math.min(0, wait20[0]) : null,
      comparisonNote: '立即投入按起点至+20日计；等5日按第5日收盘若守住至少2只均线则持有至+20日、否则留现金计。',
    },
    horizons: [
      summarizeHorizon(5, m => m.ret5dPct),
      summarizeHorizon(10, m => m.ret10dPct),
      summarizeHorizon(20, m => m.ret20dPct),
    ],
    matches: chosen,
  }
}

function chosenIndicesOverlap(chosen: AnalogueMatch[], path: DailyRegimePoint[], candIdx: number, minGap: number) {
  for (const m of chosen) {
    const existingIdx = path.findIndex(p => p.day === m.day)
    if (existingIdx >= 0 && Math.abs(existingIdx - candIdx) < minGap) return true
  }
  return false
}
