// Tasks 06 & 07: Strategy/model version governance, promotion/rollback drills,
// pre-registered experiment ledger (retaining failures), DSR, PBO (CSCV), block bootstrap & fragility.
import assert from 'node:assert/strict'

export const APPROVED_FUND_CODES = ['024481', '020900', '017470', '007491', '016874']

export const STRATEGY_REGISTRY = [
  {
    id: 'trade-v1.0',
    role: 'trading',
    status: 'approved',
    baseMode: 'base',
    trainCutoff: '2026-12-23',
    dataVersion: 'nav-2026-12-24/quarters-10q',
    codeCommit: 'd567ad5',
    scope: APPROVED_FUND_CODES,
    description: '三态滞回风控（LOSS 企稳/转强补仓 · PENDING 观察 · ARMED 利润保护 · 绝不带亏卖出）',
    params: {
      armReturnPct: 10.0,
      safeFloorPct: 3.0,
      floorBandHighPct: 6.0,
      halfPeakPct: 20.0,
      halfKeepRatio: 0.50,
      downConfirmDays: 2,
      stableCooldownDays: 10,
      maFast: 20,
      maSlow: 60,
      stableAllocPct: 10.0,
      strongAllocPct: 20.0,
      highVolDiscount: 0.50,
      dailyCapPct: 30.0,
      rolling20dCapPct: 50.0,
      fundConcCapPct: 30.0,
      minOrderYuan: 10.0,
    },
  },
  {
    id: 'quote-ridge-v1.0',
    role: 'valuation_trading',
    status: 'approved',
    baseMode: 'quoteModel',
    trainCutoff: '2026-12-24',
    dataVersion: 'etf7-top10-qfq-101d',
    codeCommit: 'd567ad5',
    scope: APPROVED_FUND_CODES,
    description: '正式交易判断估值模型（60日岭回归 + 前20日验证择优重仓融合 + 保守P90误差带）',
    params: {
      trainWindow: 60,
      valWindow: 40,
      activeHalflife: 25,
      lambdaActive: 10.0,
      lambdaIndex: 5.0,
      minTop10WeightPct: 25.0,
      minRealtimeWeightRatio: 0.45,
      driftMarginMultiplier: 1.3,
    },
  },
  {
    id: 'val-adaptive-v1.1',
    role: 'valuation_display',
    status: 'display_only',
    baseMode: 'valuationModel',
    trainCutoff: '2026-12-24',
    dataVersion: 'minute-486d-hk55d',
    codeCommit: 'd567ad5',
    scope: ['024481', '016874'],
    description: '财通与广发页面展示估值模型（40日半衰期12天有界动态重仓权重，严禁直接用于买卖信号）',
    params: {
      window: 40,
      halflife: 12,
      stockPenalty: 180.0,
      etfPenalty: 25.0,
      weightClip: [0.1, 2.0],
      minValidDays: 25,
      minWeightPct: 25.0,
      maxHkBasketShare: 0.30,
    },
  },
  {
    id: 'cand-trend-v1',
    role: 'trading_candidate',
    status: 'candidate_simulation',
    baseMode: 'trend',
    trainCutoff: '2026-12-23',
    dataVersion: 'nav-2026-12-24/quarters-10q',
    codeCommit: 'd567ad5',
    scope: APPROVED_FUND_CODES,
    description: '双均线排列分档目标仓位候选（4% / 12% / 20%，含亏损减仓模拟）',
    params: { cadenceDays: 5, stepCapPct: 4.0, minDeltaPct: 1.5, tiers: [0.04, 0.12, 0.20] },
  },
  {
    id: 'cand-voltarget-v1',
    role: 'trading_candidate',
    status: 'candidate_simulation',
    baseMode: 'vol',
    trainCutoff: '2026-12-23',
    dataVersion: 'nav-2026-12-24/quarters-10q',
    codeCommit: 'd567ad5',
    scope: APPROVED_FUND_CODES,
    description: '25% 组合年化波动率目标控仓候选',
    params: { targetAnnVol: 0.25, exposureBounds: [0.20, 1.00], cadenceDays: 5 },
  },
  {
    id: 'cand-crowd-v1',
    role: 'trading_candidate',
    status: 'candidate_simulation',
    baseMode: 'crowd',
    trainCutoff: '2026-12-23',
    dataVersion: 'nav-2026-12-24/quarters-10q',
    codeCommit: 'd567ad5',
    scope: APPROVED_FUND_CODES,
    description: '板块走弱与成交拥挤减半防守候选',
    params: { volumeRankHot: 90, move20HotPct: 10.0, penaltyScale: 0.50 },
  },
  {
    id: 'cand-mix-v1',
    role: 'trading_candidate',
    status: 'candidate_simulation',
    baseMode: 'mix',
    trainCutoff: '2026-12-23',
    dataVersion: 'nav-2026-12-24/quarters-10q',
    codeCommit: 'd567ad5',
    scope: APPROVED_FUND_CODES,
    description: '市场环境评分 + 波动控仓 + 20日动量分档综合候选（5日评估）',
    params: { cadenceDays: 5, rankWeights: [0.24, 0.22, 0.20, 0.18, 0.16] },
  },
  {
    id: 'cand-monthly-v1',
    role: 'trading_candidate',
    status: 'candidate_simulation',
    baseMode: 'monthly',
    trainCutoff: '2026-12-23',
    dataVersion: 'nav-2026-12-24/quarters-10q',
    codeCommit: 'd567ad5',
    scope: APPROVED_FUND_CODES,
    description: '低频 20 交易日综合调仓候选（降低换手与赎回摩擦）',
    params: { cadenceDays: 20, rankWeights: [0.24, 0.22, 0.20, 0.18, 0.16] },
  },
  {
    id: 'cand-defense-v1',
    role: 'trading_candidate',
    status: 'candidate_simulation',
    baseMode: 'defense',
    trainCutoff: '2026-12-23',
    dataVersion: 'nav-2026-12-24/quarters-10q',
    codeCommit: 'd567ad5',
    scope: APPROVED_FUND_CODES,
    description: '三阶段组合宽度防守与恢复候选（20% / 50% / 80%）',
    params: { stages: [20, 50, 80], shockDdPct: -8.0, cadenceDays: 5 },
  },
  {
    id: 'cand-adaptive-fusion-v1',
    role: 'trading_candidate',
    status: 'candidate_simulation',
    baseMode: 'adaptive',
    trainCutoff: '2026-12-23',
    dataVersion: 'nav-2026-12-24/quarters-10q',
    codeCommit: 'd567ad5',
    scope: APPROVED_FUND_CODES,
    description: '四态动态风控与组合回撤断路器融合候选',
    params: { halfBrakeDdPct: -7.0, quarterBrakeDdPct: -12.0, targetAnnVol: 0.25 },
  },
  {
    id: 'cand-meanrev-ma500-v1',
    role: 'trading_candidate',
    status: 'candidate_simulation',
    baseMode: 'multiBlend',
    trainCutoff: '2026-12-23',
    dataVersion: 'nav-2026-12-24/indexes5-500d',
    codeCommit: 'd567ad5',
    scope: APPROVED_FUND_CODES,
    description: '五指数 MA500 偏离倍率与现行策略预算融合候选',
    params: { gapTiers: [-30, -20, -10, 10, 20], multipliers: [2.0, 1.5, 1.2, 1.0, 0.7, 0.5] },
  },
  {
    id: 'cand-riskparity-v1',
    role: 'allocator_candidate',
    status: 'candidate_simulation',
    baseMode: 'riskParity',
    trainCutoff: '2026-12-24',
    dataVersion: 'nav-2026-12-24/quarters-10q',
    codeCommit: 'd567ad5',
    scope: APPROVED_FUND_CODES,
    description: '协方差收缩与重仓重叠惩罚的风险平价预算分配候选（遵守原加仓资格门控）',
    params: { corrWindows: [20, 60, 120], shrinkage: 0.25, overlapPenalty: 0.50 },
  },
  {
    id: 'cand-staged-trim-v1',
    role: 'trading_candidate',
    status: 'candidate_simulation',
    baseMode: 'stagedTrim',
    trainCutoff: '2026-12-23',
    dataVersion: 'nav-2026-12-24/extended-2023',
    codeCommit: 'd567ad5',
    scope: APPROVED_FUND_CODES,
    description: '深亏 20% 单次限幅减仓与企稳分批再入场模拟候选',
    params: { lossThresholdPct: -20.0, belowMaStreak: 10, maxCutRatio: 0.20, refillWaitDays: 5 },
  },
]

export const PROMOTION_POLICY = {
  approvedTradingVersion: 'trade-v1.0',
  approvedQuoteVersion: 'quote-ridge-v1.0',
  prospectiveAnchor: '2026-12-24',
  checkpointsDays: [20, 60, 120],
  autoPromoteByDaysAllowed: false,
  gates: {
    minForwardSessions: 60,
    minMaturedSignals: 15,
    minDistinctRegimes: 2,
    minTailCoverageRate: 0.95,
    maxPboWhenReliable: 0.35,
    minDsrWhenReliable: 0.65,
    requireBeatBaselineSharpe: true,
    requireBeatEqualDca: true,
    maxDrawdownRatioVsBaseline: 1.0,
    targetDrawdownReductionRatio: 0.20,
  },
  redlines: {
    maxConsecutiveMissingDays: 2,
    minRolling20dCoverageRate: 0.80,
    maxTailMaePctPt: 1.50,
    minTailChecksForMaeStop: 5,
    maxOutsideBandRate: 0.35,
    maxP90DegradationRatio: 1.25,
    maxP90AbsPctPt: 1.80,
    maxForwardDrawdownBreachPctPt: 5.0,
  },
}

export const EXPERIMENT_LEDGER = [
  {
    id: 'exp-00-base-hysteresis',
    title: '三态滞回风控与亏损不卖基线',
    registeredAt: '2026-12-23',
    hypothesis: '企稳3日/转强5日分批补仓 + 10%利润武装保护可在不割肉约束下控制追高与过早止盈。',
    paramRange: '固定预设阈值（MA20/60，日上限30%，20日上限50%，单基30%）',
    primaryMetric: '区间净收益、最大回撤、加仓10日负收益笔数',
    failureCriteria: '长期跑输等额定投且最大回撤无改善',
    status: 'approved_baseline',
    summary: '现行唯一正式批准实盘策略（trade-v1.0），两年样本 +49.07% / 回撤 -19.37%。',
  },
  {
    id: 'exp-01-3layer-hard-filter',
    title: '大盘/板块/重仓三层风险强制拦截加仓',
    registeredAt: '2026-12-23',
    hypothesis: '三层风险至少两层偏弱时跳过已有持仓补仓，可减少下跌中继错误加仓。',
    paramRange: '偏弱层数阈值 >= 2（无自由参数调优）',
    primaryMetric: '配对期末资产、最大回撤、10日负向加仓笔数',
    failureCriteria: '误拦反弹初期有效加仓且滚动窗口胜率不显著',
    status: 'failed',
    summary: '失败留档：拦下3月天弘(+4.02%)与广发(+2.71%)盈利加仓，留下唯一负向加仓；136个重叠60日窗口仅9次占优、23次更低。仅作风险提示，不启用强制拦截。',
  },
  {
    id: 'exp-02-val-direct-trading',
    title: '14:45 动态重仓权重估值直接替换交易信号',
    registeredAt: '2026-12-25',
    hypothesis: '财通、广发动态重仓权重模型降低 14:45 估值 MAE 后，直接参与买卖可提升策略收益。',
    paramRange: '窗口40日、半衰期12日、个股岭惩罚180、ETF惩罚25、权重裁剪[0.1, 2.0]×披露权重',
    primaryMetric: '五基共同176日区间收益率与最大回撤（初始浮亏25%）',
    failureCriteria: '估值误差下降但实盘决策器收益下降或回撤扩大，或近期P90大误差恶化',
    status: 'failed',
    summary: '失败留档：14:45 估值 MAE 从 0.7165 降至 0.6138，但区间收益从 +15.328% 降至 +12.336%（-2.992%），最大回撤从 -31.962% 扩至 -34.009%，且近20日 P90 误差上升。严格维持展示与交易分离。',
  },
  {
    id: 'exp-03-rolling-scale-tuning',
    title: '动态风控 120 日滚动调参（0.75 / 1.0 / 1.25 倍）',
    registeredAt: '2026-12-24',
    hypothesis: '按过去120日收益减回撤择优风险敞口倍数，在后续无重叠40日可优于固定1倍参数。',
    paramRange: 'scale ∈ {0.75, 1.0, 1.25}，训练120日、间隔1日、测试40日无重叠',
    primaryMetric: '连续账户累计收益与最大回撤',
    failureCriteria: '滚动调参连续账户收益低于固定参数且回撤更深',
    status: 'failed',
    summary: '失败留档：2025-06-26 至 2026-12-17 连续账户滚动调参 +29.81% / -10.45%，劣于固定1倍参数 +34.86% / -8.62% 及原规则 +55.25% / -18.32%。不启用在线自动调参。',
  },
  {
    id: 'exp-04-monthly-cadence-posthoc',
    title: '综合策略改为 20 日低频评估（观察后追加）',
    registeredAt: '2026-12-23',
    hypothesis: '延长评估间隔至20个交易日可减少频繁换仓损耗与卖飞反弹。',
    paramRange: 'cadence = 20d，首次调仓偏移 offset ∈ [0, 19]',
    primaryMetric: '区间收益、回撤及调仓日偏移极差',
    failureCriteria: '对起始调仓日期极度敏感或样本内事后调频',
    status: 'simulation_only',
    summary: '观察留档：主样本收益 +13.64% / -17.46%，但仅改变起始调仓偏移日收益即在 +1.46% 至 +23.61% 大幅波动（极差 22.15 个百分点），起点依赖过强，保持模拟。',
  },
  {
    id: 'exp-05-loss-trim-reentry',
    title: '深亏 20% 限幅减仓与分批恢复模拟',
    registeredAt: '2026-12-24',
    hypothesis: '深套且均线空头连跌时小幅减仓 20%、企稳后分批回补可降低极端回撤。',
    paramRange: '浮亏 <= -20%，连跌破 MA20 10日，单次最多减 20%，回补冷却 >= 5日',
    primaryMetric: '全期与独立分段最大回撤、卖后10日反弹率、扣费差额',
    failureCriteria: '卖后反弹比例高导致踏空损耗，改变实盘不割肉约束风险大',
    status: 'simulation_only',
    summary: '模拟观察：动态模型卖出可跟踪67笔中34笔10日内反弹（50.7%）；分批恢复在多个60日独立分段回撤反而更深，严格保留在模拟账户观察。',
  },
  {
    id: 'exp-06-group-cap-deposits',
    title: '不定额到账下同向参考指数 55% 集中度上限',
    registeredAt: '2026-12-24',
    hypothesis: '限制单一参考指数同向组加仓后不超过基金市值 55%，可缓解科技通信芯片同步回撤。',
    paramRange: '24组固定随机到账路径，组上限 55%，对比原规则与每笔减半',
    primaryMetric: '24路径配对期末资产中位差与回撤改善次数',
    failureCriteria: '24路径共享同一段行情，独立市场周期样本不足',
    status: 'candidate',
    summary: '候选观察：已纳入首页同向集中度风险提示，待60+新交易日不同市场状态进一步检验后再评估是否进入正式分配约束。',
  },
]

const round = (x, d = 4) => Number.isFinite(x) ? Number(x.toFixed(d)) : null

export function reproduceVersion(versionId) {
  const entry = STRATEGY_REGISTRY.find(v => v.id === versionId)
  if (!entry) return null
  return structuredClone({
    ...entry,
    reproducible: true,
    entrypoint: entry.role.startsWith('valuation')
      ? 'backend/intraday.py :: fit()'
      : entry.role === 'allocator_candidate'
        ? 'frontend/src/allocator.ts :: allocateCandidates()'
        : entry.baseMode === 'base'
          ? 'frontend/src/conditions.ts :: buildAllDecisions()'
          : `backend/replay.mjs :: simulate('${entry.baseMode}')`,
  })
}

export function evaluatePromotion(candidateId, metrics = {}) {
  const entry = STRATEGY_REGISTRY.find(v => v.id === candidateId)
  if (!entry) throw new Error(`未知策略版本: ${candidateId}`)
  const g = PROMOTION_POLICY.gates
  const reasons = []
  const forwardDays = metrics.forwardSessions ?? 0
  const signals = metrics.maturedSignals ?? 0
  const regimes = metrics.distinctRegimes ?? 0
  const coverage = metrics.tailCoverageRate ?? null
  if (forwardDays < g.minForwardSessions) {
    reasons.push(`冻结后真实前瞻仅 ${forwardDays}/${g.minForwardSessions} 个交易日`)
  }
  if (signals < g.minMaturedSignals) {
    reasons.push(`已到期有效信号仅 ${signals}/${g.minMaturedSignals} 笔`)
  }
  if (regimes < g.minDistinctRegimes) {
    reasons.push(`经历市场状态仅 ${regimes}/${g.minDistinctRegimes} 类`)
  }
  if (coverage !== null && coverage < g.minTailCoverageRate) {
    reasons.push(`尾盘有效覆盖率 ${(coverage * 100).toFixed(1)}% 低于 ${(g.minTailCoverageRate * 100).toFixed(0)}%`)
  }
  if (metrics.pboReliable && Number.isFinite(metrics.pbo) && metrics.pbo > g.maxPboWhenReliable) {
    reasons.push(`回测过拟合概率 PBO=${metrics.pbo.toFixed(3)} 高于上限 ${g.maxPboWhenReliable}`)
  }
  if (metrics.dsrReliable && Number.isFinite(metrics.dsr) && metrics.dsr < g.minDsrWhenReliable) {
    reasons.push(`修正夏普 DSR=${metrics.dsr.toFixed(3)} 低于门槛 ${g.minDsrWhenReliable}`)
  }
  if (Number.isFinite(metrics.sharpe) && Number.isFinite(metrics.baselineSharpe) && metrics.sharpe <= metrics.baselineSharpe) {
    reasons.push(`样本外夏普 ${metrics.sharpe.toFixed(2)} 未优于现行正式版 ${metrics.baselineSharpe.toFixed(2)}`)
  }
  if (Number.isFinite(metrics.gain) && Number.isFinite(metrics.equalDcaGain) && metrics.gain <= metrics.equalDcaGain) {
    reasons.push(`样本外扣费收益 ${metrics.gain.toFixed(2)}% 未优于等额定投 ${metrics.equalDcaGain.toFixed(2)}%`)
  }
  if (Number.isFinite(metrics.drawdown) && Number.isFinite(metrics.baselineDrawdown) &&
      metrics.drawdown < metrics.baselineDrawdown) {
    reasons.push(`最大回撤 ${metrics.drawdown.toFixed(2)}% 深于现行正式版 ${metrics.baselineDrawdown.toFixed(2)}%`)
  }
  const nextCheckpoint = PROMOTION_POLICY.checkpointsDays.find(d => d > forwardDays) ?? 120
  const eligible = reasons.length === 0
  return {
    candidateId,
    approvedActiveId: PROMOTION_POLICY.approvedTradingVersion,
    eligibleForManualApproval: eligible,
    autoPromoted: false,
    decision: eligible ? 'ready_for_manual_review' : 'continue_observation',
    nextCheckpointDays: nextCheckpoint,
    reasons,
  }
}

export function evaluateRollback(runtime = {}, ledgerRecords = []) {
  const r = PROMOTION_POLICY.redlines
  const activeVersion = runtime.activeVersion ?? PROMOTION_POLICY.approvedTradingVersion
  const fallbackVersion = runtime.activeRole === 'valuation_trading'
    ? PROMOTION_POLICY.approvedQuoteVersion
    : PROMOTION_POLICY.approvedTradingVersion
  const triggers = []
  if ((runtime.consecutiveMissingDays ?? 0) >= r.maxConsecutiveMissingDays) {
    triggers.push(`连续缺失尾盘数据 ${runtime.consecutiveMissingDays} 日（红线 ${r.maxConsecutiveMissingDays} 日）`)
  }
  if (Number.isFinite(runtime.rolling20dCoverageRate) && runtime.rolling20dCoverageRate < r.minRolling20dCoverageRate) {
    triggers.push(`近20日有效覆盖率 ${(runtime.rolling20dCoverageRate * 100).toFixed(1)}% 低于 80%`)
  }
  if ((runtime.tailChecks ?? 0) >= r.minTailChecksForMaeStop &&
      Number.isFinite(runtime.tailMae) && runtime.tailMae > r.maxTailMaePctPt) {
    triggers.push(`实测尾盘 MAE ${runtime.tailMae.toFixed(3)} 超出 ${r.maxTailMaePctPt} 个百分点红线`)
  }
  if ((runtime.tailChecks ?? 0) >= 10 &&
      Number.isFinite(runtime.outsideBandRate) && runtime.outsideBandRate > r.maxOutsideBandRate) {
    triggers.push(`超误差带比例 ${(runtime.outsideBandRate * 100).toFixed(1)}% 超出 35% 红线`)
  }
  if (Number.isFinite(runtime.recentP90) && Number.isFinite(runtime.baselineP90) &&
      runtime.recentP90 > r.maxP90AbsPctPt &&
      runtime.recentP90 > runtime.baselineP90 * r.maxP90DegradationRatio) {
    triggers.push(`近期 P90 大误差 ${runtime.recentP90.toFixed(3)} 较基线 ${runtime.baselineP90.toFixed(3)} 恶化超 25%`)
  }
  if (Number.isFinite(runtime.forwardDrawdown) && Number.isFinite(runtime.baselineDrawdown) &&
      runtime.forwardDrawdown < runtime.baselineDrawdown - r.maxForwardDrawdownBreachPctPt) {
    triggers.push(`前瞻最大回撤 ${runtime.forwardDrawdown.toFixed(2)}% 较基线恶化超 ${r.maxForwardDrawdownBreachPctPt} 个百分点`)
  }
  const rolledBack = triggers.length > 0 && activeVersion !== fallbackVersion
  const degradedToPause = triggers.length > 0 && activeVersion === fallbackVersion
  // Never mutate or delete historical prediction records of any version upon rollback!
  const preservedLedger = ledgerRecords.map(x => ({ ...x }))
  return {
    previousVersion: activeVersion,
    effectiveVersion: triggers.length > 0 ? fallbackVersion : activeVersion,
    rolledBack,
    degradedToPause,
    triggers,
    preservedRecordsCount: preservedLedger.length,
    preservedVersions: [...new Set(preservedLedger.map(x => x.version ?? 'trade-v1.0'))],
    records: preservedLedger,
  }
}

export function runRollbackDrills() {
  const sampleLedger = [
    { day: '2026-12-24', at: '14:46:00', code: '024481', version: 'trade-v1.0', move: 0.42, band: 0.9, verdict: 'hold' },
    { day: '2026-12-25', at: '14:46:10', code: '024481', version: 'cand-mix-v1', move: 0.55, band: 0.9, verdict: 'buy' },
  ]
  const drills = [
    {
      scenario: 'data_interruption',
      label: '候选数据源连续中断',
      outcome: evaluateRollback({ activeVersion: 'cand-mix-v1', consecutiveMissingDays: 2, rolling20dCoverageRate: 0.72 }, sampleLedger),
    },
    {
      scenario: 'model_invalid',
      label: '尾盘估值超带与误差失真',
      outcome: evaluateRollback({ activeVersion: 'cand-adaptive-fusion-v1', tailChecks: 12, tailMae: 1.68, outsideBandRate: 0.42 }, sampleLedger),
    },
    {
      scenario: 'metric_degradation',
      label: '大误差 P90 与前瞻回撤恶化',
      outcome: evaluateRollback({ activeVersion: 'cand-trend-v1', recentP90: 2.15, baselineP90: 1.35, forwardDrawdown: -26.5, baselineDrawdown: -19.4 }, sampleLedger),
    },
    {
      scenario: 'approved_baseline_pause_guard',
      label: '正式版遇极端行情缺失自动降级暂停且保留历史账本',
      outcome: evaluateRollback({ activeVersion: 'trade-v1.0', consecutiveMissingDays: 3 }, sampleLedger),
    },
  ]
  for (const d of drills.slice(0, 3)) {
    assert(d.outcome.rolledBack && d.outcome.effectiveVersion === 'trade-v1.0')
    assert.equal(d.outcome.preservedRecordsCount, sampleLedger.length)
    assert.deepEqual(d.outcome.preservedVersions, ['trade-v1.0', 'cand-mix-v1'])
  }
  assert(drills[3].outcome.degradedToPause && drills[3].outcome.preservedRecordsCount === sampleLedger.length)
  return drills.map(({ scenario, label, outcome: { previousVersion, effectiveVersion, rolledBack, degradedToPause, triggers, preservedRecordsCount, preservedVersions } }) => ({
    scenario, label, previousVersion, effectiveVersion, rolledBack, degradedToPause, triggers, preservedRecordsCount, preservedVersions,
  }))
}

// Standard Normal CDF (Abramowitz & Stegun 7.1.26, max error < 1.5e-7) & Acklam Inverse Normal CDF
export function normalCdf(z) {
  if (!Number.isFinite(z)) return 0.5
  if (z <= -8) return 0
  if (z >= 8) return 1
  const sign = z < 0 ? -1 : 1
  const x = Math.abs(z) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * x)
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)
  return 0.5 * (1 + sign * erf)
}

export function normalInv(p) {
  assert(p > 0 && p < 1, 'Probability must lie in (0, 1)')
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02,
    1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00]
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02,
    6.680131188771972e+01, -1.328068155288572e+01]
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00,
    -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00]
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00]
  const plow = 0.02425, phigh = 1 - plow
  if (p < plow) {
    const q = Math.sqrt(-2 * Math.log(p))
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  if (p <= phigh) {
    const q = p - 0.5, r = q * q
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
  }
  const q = Math.sqrt(-2 * Math.log(1 - p))
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
}

export function curveToReturns(curve) {
  const out = []
  for (let i = 1; i < curve.length; i++) out.push(curve[i] / curve[i - 1] - 1)
  return out
}

function moments(xs) {
  const n = xs.length
  if (n < 4) return null
  const mu = xs.reduce((s, v) => s + v, 0) / n
  const diffs = xs.map(v => v - mu)
  const m2 = diffs.reduce((s, d) => s + d * d, 0) / n
  const sdSample = Math.sqrt(diffs.reduce((s, d) => s + d * d, 0) / (n - 1))
  if (!(m2 > 1e-16) || !(sdSample > 1e-12)) return { mu, sd: 0, srDaily: 0, skew: 0, kurt: 3 }
  const m3 = diffs.reduce((s, d) => s + d ** 3, 0) / n
  const m4 = diffs.reduce((s, d) => s + d ** 4, 0) / n
  return {
    mu,
    sd: sdSample,
    srDaily: mu / sdSample,
    skew: m3 / (m2 ** 1.5),
    kurt: m4 / (m2 * m2),
  }
}

// Bailey & Lopez de Prado (2014): The Deflated Sharpe Ratio.
export function deflatedSharpeRatio(returns, allTrialDailySharpes, totalTrialsCount = allTrialDailySharpes.length) {
  const T = returns.length
  const N = Math.max(totalTrialsCount, allTrialDailySharpes.length)
  const m = moments(returns)
  const finiteTrials = allTrialDailySharpes.filter(Number.isFinite)
  if (!m || T < 60 || N < 2 || finiteTrials.length < 2) {
    return {
      observations: T,
      trials: N,
      srDaily: m ? round(m.srDaily, 4) : null,
      srAnnual: m ? round(m.srDaily * Math.sqrt(252), 3) : null,
      sr0Daily: null,
      sr0Annual: null,
      dsr: null,
      reliable: false,
      note: T < 60 ? `样本期仅 ${T} 日（需 >= 60 日），无法可靠计算 DSR` : '尝试候选数量不足 2 组，无法估计多重检验偏差',
    }
  }
  const meanSr = finiteTrials.reduce((s, v) => s + v, 0) / finiteTrials.length
  const varSr = finiteTrials.reduce((s, v) => s + (v - meanSr) ** 2, 0) / (finiteTrials.length - 1)
  if (!(varSr > 1e-12)) {
    return {
      observations: T, trials: N, srDaily: round(m.srDaily, 4), srAnnual: round(m.srDaily * Math.sqrt(252), 3),
      sr0Daily: round(meanSr, 4), sr0Annual: round(meanSr * Math.sqrt(252), 3), dsr: null, reliable: false,
      note: '候选策略夏普方差退化为 0，无法可靠计算 DSR',
    }
  }
  const eulerGamma = 0.5772156649015329
  const sr0 = Math.sqrt(varSr) * ((1 - eulerGamma) * normalInv(1 - 1 / N) + eulerGamma * normalInv(1 - 1 / (N * Math.E)))
  const rad = Math.max(1e-10, 1 - m.skew * m.srDaily + ((m.kurt - 1) / 4) * (m.srDaily ** 2))
  const se = Math.sqrt(rad / (T - 1))
  const dsr = normalCdf((m.srDaily - sr0) / se)
  const reliable = T >= 120 && finiteTrials.length >= 5
  return {
    observations: T,
    trials: N,
    srDaily: round(m.srDaily, 4),
    srAnnual: round(m.srDaily * Math.sqrt(252), 3),
    sr0Daily: round(sr0, 4),
    sr0Annual: round(sr0 * Math.sqrt(252), 3),
    skewness: round(m.skew, 3),
    kurtosis: round(m.kurt, 3),
    dsr: round(dsr, 4),
    reliable,
    note: reliable ? '基于非重叠日收益、样本偏度峰度与多重尝试次数校正' : `样本长度 ${T} 日或独立候选较少，DSR 存在宽置信不确定性`,
  }
}

function combinations(n, k) {
  const res = []
  const cur = []
  function step(start) {
    if (cur.length === k) { res.push([...cur]); return }
    for (let i = start; i <= n - (k - cur.length); i++) {
      cur.push(i)
      step(i + 1)
      cur.pop()
    }
  }
  step(0)
  return res
}

function sharpeOfSlice(xs) {
  if (xs.length < 2) return 0
  const mu = xs.reduce((s, v) => s + v, 0) / xs.length
  const v = xs.reduce((s, x) => s + (x - mu) ** 2, 0) / (xs.length - 1)
  return v > 1e-14 ? (mu / Math.sqrt(v)) * Math.sqrt(252) : 0
}

// Combinatorially Symmetric Cross-Validation (CSCV) for Probability of Backtest Overfitting (PBO)
export function probabilityOfBacktestOverfitting(matrixByMode, blocksCount = 8) {
  const names = Object.keys(matrixByMode)
  const M = names.length
  const T = M ? Math.min(...names.map(k => matrixByMode[k].length)) : 0
  assert(blocksCount % 2 === 0 && blocksCount >= 4)
  const blockLen = Math.floor(T / blocksCount)
  if (M < 4 || T < 120 || blockLen < 15) {
    return {
      observations: T, candidates: M, blocks: blocksCount, blockLength: blockLen, splits: 0,
      pbo: null, medianLogit: null, oosLossProb: null, reliable: false,
      note: `有效共同日收益 ${T} 日或候选数 ${M} 不足（需 T>=120 且候选>=4），标记无法可靠计算 PBO`,
    }
  }
  const usableT = blockLen * blocksCount
  const blockSlices = Array.from({ length: blocksCount }, (_, s) =>
    names.map(k => matrixByMode[k].slice(s * blockLen, (s + 1) * blockLen)))
  const trainSets = combinations(blocksCount, blocksCount / 2)
  const logits = []
  let underMedian = 0, oosNegative = 0
  const pairs = []
  for (const trainIdx of trainSets) {
    const trainSet = new Set(trainIdx)
    const isScores = names.map((_, m) => {
      const merged = []
      for (let s = 0; s < blocksCount; s++) if (trainSet.has(s)) merged.push(...blockSlices[s][m])
      return sharpeOfSlice(merged)
    })
    const oosScores = names.map((_, m) => {
      const merged = []
      for (let s = 0; s < blocksCount; s++) if (!trainSet.has(s)) merged.push(...blockSlices[s][m])
      return sharpeOfSlice(merged)
    })
    let bestM = 0
    for (let m = 1; m < M; m++) if (isScores[m] > isScores[bestM]) bestM = m
    // Average rank handles ties fairly in [1, M]
    const targetOos = oosScores[bestM]
    const less = oosScores.filter(v => v < targetOos).length
    const equal = oosScores.filter(v => Math.abs(v - targetOos) <= 1e-12).length
    const rank = less + (equal + 1) / 2
    const omega = Math.min(1 - 1e-6, Math.max(1e-6, rank / (M + 1)))
    const logit = Math.log(omega / (1 - omega))
    logits.push(logit)
    if (logit <= 0) underMedian++
    if (targetOos <= 0) oosNegative++
    pairs.push([isScores[bestM], targetOos])
  }
  logits.sort((a, b) => a - b)
  const mid = logits.length >> 1
  const medianLogit = logits.length % 2 ? logits[mid] : (logits[mid - 1] + logits[mid]) / 2
  const mx = pairs.reduce((s, p) => s + p[0], 0) / pairs.length
  const my = pairs.reduce((s, p) => s + p[1], 0) / pairs.length
  const num = pairs.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0)
  const den = pairs.reduce((s, p) => s + (p[0] - mx) ** 2, 0)
  const reliable = usableT >= 160 && M >= 6
  return {
    observations: usableT,
    candidates: M,
    blocks: blocksCount,
    blockLength: blockLen,
    splits: trainSets.length,
    pbo: round(underMedian / trainSets.length, 4),
    medianLogit: round(medianLogit, 4),
    oosLossProb: round(oosNegative / trainSets.length, 4),
    degradationSlope: den > 1e-12 ? round(num / den, 4) : null,
    reliable,
    note: reliable ? 'CSCV 非重叠分块交叉验证，检验样本内最优策略在样本外跌破中位数的频率' : '共同区间偏短，PBO 仅作过拟合风险警示参考',
  }
}

function summarizeCurve(returns) {
  let value = 1, peak = 1, worst = 0
  for (const r of returns) {
    value *= (1 + r)
    if (value > peak) peak = value
    const dd = value / peak - 1
    if (dd < worst) worst = dd
  }
  return { gain: (value - 1) * 100, drawdown: worst * 100 }
}

function quantile(sorted, q) {
  if (!sorted.length) return null
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))
  return round(sorted[idx], 2)
}

// Deterministic Circular Block Bootstrap + Paired Sign-Block Monte Carlo
export function blockBootstrapPaired(candReturns, baseReturns, { blockSize = 10, iterations = 400, seed = 20261225 } = {}) {
  const n = Math.min(candReturns.length, baseReturns.length)
  if (n < 40) {
    return { observations: n, blockSize, iterations: 0, reliable: false, note: '样本不足 40 日，跳过区块重采样' }
  }
  let state = seed >>> 0
  const nextRand = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 4294967296
  }
  const gainDiffs = [], ddDiffs = []
  let outperform = 0, shallower = 0, mcExtreme = 0
  const observedDiff = summarizeCurve(candReturns.slice(0, n)).gain - summarizeCurve(baseReturns.slice(0, n)).gain
  const blocksNeeded = Math.ceil(n / blockSize)
  for (let b = 0; b < iterations; b++) {
    const cSample = [], bSample = []
    let mcDiffSum = 0
    for (let k = 0; k < blocksNeeded; k++) {
      const start = Math.floor(nextRand() * n)
      const flip = nextRand() < 0.5 ? -1 : 1
      for (let j = 0; j < blockSize && cSample.length < n; j++) {
        const idx = (start + j) % n
        cSample.push(candReturns[idx])
        bSample.push(baseReturns[idx])
        mcDiffSum += flip * (candReturns[idx] - baseReturns[idx])
      }
    }
    const cStat = summarizeCurve(cSample)
    const bStat = summarizeCurve(bSample)
    const gd = cStat.gain - bStat.gain
    const dd = cStat.drawdown - bStat.drawdown
    gainDiffs.push(gd)
    ddDiffs.push(dd)
    if (gd > 0) outperform++
    if (dd > 0) shallower++
    if (mcDiffSum * 100 >= Math.abs(observedDiff)) mcExtreme++
  }
  gainDiffs.sort((a, b) => a - b)
  ddDiffs.sort((a, b) => a - b)
  return {
    observations: n,
    blockSize,
    iterations,
    reliable: n >= 120,
    observedGainDiffPct: round(observedDiff, 2),
    gainDiffCI90: [quantile(gainDiffs, 0.05), quantile(gainDiffs, 0.50), quantile(gainDiffs, 0.95)],
    drawdownDiffCI90: [quantile(ddDiffs, 0.05), quantile(ddDiffs, 0.50), quantile(ddDiffs, 0.95)],
    outperformProb: round(outperform / iterations, 3),
    shallowerDrawdownProb: round(shallower / iterations, 3),
    monteCarloOneSidedP: round((mcExtreme + 1) / (iterations + 1), 4),
  }
}

export function fragilityDiagnostics({ returns, orders = [], timing, paramScores = [], normalGain, costlyGain }) {
  const full = summarizeCurve(returns).gain
  // 1. Best 5-day non-overlapping window removal check
  let best5dIdx = 0, best5dRet = -Infinity
  for (let i = 0; i + 5 <= returns.length; i++) {
    let prod = 1
    for (let k = 0; k < 5; k++) prod *= (1 + returns[i + k])
    if (prod - 1 > best5dRet) { best5dRet = prod - 1; best5dIdx = i }
  }
  const trimmed5d = returns.filter((_, idx) => idx < best5dIdx || idx >= best5dIdx + 5)
  const exBest5dGain = summarizeCurve(trimmed5d).gain
  // 2. Single best order contribution check (measured on 10d forward or realized capital impact)
  let bestOrderImpactPct = 0
  for (const o of orders) {
    if (o.side !== 'sell' && Number.isFinite(o.forward10) && o.forward10 > 0) {
      const impact = (o.amount / 50000) * o.forward10
      if (impact > bestOrderImpactPct) bestOrderImpactPct = impact
    }
  }
  const exBestTradeGain = full - bestOrderImpactPct
  const singleTradeDependent = full > 0 ? bestOrderImpactPct > 0.5 * full : false
  const startOffsetSpanPct = timing ? round(timing.max - timing.min, 2) : 0
  const paramSpanPct = paramScores.length >= 2
    ? round(Math.max(...paramScores) - Math.min(...paramScores), 2)
    : 0
  const costDragPct = Number.isFinite(normalGain) && Number.isFinite(costlyGain)
    ? round(normalGain - costlyGain, 2)
    : null
  return {
    fullGainPct: round(full, 2),
    exBest5dWindowGainPct: round(exBest5dGain, 2),
    bestOrder10dContributionPct: round(bestOrderImpactPct, 2),
    exBestTradeApproxGainPct: round(exBestTradeGain, 2),
    singleTradeDependent,
    startOffsetSpanPct,
    startOffsetFragile: startOffsetSpanPct > 10,
    paramNeighborhoodSpanPct: paramSpanPct,
    costPerturbationDragPct: costDragPct,
  }
}

export function buildGovernanceAndOverfit({
  twoYearCurves,
  commonCurves,
  twoYearTrades,
  timing,
  validation,
  fullResults,
  twoYearResults,
  totalTrialsExecuted,
  dataEnd,
}) {
  const twoYearReturns = Object.fromEntries(
    Object.entries(twoYearCurves).map(([mode, curve]) => [mode, curveToReturns(curve)])
  )
  const commonReturns = Object.fromEntries(
    Object.entries(commonCurves).map(([mode, curve]) => [mode, curveToReturns(curve)])
  )
  const dailySharpes2y = Object.values(twoYearReturns).map(rs => moments(rs)?.srDaily ?? 0)
  const dailySharpesCommon = Object.values(commonReturns).map(rs => moments(rs)?.srDaily ?? 0)

  const pboTwoYears = probabilityOfBacktestOverfitting(twoYearReturns, 8)
  const pboCommon = probabilityOfBacktestOverfitting(commonReturns, 8)

  const dsrByMode = {}
  const bootstrapVsBase = {}
  const fragilityByMode = {}
  for (const mode of Object.keys(twoYearReturns)) {
    dsrByMode[mode] = deflatedSharpeRatio(twoYearReturns[mode], dailySharpes2y, totalTrialsExecuted)
    if (mode !== 'base') {
      bootstrapVsBase[mode] = blockBootstrapPaired(twoYearReturns[mode], twoYearReturns.base)
    }
    const tRow = timing.find(t => t.mode === mode)
    const stRow = validation.stress.find(s => s.mode === mode)
    const paramScores = mode === 'adaptive' && validation.folds.length
      ? validation.folds[0].scores.map(s => s.score)
      : []
    fragilityByMode[mode] = fragilityDiagnostics({
      returns: twoYearReturns[mode],
      orders: twoYearTrades[mode] ?? [],
      timing: tRow,
      paramScores,
      normalGain: stRow?.normal.gain ?? twoYearResults.find(r => r.mode === mode)?.gain,
      costlyGain: stRow?.costly.gain ?? null,
    })
  }

  const base2y = twoYearResults.find(r => r.mode === 'base')
  const hold2y = twoYearResults.find(r => r.mode === 'hold')
  const forwardDays = dataEnd > PROMOTION_POLICY.prospectiveAnchor ? 1 : 0
  const candidateEvaluations = STRATEGY_REGISTRY
    .filter(v => v.status === 'candidate_simulation' && twoYearResults.some(r => r.mode === v.baseMode))
    .map(v => {
      const m = twoYearResults.find(r => r.mode === v.baseMode)
      const dsr = dsrByMode[v.baseMode]
      return evaluatePromotion(v.id, {
        forwardSessions: forwardDays,
        maturedSignals: 0,
        distinctRegimes: 1,
        tailCoverageRate: null,
        pbo: pboTwoYears.pbo,
        pboReliable: pboTwoYears.reliable,
        dsr: dsr?.dsr,
        dsrReliable: dsr?.reliable,
        sharpe: m.sharpe,
        baselineSharpe: base2y.sharpe,
        gain: m.gain,
        equalDcaGain: hold2y.gain,
        drawdown: m.drawdown,
        baselineDrawdown: base2y.drawdown,
      })
    })

  return {
    governance: {
      activeTradingVersion: PROMOTION_POLICY.approvedTradingVersion,
      activeQuoteVersion: PROMOTION_POLICY.approvedQuoteVersion,
      displayValuationVersion: 'val-adaptive-v1.1',
      policy: PROMOTION_POLICY,
      versions: STRATEGY_REGISTRY.map(({ id, role, status, baseMode, trainCutoff, dataVersion, codeCommit, scope, description }) => ({
        id, role, status, baseMode, trainCutoff, dataVersion, codeCommit, scope, description,
      })),
      evaluations: candidateEvaluations,
      drills: runRollbackDrills(),
    },
    overfit: {
      dataEnd,
      trialsExecuted: totalTrialsExecuted,
      nonOverlappingFolds: validation.folds.map(f => ({
        trainStart: f.train, trainEnd: f.freeze, testStart: f.start, testEnd: f.end,
        selectedScale: f.scale, testGain: f.test.gain, fixedGain: f.fixed.gain, baseGain: f.base.gain,
      })),
      pboTwoYears,
      pboCommonWindow: { ...pboCommon, trials: dailySharpesCommon.length },
      dsrByMode,
      bootstrapVsBase,
      fragilityByMode,
      experiments: EXPERIMENT_LEDGER,
    },
  }
}
