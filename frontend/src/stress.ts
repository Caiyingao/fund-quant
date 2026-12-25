// Task 09: Extreme Market Stress Testing with Deduplicated Look-Through Shock Transmission
// (prevents double-counting a disclosed stock and its parent sector factor!)
// plus Historical 1d & 5d VaR / CVaR (95% & 99%) with explicit tail sample counts.
import type { DecisionRow } from './conditions'
import type { Ma500 } from './report'

export interface StressScenarioItem {
  id: string
  label: string
  assumption: string
  transmissionMethod: string
  beforeLossYuan: number
  beforeLossPctEquity: number
  beforeLossPctTotal: number
  afterLossYuan: number
  afterLossPctEquity: number
  afterLossPctTotal: number
  cashBufferAfterYuan: number
  cashBufferCoverRatio: number | null
  fundContributionsAfter: { code: string; name: string; lossYuan: number; shockPct: number }[]
}

export interface VarMetricRow {
  horizonDays: 1 | 5
  confidence: 0.95 | 0.99
  windowSessions: number
  tailSampleCount: number
  reliable: boolean
  beforeVarYuan: number
  beforeCvarYuan: number
  afterVarYuan: number
  afterCvarYuan: number
  beforeCvarPctTotal: number
  afterCvarPctTotal: number
}

export interface ExtremeStressReport {
  asOf: string | null
  disclaimer: string
  equityBeforeYuan: number
  equityAfterYuan: number
  cashBeforeYuan: number
  cashAfterYuan: number
  scenarios: StressScenarioItem[]
  varTable: VarMetricRow[]
}

const round2 = (x: number) => Math.round(x * 100) / 100
const round1 = (x: number) => Math.round(x * 10) / 10

type ScenarioDef = {
  id: string
  label: string
  assumption: string
  transmissionMethod: string
  stockShock: (symbol: string, isShared: boolean) => number
  undisclosedSectorShock: (code: string, refSymbol?: string) => number
}

// Empirical / structural residual factor sensitivity applied ONLY to the undisclosed sleeve (1 - disclosedWeight),
// preventing any disclosed stock from being shocked twice!
const SCENARIO_DEFS: ScenarioDef[] = [
  {
    id: 'chinext_down_5',
    label: '创业板指跌 5%',
    assumption: '创业板指（399006）单日下跌 5.0%，主板与科创成长按板块相关性联动传导',
    transmissionMethod: '已披露创业板个股（300*）直接按 -5%×个股弹性(-5.5%)计；未披露剩余仓位按参考指数弹性传导，不重复扣损',
    stockShock: sym => sym.startsWith('sz30') ? -0.055 : sym.startsWith('sh68') ? -0.045 : sym.startsWith('hk') ? -0.025 : -0.032,
    undisclosedSectorShock: (code, ref) =>
      ref === 'sz399006' ? -0.050 : code === '020900' ? -0.046 : code === '017470' ? -0.048 : -0.042,
  },
  {
    id: 'star_chip_down_8',
    label: '科创芯片跌 8%',
    assumption: '上证科创板芯片指数（000685）单日急跌 8.0%，半导体及硬科技链条受冲击',
    transmissionMethod: '017470 联接基金按 95% 目标 ETF 仓位直接计 -7.6%（不再叠加穿透重仓）；主动基金已披露科创/半导体股单计，未披露仓位按芯片相关性扣损',
    stockShock: sym => sym.startsWith('sh68') ? -0.080 : sym.startsWith('sz30') ? -0.052 : sym === 'hk00981' || sym === 'hk01347' ? -0.068 : -0.030,
    undisclosedSectorShock: (code, ref) =>
      code === '017470' || ref === 'sh000685' ? -0.076 : code === '007491' ? -0.062 : code === '020900' ? -0.044 : -0.045,
  },
  {
    id: 'ai_compute_down_10',
    label: '算力与通信板块跌 10%',
    assumption: '通信设备与算力光模块板块急跌 10.0%',
    transmissionMethod: '020900 通信指数基金按 95% 跟踪仓位单计 -9.5%；其余基金已披露光模块/通信重仓股单计 -10%，未披露仓位按板块剩余暴露计',
    stockShock: sym => (sym.startsWith('sz300308') || sym.startsWith('sz300502') || sym.startsWith('sz300394') || sym.startsWith('sz002281') || sym.startsWith('sh603083') || sym === 'hk06869')
      ? -0.100
      : sym.startsWith('sz30') || sym.startsWith('sh68') ? -0.060 : -0.035,
    undisclosedSectorShock: (code, ref) =>
      code === '020900' || ref === 'csi931160' ? -0.095 : code === '024481' ? -0.068 : code === '016874' ? -0.065 : -0.055,
  },
  {
    id: 'hk_tech_down_7',
    label: '港股科技跌 7%',
    assumption: '恒生科技与港股半导体/互联网重仓同步下跌 7.0%（含跨市场情绪联动）',
    transmissionMethod: '已披露港股重仓（hk*）直接按 -7.0% 扣损一次；A 股已披露股按跨市场联动 -2.5% 计；未披露部分按基金历史港股/科技敏感度传导',
    stockShock: sym => sym.startsWith('hk') ? -0.070 : sym.startsWith('sh68') || sym.startsWith('sz30') ? -0.028 : -0.020,
    undisclosedSectorShock: code => code === '016874' ? -0.042 : code === '007491' ? -0.030 : -0.024,
  },
  {
    id: 'shared_holdings_down_10',
    label: '共同重仓同步跌 10%',
    assumption: '两只及以上基金共同持有的已披露前十大重仓股同步急跌 10.0%，独有重仓与未披露部分仅受 -2.0% 次生拖累',
    transmissionMethod: '严格按多基穿透识别共同股票（codes.length >= 2），仅共同重仓股扣 -10%，独有重仓与未披露仓位不重复套用集中冲击',
    stockShock: (_sym, isShared) => isShared ? -0.100 : -0.020,
    undisclosedSectorShock: () => -0.020,
  },
]

export function computeFundDeduplicatedShock(
  row: Pick<DecisionRow, 'fund' | 'snapshot'>,
  def: ScenarioDef,
  sharedSymbols: Set<string>,
  refSymbol?: string,
): { shockRatio: number; naiveAdditiveRatio: number } {
  const code = row.fund.code
  const stocks = row.snapshot?.risk?.stocks ?? []
  const discWeightSum = Math.min(0.95, stocks.reduce((s, st) => s + Math.max(0, st.weight), 0) / 100)

  // Index feeder funds have known ~95% target index exposure: never add ETF Top-10 stock shock ON TOP of 95% index shock!
  if ((code === '017470' && def.id === 'star_chip_down_8') || (code === '020900' && def.id === 'ai_compute_down_10')) {
    const direct = def.undisclosedSectorShock(code, refSymbol)
    const stockPart = stocks.reduce((s, st) => s + (st.weight / 100) * def.stockShock(st.symbol, sharedSymbols.has(st.symbol)), 0)
    return { shockRatio: direct, naiveAdditiveRatio: direct + stockPart }
  }

  let stockLoss = 0
  for (const st of stocks) {
    const w = Math.max(0, st.weight) / 100
    stockLoss += w * def.stockShock(st.symbol, sharedSymbols.has(st.symbol))
  }
  const undiscWeight = Math.max(0, 0.95 - discWeightSum)
  const sectorShock = def.undisclosedSectorShock(code, refSymbol)
  const residualLoss = undiscWeight * sectorShock
  // Naive double-counted comparison: full 95% equity shocked by sector PLUS disclosed stocks shocked again
  const naive = 0.95 * sectorShock + stockLoss
  return {
    shockRatio: Math.max(-0.25, stockLoss + residualLoss),
    naiveAdditiveRatio: naive,
  }
}

export function runExtremeStressTest(
  rows: DecisionRow[],
  cashBefore: number,
  additions: { code: string; amount: number }[] = [],
  ma500?: Ma500 | null,
  windowLimit = 176,
): ExtremeStressReport | null {
  if (rows.length !== 5) return null
  const asOf = rows[0].fund.latest
  const addMap = new Map(additions.map(a => [a.code, Math.max(0, a.amount)]))
  const totalAdd = [...addMap.values()].reduce((s, v) => s + v, 0)
  const cashBeforeSafe = Math.max(0, cashBefore)
  // If user is simulating a hypothetical top-up larger than recorded cashPool, cashAfter reflects remaining unspent cash >= 0
  const cashAfterSafe = Math.max(0, round2(cashBeforeSafe - totalAdd))

  const beforeAmts = rows.map(r => Math.max(0, r.holding.amount))
  const afterAmts = rows.map(r => Math.max(0, r.holding.amount + (addMap.get(r.fund.code) ?? 0)))
  const equityBefore = round2(beforeAmts.reduce((s, v) => s + v, 0))
  const equityAfter = round2(afterAmts.reduce((s, v) => s + v, 0))
  const totalBefore = Math.max(1, equityBefore + cashBeforeSafe)
  const totalAfter = Math.max(1, equityAfter + cashAfterSafe)

  // Identify stocks shared across >= 2 funds
  const stockHolders = new Map<string, number>()
  for (const r of rows) {
    const seenInFund = new Set<string>()
    for (const st of r.snapshot?.risk?.stocks ?? []) {
      if (!seenInFund.has(st.symbol)) {
        seenInFund.add(st.symbol)
        stockHolders.set(st.symbol, (stockHolders.get(st.symbol) ?? 0) + 1)
      }
    }
  }
  const sharedSymbols = new Set([...stockHolders.entries()].filter(([, cnt]) => cnt >= 2).map(([sym]) => sym))

  const scenarios: StressScenarioItem[] = SCENARIO_DEFS.map(def => {
    let bLoss = 0, aLoss = 0
    const contribs = rows.map((r, i) => {
      const refSym = ma500?.matches[r.fund.code]?.symbol
      const { shockRatio } = computeFundDeduplicatedShock(r, def, sharedSymbols, refSym)
      const lb = beforeAmts[i] * shockRatio
      const la = afterAmts[i] * shockRatio
      bLoss += lb
      aLoss += la
      return {
        code: r.fund.code,
        name: r.name,
        lossYuan: round2(la),
        shockPct: round2(shockRatio * 100),
      }
    })
    return {
      id: def.id,
      label: def.label,
      assumption: def.assumption,
      transmissionMethod: def.transmissionMethod,
      beforeLossYuan: round2(bLoss),
      beforeLossPctEquity: equityBefore > 0 ? round2((bLoss / equityBefore) * 100) : 0,
      beforeLossPctTotal: round2((bLoss / totalBefore) * 100),
      afterLossYuan: round2(aLoss),
      afterLossPctEquity: equityAfter > 0 ? round2((aLoss / equityAfter) * 100) : 0,
      afterLossPctTotal: round2((aLoss / totalAfter) * 100),
      cashBufferAfterYuan: cashAfterSafe,
      cashBufferCoverRatio: aLoss < -1 ? round2(cashAfterSafe / Math.abs(aLoss)) : null,
      fundContributionsAfter: contribs,
    }
  })

  // Scenario 6: Consecutive 5-day synchronized slide (historical worst 5-day cumulative drop across aligned common sessions)
  const commonLen = Math.min(windowLimit + 1, ...rows.map(r => r.fund.series.length))
  let dailyChanges: number[][] | null = null
  if (commonLen >= 30) {
    const refDates = rows[0].fund.series.slice(-commonLen).map(x => x[0])
    const aligned = rows.every(r => {
      const sub = r.fund.series.slice(-commonLen)
      return sub.length === commonLen && sub.every((x, idx) => x[0] === refDates[idx] && x[1] > 0)
    })
    if (aligned) {
      dailyChanges = rows.map(r => {
        const sub = r.fund.series.slice(-commonLen)
        return sub.slice(1).map((x, idx) => x[1] / sub[idx][1] - 1)
      })
    }
  }

  if (dailyChanges && dailyChanges[0].length >= 10) {
    const nDays = dailyChanges[0].length
    let worstIdx = 0, worstAfterLoss = Infinity
    for (let t = 0; t + 5 <= nDays; t++) {
      let sumAfter = 0
      for (let f = 0; f < 5; f++) {
        let cum = 1
        for (let k = 0; k < 5; k++) cum *= (1 + dailyChanges[f][t + k])
        sumAfter += afterAmts[f] * (cum - 1)
      }
      if (sumAfter < worstAfterLoss) { worstAfterLoss = sumAfter; worstIdx = t }
    }
    let bLoss5 = 0, aLoss5 = 0
    const contribs5 = rows.map((r, f) => {
      let cum = 1
      for (let k = 0; k < 5; k++) cum *= (1 + dailyChanges![f][worstIdx + k])
      const sr = cum - 1
      bLoss5 += beforeAmts[f] * sr
      aLoss5 += afterAmts[f] * sr
      return { code: r.fund.code, name: r.name, lossYuan: round2(afterAmts[f] * sr), shockPct: round2(sr * 100) }
    })
    const wDates = rows[0].fund.series.slice(-commonLen).map(x => x[0])
    scenarios.push({
      id: 'five_day_slide',
      label: '连续五日同步下跌',
      assumption: `重放共同样本最差连续 5 个交易日（${wDates[worstIdx + 1]} 至 ${wDates[worstIdx + 5]}）各基金真实累计跌幅`,
      transmissionMethod: '直接采用五只基金同一历史五日窗口的复权净值累计跌幅，包含基金自身真实仓位，无跨层重复扣损',
      beforeLossYuan: round2(bLoss5),
      beforeLossPctEquity: equityBefore > 0 ? round2((bLoss5 / equityBefore) * 100) : 0,
      beforeLossPctTotal: round2((bLoss5 / totalBefore) * 100),
      afterLossYuan: round2(aLoss5),
      afterLossPctEquity: equityAfter > 0 ? round2((aLoss5 / equityAfter) * 100) : 0,
      afterLossPctTotal: round2((aLoss5 / totalAfter) * 100),
      cashBufferAfterYuan: cashAfterSafe,
      cashBufferCoverRatio: aLoss5 < -1 ? round2(cashAfterSafe / Math.abs(aLoss5)) : null,
      fundContributionsAfter: contribs5,
    })
  }

  // Historical VaR & CVaR (1-day & non-overlapping / rolling 5-day, 95% & 99%)
  const varTable: VarMetricRow[] = []
  if (dailyChanges && dailyChanges[0].length >= 25) {
    const nDays = dailyChanges[0].length
    for (const horizonDays of [1, 5] as const) {
      // Use non-overlapping 5-day blocks when N >= 100, else rolling 5-day with explicit count
      const step = horizonDays === 5 ? 5 : 1
      const pnlBefore: number[] = []
      const pnlAfter: number[] = []
      for (let t = 0; t + horizonDays <= nDays; t += step) {
        let pb = 0, pa = 0
        for (let f = 0; f < 5; f++) {
          let cum = 1
          for (let k = 0; k < horizonDays; k++) cum *= (1 + dailyChanges[f][t + k])
          pb += beforeAmts[f] * (cum - 1)
          pa += afterAmts[f] * (cum - 1)
        }
        pnlBefore.push(pb)
        pnlAfter.push(pa)
      }
      pnlBefore.sort((a, b) => a - b)
      pnlAfter.sort((a, b) => a - b)
      const N = pnlBefore.length
      for (const confidence of [0.95, 0.99] as const) {
        const tailCount = Math.max(1, Math.floor((1 - confidence) * N))
        const varIdx = tailCount - 1
        const bVar = pnlBefore[varIdx]
        const aVar = pnlAfter[varIdx]
        const bCvar = pnlBefore.slice(0, tailCount).reduce((s, v) => s + v, 0) / tailCount
        const aCvar = pnlAfter.slice(0, tailCount).reduce((s, v) => s + v, 0) / tailCount
        varTable.push({
          horizonDays,
          confidence,
          windowSessions: N,
          tailSampleCount: tailCount,
          reliable: tailCount >= 5,
          beforeVarYuan: round2(bVar),
          beforeCvarYuan: round2(bCvar),
          afterVarYuan: round2(aVar),
          afterCvarYuan: round2(aCvar),
          beforeCvarPctTotal: round2((bCvar / totalBefore) * 100),
          afterCvarPctTotal: round2((aCvar / totalAfter) * 100),
        })
      }
    }
  }

  return {
    asOf,
    disclaimer: '以上情景属于静态压力假设与历史尾部统计，不代表未来发生概率，亦非极端情况下最大可能损失。',
    equityBeforeYuan: equityBefore,
    equityAfterYuan: equityAfter,
    cashBeforeYuan: cashBeforeSafe,
    cashAfterYuan: cashAfterSafe,
    scenarios,
    varTable,
  }
}
