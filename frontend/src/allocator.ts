import rules from './params.json' with { type: 'json' }
// Tasks 04 & 10: Five-fund causal budget allocators (Current Rank, Equal Weight,
// Shrunk Risk Parity, Volatility Target, Minimum Marginal Risk Contribution)
// and 6-plan Causal Opportunity Cost analysis.
// Strictly enforces gate-first eligibility: NEVER buys an unqualified fund to pad budget.
import type { HoldingsFile } from './portfolio'
import type { DecisionRow, Market } from './conditions'

const TRACKING_START = '2026-12-23'

export type AllocatorMethod = 'current_rank' | 'equal_weight' | 'risk_parity' | 'vol_target' | 'min_mrc'

export interface AllocatorMeta {
  id: AllocatorMethod
  label: string
  shortLabel: string
  description: string
}

export const ALLOCATOR_METHODS: AllocatorMeta[] = [
  { id: 'current_rank', label: '现行排序（正式）', shortLabel: '现行排序', description: `先按趋势转强/初步企稳分档，再按20日动量排序分配 ${rules.strongAllocPct}%/${rules.stableAllocPct}%（高波按 ${100*rules.highVolDiscount}% 计）` },
  { id: 'equal_weight', label: '合格等额（对照）', shortLabel: '合格等额', description: '仅在当日已通过企稳门控的合格基金间均分有效额度，受单基上限约束' },
  { id: 'risk_parity', label: '风险平价（收缩协方差）', shortLabel: '风险平价', description: `综合 20/60/120 日相关性、Ledoit-Wolf 对角收缩与重仓重叠惩罚，按逆风险权重分配` },
  { id: 'vol_target', label: '波动率目标（22%年化）', shortLabel: '波动目标', description: '组合年化波动高于 22% 目标时按比例缩减当次总投入、增留现金缓冲' },
  { id: 'min_mrc', label: '最小边际风险贡献（MRC）', shortLabel: '边际风险', description: '优先分配给对现有持仓边际波动贡献（MRC）更低的合格基金，抑制同向扎堆' },
]

export interface RiskSnapshotMetrics {
  annVolPct: number
  avgCorr20: number | null
  avgCorr60: number | null
  avgCorr120: number | null
  maxRiskContribCode: string | null
  maxRiskContribPct: number
  contributionsPct: Record<string, number>
}

export interface AllocatorResultItem {
  code: string
  name: string
  eligible: boolean
  amount: number
  weightInSpendPct: number
  reason: string
}

export interface AllocatorPlanResult {
  method: AllocatorMethod
  label: string
  isApprovedDefault: boolean
  preview: boolean
  blocked: string
  effectiveBudget: number
  committed: number
  ceiling: number
  totalAllocated: number
  remainingCash: number
  beforeRisk: RiskSnapshotMetrics | null
  afterRisk: RiskSnapshotMetrics | null
  items: AllocatorResultItem[]
}

const round2 = (x: number) => Math.round(x * 100) / 100
const round1 = (x: number) => Math.round(x * 10) / 10

function alignedReturns(rows: Pick<DecisionRow, 'fund'>[], window: number): number[][] | null {
  if (rows.length === 0) return null
  const ref = rows[0].fund.series
  if (ref.length < window + 1) return null
  const dates = ref.slice(-window - 1).map(r => r[0])
  const out: number[][] = []
  for (const r of rows) {
    const sub = r.fund.series.slice(-window - 1)
    if (sub.length !== window + 1) return null
    for (let i = 0; i < sub.length; i++) {
      if (sub[i][0] !== dates[i] || !(sub[i][1] > 0)) return null
    }
    const rets: number[] = []
    for (let i = 1; i < sub.length; i++) rets.push(sub[i][1] / sub[i - 1][1] - 1)
    out.push(rets)
  }
  return out
}

function sampleCovAndAvgCorr(retsByFund: number[][]): { cov: number[][]; avgCorr: number | null } {
  const m = retsByFund.length
  const T = retsByFund[0].length
  const means = retsByFund.map(rs => rs.reduce((s, v) => s + v, 0) / T)
  const centered = retsByFund.map((rs, i) => rs.map(v => v - means[i]))
  const cov: number[][] = Array.from({ length: m }, () => Array(m).fill(0))
  for (let i = 0; i < m; i++) {
    for (let j = i; j < m; j++) {
      let s = 0
      for (let t = 0; t < T; t++) s += centered[i][t] * centered[j][t]
      const v = (s / Math.max(1, T - 1)) * 252
      cov[i][j] = v
      cov[j][i] = v
    }
  }
  const corrs: number[] = []
  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) {
      const denom = Math.sqrt(cov[i][i] * cov[j][j])
      if (denom > 1e-12) corrs.push(cov[i][j] / denom)
    }
  }
  return {
    cov,
    avgCorr: corrs.length ? Math.round((corrs.reduce((s, v) => s + v, 0) / corrs.length) * 1000) / 1000 : null,
  }
}

export function buildShrunkCovariance(rows: Pick<DecisionRow, 'fund' | 'snapshot'>[], shrinkage = 0.25) {
  const r20 = alignedReturns(rows, 20)
  if (!r20) return null
  const r60 = alignedReturns(rows, 60)
  const r120 = alignedReturns(rows, 120)
  const s20 = sampleCovAndAvgCorr(r20)
  const s60 = r60 ? sampleCovAndAvgCorr(r60) : null
  const s120 = r120 ? sampleCovAndAvgCorr(r120) : null

  const m = rows.length
  const weights = s120 && s60 ? [0.45, 0.35, 0.20] : s60 ? [0.55, 0.45, 0.0] : [1.0, 0.0, 0.0]
  const blended: number[][] = Array.from({ length: m }, () => Array(m).fill(0))
  for (let i = 0; i < m; i++) {
    for (let j = 0; j < m; j++) {
      blended[i][j] = weights[0] * s20.cov[i][j] +
        (s60 ? weights[1] * s60.cov[i][j] : 0) +
        (s120 ? weights[2] * s120.cov[i][j] : 0)
    }
  }

  // Ledoit-Wolf style diagonal shrinkage + disclosed Top-10 stock overlap correlation floor
  const cov: number[][] = Array.from({ length: m }, () => Array(m).fill(0))
  for (let i = 0; i < m; i++) {
    cov[i][i] = Math.max(1e-6, blended[i][i])
  }
  for (let i = 0; i < m; i++) {
    const ovList = rows[i].snapshot?.risk?.overlap ?? []
    for (let j = i + 1; j < m; j++) {
      const codeJ = rows[j].fund.code
      const overlapPct = ovList.find(o => o.code === codeJ)?.weight ?? 0
      const shrunkOff = (1 - shrinkage) * blended[i][j]
      const sdProd = Math.sqrt(cov[i][i] * cov[j][j])
      const baseCorr = sdProd > 1e-9 ? shrunkOff / sdProd : 0
      // Disclosed common holdings (e.g., 15% overlap -> +0.075 correlation penalty, capped at 0.92)
      const penalizedCorr = overlapPct > 0
        ? Math.min(0.92, Math.max(baseCorr, baseCorr + 0.5 * (overlapPct / 100)))
        : baseCorr
      const val = penalizedCorr * sdProd
      cov[i][j] = val
      cov[j][i] = val
    }
  }
  return {
    cov,
    avgCorr20: s20.avgCorr,
    avgCorr60: s60?.avgCorr ?? null,
    avgCorr120: s120?.avgCorr ?? null,
  }
}

export function portfolioRiskFromCov(
  codes: string[],
  amounts: number[],
  covPack: ReturnType<typeof buildShrunkCovariance>,
): RiskSnapshotMetrics | null {
  if (!covPack) return null
  const total = amounts.reduce((s, v) => s + Math.max(0, v), 0)
  const contributionsPct: Record<string, number> = {}
  if (total <= 0) {
    codes.forEach(c => { contributionsPct[c] = 0 })
    return {
      annVolPct: 0,
      avgCorr20: covPack.avgCorr20,
      avgCorr60: covPack.avgCorr60,
      avgCorr120: covPack.avgCorr120,
      maxRiskContribCode: null,
      maxRiskContribPct: 0,
      contributionsPct,
    }
  }
  const w = amounts.map(a => Math.max(0, a) / total)
  const m = codes.length
  const sigmaW = Array(m).fill(0)
  for (let i = 0; i < m; i++) {
    let acc = 0
    for (let j = 0; j < m; j++) acc += covPack.cov[i][j] * w[j]
    sigmaW[i] = acc
  }
  const portVar = Math.max(1e-10, w.reduce((s, wi, i) => s + wi * sigmaW[i], 0))
  const annVolPct = round2(Math.sqrt(portVar) * 100)
  let maxCode: string | null = null
  let maxPct = -1
  codes.forEach((c, i) => {
    const rc = round1((w[i] * sigmaW[i] / portVar) * 100)
    contributionsPct[c] = rc
    if (rc > maxPct) { maxPct = rc; maxCode = c }
  })
  return {
    annVolPct,
    avgCorr20: covPack.avgCorr20,
    avgCorr60: covPack.avgCorr60,
    avgCorr120: covPack.avgCorr120,
    maxRiskContribCode: maxCode,
    maxRiskContribPct: Math.max(0, maxPct),
    contributionsPct,
  }
}

export function compareAllocators(
  rows: DecisionRow[],
  portfolio: HoldingsFile,
  marketState: Market,
  limit: number,
): AllocatorPlanResult[] {
  const safeLimit = Number.isFinite(limit) && limit > 0 ? round2(limit) : 0
  const { status, day, bookStatus } = marketState
  const preview = ['盘前', '午休', '已收盘', '休市'].includes(status)
  const blocked = status === '读取失败' ? '报告读取失败'
    : bookStatus && !(preview && bookStatus === '持仓未核实') ? bookStatus
    : !preview && !marketState.hasActive ? '等待本时段有效行情' : ''

  const pendingBuys = Object.values(portfolio.funds ?? {}).reduce(
    (sum, e) => sum + (e.pending?.side === 'buy' ? e.pending.amount : 0), 0,
  )
  const poolDraws = portfolio.poolDraws ?? []
  const sampleSeries = rows[0]?.fund.series ?? []
  const windowLength = sampleSeries.at(-1)?.[0] === day ? 20 : 19
  const winStartDay = sampleSeries.at(-windowLength)?.[0] ?? TRACKING_START
  const used20d = poolDraws.reduce((s, d) => (d.day >= winStartDay ? s + (Number(d.amount) || 0) : s), 0)
  const usedToday = poolDraws.reduce((s, d) => (d.day === day ? s + d.amount : s), 0)
  const recorded = portfolio.cashPool ?? 0
  const cashPool = safeLimit > 0 ? Math.max(recorded, safeLimit - usedToday) : 0
  const startPool = cashPool + used20d
  const rem20dAmt = Math.max(0, rules.rolling20dCapPct / 100 * startPool - used20d)
  const committed = round2(usedToday + pendingBuys)
  const rawDailyRem = cashPool > 0
    ? Math.max(0, Math.min(rules.dailyCapPct / 100 * (cashPool + usedToday) - usedToday, rem20dAmt) - pendingBuys)
    : 0
  const effectiveDailyCeiling = safeLimit > 0
    ? Math.floor(Math.max(0, Math.min(rawDailyRem, safeLimit - committed)) * 100) / 100
    : 0

  const baseTotalCost = rows.reduce((s, r) => s + r.holding.cost, 0)
  const codes = rows.map(r => r.fund.code)
  const currentAmounts = rows.map(r => r.holding.amount)
  const covPack = buildShrunkCovariance(rows)
  const beforeRisk = portfolioRiskFromCov(codes, currentAmounts, covPack)

  // Step 1: Identical eligibility gate across all 5 allocators!
  const evaluated = rows.map((r, index) => {
    const entry = portfolio.funds[r.fund.code]
    const advice = preview ? r.confirmedAdvice : r
    const costShare = baseTotalCost > 0 ? r.holding.cost / baseTotalCost : 0
    let skip = blocked
    if (!skip) {
      if (safeLimit <= 0) skip = '预算为零，全部保留现金'
      else if (effectiveDailyCeiling < rules.minOrderYuan) skip = committed >= safeLimit ? '今日预算已被已用或待确认款占用' : `扣除保护限额后可用不足 ${rules.minOrderYuan} 元`
      else if (!entry) skip = '缺少持仓记录'
      else if (entry.pending) skip = '先确认上一笔交易'
      else if (preview && r.fund.forDay < day) skip = '等待最近正式净值'
      else if (!preview && (!r.isLiveDecision || r.verdict === 'pending')) skip = r.plainHint || '等待有效行情'
      else if (r.holding.shares <= 0) skip = '当前空仓，不参与补仓分配'
      else if (advice.tone === 'sell' || advice.tone === 'reduce') skip = '触发减仓观察，暂不加仓'
      else if (!advice.dcaTier) skip = (preview ? r.guide?.hint ?? advice.reason : r.plainHint) || '未达到加仓企稳条件'
      else if (costShare >= rules.fundConcCapPct / 100) skip = `单只成本占比已达 ${round1(costShare * 100)}%（>=${rules.fundConcCapPct}%上限）`
    }
    const tier = skip ? null : advice.dcaTier
    // Per-fund base tier cap (never let one qualified fund swallow 100% of a multi-fund pool!)
    let maxTierPct = tier === 'strong' ? rules.strongAllocPct : tier === 'stable' ? rules.stableAllocPct : 0.0
    if (r.fund.volatility?.regime === '高波动') maxTierPct *= rules.highVolDiscount
    const maxFundTierYuan = Math.floor((cashPool * maxTierPct)) / 100
    return { row: r, index, skip, tier, maxTierPct, maxFundTierYuan }
  })

  const eligibleList = evaluated.filter(e => e.tier !== null)

  // Compute raw target weights over eligible funds for each method
  return ALLOCATOR_METHODS.map(meta => {
    const allocs = new Map<string, number>()
    codes.forEach(c => allocs.set(c, 0))

    if (!blocked && safeLimit > 0 && effectiveDailyCeiling >= rules.minOrderYuan && eligibleList.length > 0) {
      let methodCeiling = effectiveDailyCeiling
      if (meta.id === 'vol_target' && beforeRisk && beforeRisk.annVolPct > 22) {
        // Scale down incremental spend when portfolio annualized volatility exceeds 22% target
        const scale = Math.max(0.35, Math.min(1.0, 22 / beforeRisk.annVolPct))
        methodCeiling = Math.floor(effectiveDailyCeiling * scale * 100) / 100
      }

      if (meta.id === 'current_rank') {
        const sorted = [...eligibleList].sort((a, b) => {
          const tA = a.tier === 'strong' ? 1 : 0
          const tB = b.tier === 'strong' ? 1 : 0
          if (tB !== tA) return tB - tA
          if (b.row.allocation.mom20Pct !== a.row.allocation.mom20Pct) {
            return b.row.allocation.mom20Pct - a.row.allocation.mom20Pct
          }
          return a.row.holding.breakevenPct - b.row.holding.breakevenPct
        })
        let remAmt = methodCeiling
        let remPct = rules.dailyCapPct
        let runningCost = baseTotalCost
        for (const e of sorted) {
          const pctCap = Math.min(e.maxTierPct, remPct)
          let cand = Math.min((cashPool * pctCap) / 100, remAmt)
          const maxConc = runningCost > 0 ? Math.max(0, (rules.fundConcCapPct / 100 * runningCost - e.row.holding.cost) / (1 - rules.fundConcCapPct / 100)) : cand
          cand = Math.floor(Math.min(cand, maxConc) * 100) / 100
          if (cand < rules.minOrderYuan) continue
          allocs.set(e.row.fund.code, cand)
          remAmt = Math.max(0, round2(remAmt - cand))
          remPct = Math.max(0, remPct - (cand / cashPool) * 100)
          runningCost += cand
        }
      } else {
        // Weight-based distribution among eligible funds ONLY, respecting per-fund tier cap & 30% post-buy cost cap
        const rawScores = eligibleList.map(e => {
          const i = e.index
          const tierBoost = e.tier === 'strong' ? 1.35 : 1.0
          if (meta.id === 'equal_weight' || !covPack) return 1.0
          const cov = covPack.cov
          const ownVol = Math.sqrt(Math.max(1e-6, cov[i][i]))
          if (meta.id === 'risk_parity' || meta.id === 'vol_target') {
            // Inverse volatility * inverse average correlation with other eligible funds
            let corrSum = 0, corrCnt = 0
            for (const other of eligibleList) {
              if (other.index === i) continue
              const denom = Math.sqrt(cov[i][i] * cov[other.index][other.index])
              if (denom > 1e-9) { corrSum += Math.max(0, cov[i][other.index] / denom); corrCnt++ }
            }
            const avgEligCorr = corrCnt ? corrSum / corrCnt : 0
            return tierBoost / (ownVol * (1 + 0.75 * avgEligCorr))
          }
          // min_mrc: inverse marginal risk contribution to current portfolio holdings
          const totHold = currentAmounts.reduce((s, v) => s + Math.max(0, v), 0)
          if (totHold <= 0) return 1 / ownVol
          const wCur = currentAmounts.map(a => Math.max(0, a) / totHold)
          let mrc = 0
          for (let j = 0; j < rows.length; j++) mrc += cov[i][j] * wCur[j]
          return tierBoost / Math.max(0.02, mrc)
        })

        const scoreSum = rawScores.reduce((s, v) => s + v, 0)
        // Weight-based distribution among eligible funds ONLY.
        // Total spend target is bounded by min(methodCeiling, sum of eligible single-fund caps),
        // so different weighting schemes produce distinct per-fund allocations without padding unqualified funds!
        const sumEligibleCaps = eligibleList.reduce((s, e) => s + e.maxFundTierYuan, 0)
        let remPool = Math.min(methodCeiling, round2(sumEligibleCaps))
        let runningCost = baseTotalCost
        const activeIdx = new Set(eligibleList.map((_, idx) => idx))
        const provisional = eligibleList.map(() => 0)

        for (let pass = 0; pass < 4 && remPool >= 1 && activeIdx.size > 0; pass++) {
          const activeScoreSum = [...activeIdx].reduce((s, idx) => s + rawScores[idx], 0) || scoreSum
          let progressed = false
          for (const idx of [...activeIdx]) {
            const e = eligibleList[idx]
            const share = rawScores[idx] / activeScoreSum
            const desiredAdd = remPool * share
            const maxConc = runningCost > 0
              ? Math.max(0, (rules.fundConcCapPct / 100 * runningCost - (e.row.holding.cost + provisional[idx])) / (1 - rules.fundConcCapPct / 100))
              : cashPool * (rules.strongAllocPct / 100)
            // Allow risk-parity/MRC to overweight low-risk/diversifying eligible funds up to 20% of cashPool (strong cap)
            const hardFundCap = Math.min(Math.floor(cashPool * rules.strongAllocPct) / 100, Math.max(e.maxFundTierYuan, Math.floor(methodCeiling * 0.75 * 100) / 100))
            const room = Math.max(0, Math.min(hardFundCap - provisional[idx], maxConc))
            const add = Math.floor(Math.min(desiredAdd, room, remPool) * 100) / 100
            if (add >= 0.01) {
              provisional[idx] = round2(provisional[idx] + add)
              remPool = round2(Math.max(0, remPool - add))
              runningCost += add
              progressed = true
            }
            if (room - add < 0.5) activeIdx.delete(idx)
          }
          if (!progressed) break
        }
        eligibleList.forEach((e, idx) => {
          if (provisional[idx] >= rules.minOrderYuan) allocs.set(e.row.fund.code, round2(provisional[idx]))
        })
      }
    }

    const totalAllocated = round2([...allocs.values()].reduce((s, v) => s + v, 0))
    const remainingCash = safeLimit > 0 ? round2(Math.max(0, safeLimit - committed - totalAllocated)) : 0
    const afterAmounts = rows.map(r => r.holding.amount + (allocs.get(r.fund.code) ?? 0))
    const afterRisk = portfolioRiskFromCov(codes, afterAmounts, covPack)

    const items: AllocatorResultItem[] = evaluated.map(e => {
      const amount = allocs.get(e.row.fund.code) ?? 0
      const weightInSpendPct = totalAllocated > 0 ? round1((amount / totalAllocated) * 100) : 0
      const reason = amount > 0
        ? `${e.tier === 'strong' ? '趋势转强' : '初步企稳'} · 占本次投入 ${weightInSpendPct}%`
        : e.skip || `受单基风险上限或 ${rules.minOrderYuan} 元最低额约束未分配，余款留现金`
      return {
        code: e.row.fund.code,
        name: e.row.name,
        eligible: e.tier !== null,
        amount,
        weightInSpendPct,
        reason,
      }
    })

    return {
      method: meta.id,
      label: meta.label,
      isApprovedDefault: meta.id === 'current_rank',
      preview,
      blocked,
      effectiveBudget: safeLimit,
      committed,
      ceiling: effectiveDailyCeiling,
      totalAllocated,
      remainingCash,
      beforeRisk,
      afterRisk,
      items,
    }
  })
}
