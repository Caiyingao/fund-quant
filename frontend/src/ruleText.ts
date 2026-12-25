import p from './params.json' with { type: 'json' }

export const budgetRule = `优先分配趋势转强（${p.strongAllocPct}%），其次是初步企稳（${p.stableAllocPct}%）。高波动按基础额度的 ${100*p.highVolDiscount}% 计。单日最多用现金池的 ${p.dailyCapPct}%，近 20 个交易日累计最多 ${p.rolling20dCapPct}%，买后单只成本占比不超过 ${p.fundConcCapPct}%，单笔至少 ${p.minOrderYuan} 元。`

export const ruleGuide = [
  { title: 'LOSS 亏损期', text: `扣费后亏损时不卖。净值连续 ${p.stableDays} 日高于 MA${p.maFast} 且均线不低于 5 个交易日前，才考虑企稳加仓。MA${p.maFast} 高于 MA${p.maSlow} 且连站 ${p.strongDays} 日时考虑转强加仓。两档偏离上限均为 max(${p.minDeviationPct}%, ${p.maxSigma}σ20)，缺波动率时按 ${p.fallbackSigma}%。每轮每档最多一次，企稳补仓距上次买入至少 ${p.stableCooldownDays} 个交易日。` },
  { title: '现金池', text: budgetRule },
  { title: 'PENDING 回本观察期', text: `尚未启动保护，扣费净收益率在 0% 至 +${p.armReturnPct}% 之间时维持持有。` },
  { title: 'ARMED 利润保护期', text: `扣费净收益率达到 +${p.armReturnPct}% 启动保护，亏损时解除。卖出要求扣费净利至少为成本的 ${p.safeFloorPct}%，跳过未满 7 天的份额。MA${p.maFast} 连续 ${p.downConfirmDays} 日不高于 MA${p.maSlow}，或收益回落到 +${p.safeFloorPct}% 至 +${p.floorBandHighPct}% 且跌破 MA${p.maFast} 时，卖出可赎回部分。峰值利润达到成本的 ${p.halfPeakPct}% 且利润回落至峰值的 ${100*p.halfKeepRatio}% 以下时考虑止盈一半。保护期加仓还需净利达到成本的 ${p.safeFloorPct+p.extraProfitPct}%。` },
]
