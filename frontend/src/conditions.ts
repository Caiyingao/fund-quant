import rules from './params.json' with { type: 'json' }
import {
  last,
  pct,
  type ActionAdvice,
  type ActionTone,
  type AllocationPlan,
  type EpisodeState,
  type Fund,
  type HoldingData,
  type HoldingState,
  type Pulse,
  type Snapshot,
  type SignalReview,
} from './report'
import { analyzeLots, resolveUserHolding, TRACKING_START, type HoldingsFile } from './portfolio'


export const shortNames: Record<string, string> = {
  '024481': '财通品质甄选 C',
  '020900': '天弘通信设备 C',
  '017470': '嘉实科创芯片 C',
  '007491': '南方信息创新 C',
  '016874': '广发远见智选 C',
}

export function evaluateAction(params: {
  nav: number
  ma20: number
  ma60: number
  ma20FiveAgo: number
  ma20Streak: number
  fullStreak: number
  downStreak: number
  sigma20Pct: number | null
  volRegime: string
  shares: number
  cost: number
  netProfit: number
  netReturnPct: number | null
  armed: boolean
  peakProfit: number
  halfDone: boolean
  episodeId: number
  savedEpisode: EpisodeState
  daysSinceLastBuy: number
  freeShares: number
  fee05Shares: number
  fee15Shares: number
  fee15Unlock: string | null
  extraCash: number
  locked: boolean
}): ActionAdvice {
  const {
    nav, ma20, ma60, ma20FiveAgo, ma20Streak, fullStreak, downStreak,
    sigma20Pct, volRegime, shares, cost, netProfit, netReturnPct,
    armed, peakProfit, halfDone, episodeId, savedEpisode, daysSinceLastBuy,
    freeShares, fee05Shares, fee15Shares, fee15Unlock, extraCash, locked,
  } = params

  const up = ma20 > ma60
  const above20 = nav > ma20
  const dev20Pct = (nav / ma20 - 1) * 100
  const maxDevPct = Math.max(rules.minDeviationPct, rules.maxSigma * (sigma20Pct ?? rules.fallbackSigma))
  const devOk = dev20Pct <= maxDevPct
  const slopeOk = ma20 >= ma20FiveAgo

  const epSame = savedEpisode && savedEpisode.id === episodeId
  const epBuys = epSame ? savedEpisode.buys : 0
  const epAddDone = epSame ? savedEpisode.addDone : false
  const epLastNav = epSame ? savedEpisode.lastNav : 0

  const sellLotNote = () => {
    const parts: string[] = []
    if (freeShares > 0) parts.push(`免赎回费 ${freeShares.toFixed(2)} 份`)
    if (fee05Shares > 0) parts.push(`按最高 0.5% 估算 ${fee05Shares.toFixed(2)} 份`)
    if (fee15Shares > 0) {
      parts.push(`1.5%档 ${fee15Shares.toFixed(2)} 份暂不卖${fee15Unlock ? `（${fee15Unlock} 满7天后再卖）` : '（满7天后再卖）'}`)
    }
    return parts.join('；')
  }

  if (shares > 0) {
    // P1-1: automatically disarm if profit falls below 0 so LOSS-mode DCA stays reachable
    const effectiveArmed = netProfit < 0
      ? false
      : (armed || (netReturnPct !== null && netReturnPct >= rules.armReturnPct))
    const effectivePeak = effectiveArmed ? Math.max(peakProfit || 0, netProfit) : 0
    const safeFloor = (rules.safeFloorPct / 100) * cost
    const floorHi = (rules.floorBandHighPct / 100) * cost
    const halfPeakReq = (rules.halfPeakPct / 100) * cost
    const sellable = freeShares + fee05Shares

    if (effectiveArmed) {
      if (netProfit >= safeFloor && sellable > 0) {
        if (downStreak >= rules.downConfirmDays) {
          return {
            state: 'ARMED',
            action: '趋势转弱 · 落袋清仓',
            tone: 'sell',
            dcaTier: null,
            reason: `已武装且 ${rules.maFast} 日线连续 ${downStreak} 日低于 ${rules.maSlow} 日线，扣费净盈利 +¥${netProfit.toFixed(2)}（≥${rules.safeFloorPct}%安全垫），落袋清仓。份额：${sellLotNote()}`,
          }
        }
        if (netProfit <= floorHi && !above20) {
          return {
            state: 'ARMED',
            action: '盈利保本 · 落袋清仓',
            tone: 'sell',
            dcaTier: null,
            reason: `盈利回落至保本保护带（扣费净利 +¥${netProfit.toFixed(2)}，占成本 ${netReturnPct?.toFixed(1) ?? '—'}%）且跌破 ${rules.maFast} 日线，趁仍盈利落袋清仓。份额：${sellLotNote()}`,
          }
        }
        if (!halfDone && effectivePeak >= halfPeakReq && netProfit <= rules.halfKeepRatio * effectivePeak) {
          return {
            state: 'ARMED',
            action: '盈利回撤 · 止盈一半',
            tone: 'reduce',
            dcaTier: null,
            reason: `盈利自峰值 ¥${effectivePeak.toFixed(0)} 回吐至 ¥${netProfit.toFixed(0)}（触及 ${100*rules.halfKeepRatio}% 利润保护线），先止盈一半锁住利润。优先赎回免赎回费份额（${sellLotNote()}）`,
          }
        }
      } else if (netProfit < safeFloor) {
        return {
          state: 'ARMED',
          action: '保本观察 · 暂不割肉',
          tone: 'hold',
          dcaTier: null,
          reason: `曾进入盈利保护，但当前扣费净利（${netProfit >= 0 ? '+' : ''}${netProfit.toFixed(2)}元）已低于 ${rules.safeFloorPct}% 安全垫，遵守铁律绝不带亏卖出，暂持有观察`,
        }
      }

      if (!above20) {
        return {
          state: 'ARMED',
          action: '盈利持有观察',
          tone: 'hold',
          dcaTier: null,
          reason: `已武装（峰值利润 ¥${effectivePeak.toFixed(0)}），净值暂回落至 ${rules.maFast} 日线下方，暂不加仓，盯紧保本线与 ${rules.maFast}/${rules.maSlow} 均线`,
        }
      }
      if (up && fullStreak >= rules.strongDays && extraCash > 0 && netProfit >= safeFloor + rules.extraProfitPct / 100 * cost && !epAddDone) {
        return {
          state: 'ARMED',
          action: '建议加仓',
          tone: 'add',
          dcaTier: 'strong',
          reason: `已盈利且远离保本线，连续 ${rules.strongDays} 日站稳 ${rules.maFast}/${rules.maSlow} 均线上方，可按资金池计划加仓`,
        }
      }
      return {
        state: 'ARMED',
        action: '继续持有',
        tone: 'hold',
        dcaTier: null,
        reason: `利润保护已武装（当前扣费净利 +¥${netProfit.toFixed(0)} / 峰值 ¥${effectivePeak.toFixed(0)}），趋势健康继续持有`,
      }
    }

    if (netReturnPct !== null && netReturnPct >= 0) {
      return {
        state: 'PENDING',
        action: '回本观察 · 暂不卖出',
        tone: 'hold',
        dcaTier: null,
        reason: `已小幅回本（扣费净收益 +${netReturnPct.toFixed(2)}%），尚未达 +${rules.armReturnPct}% 利润武装线，防止回本线附近来回抖动，先持有不动`,
      }
    }

    // LOSS state
    if (!above20) {
      const gapPct = (ma20 / nav - 1) * 100
      return {
        state: 'LOSS',
        action: '躺平持有 · 严禁补仓',
        tone: 'wait',
        dcaTier: null,
        reason: `亏损不割肉，净值仍在 ${rules.maFast} 日线下方（差 +${gapPct.toFixed(1)}% 站上），严禁半山腰抄底，随机定投先入现金池`,
      }
    }

    if (up && fullStreak >= rules.strongDays) {
      if (epAddDone) {
        return {
          state: 'LOSS',
          action: '本轮已加 · 持有等待',
          tone: 'hold',
          dcaTier: null,
          reason: '本轮站上周期的趋势转强补仓已执行过，遵守冷却纪律不再重复追补',
        }
      }
      if (epLastNav > 0 && nav < epLastNav) {
        return {
          state: 'LOSS',
          action: '企稳观察 · 暂缓补',
          tone: 'hold',
          dcaTier: null,
          reason: `当前净值低于本轮上次补仓净值（${epLastNav.toFixed(4)}），只在上涨确认中加仓`,
        }
      }
      if (!devOk) {
        return {
          state: 'LOSS',
          action: '偏离过大 · 等回踩',
          tone: 'hold',
          dcaTier: null,
          reason: `趋势转强但净值高于 ${rules.maFast} 日线 ${dev20Pct.toFixed(1)}%（超过偏离上限 ${maxDevPct.toFixed(1)}%），避免脉冲追高，等回踩再补`,
        }
      }
      const volNote = volRegime === '高波动' ? `（高波动状态，建议金额按 ${100*rules.highVolDiscount}% 计）` : ''
      return {
        state: 'LOSS',
        action: '趋势转强 · 积极补仓',
        tone: 'add',
        dcaTier: 'strong',
        reason: `${rules.maFast} 日线高于 ${rules.maSlow} 日线且连续 ${rules.strongDays} 日站稳 ${rules.maFast} 日线上方，未过热偏离，可动用现金池 ${rules.strongAllocPct}% 加速解套${volNote}`,
      }
    }

    if (ma20Streak >= rules.stableDays && slopeOk) {
      if (epBuys >= 1) {
        return {
          state: 'LOSS',
          action: '本轮已补 · 等趋势转强',
          tone: 'hold',
          dcaTier: null,
          reason: `本轮站上 ${rules.maFast} 日线周期的企稳补仓已用完，等 ${rules.maFast}/${rules.maSlow} 金叉连站 ${rules.strongDays} 日再考虑二次加仓`,
        }
      }
      if (daysSinceLastBuy < rules.stableCooldownDays) {
        return {
          state: 'LOSS',
          action: '冷却期内 · 暂缓补',
          tone: 'hold',
          dcaTier: null,
          reason: `距上次补仓仅 ${daysSinceLastBuy} 个交易日，需间隔满 ${rules.stableCooldownDays} 个交易日再补`,
        }
      }
      if (!devOk) {
        return {
          state: 'LOSS',
          action: '偏离过大 · 等回踩',
          tone: 'hold',
          dcaTier: null,
          reason: `已连续站上 ${rules.maFast} 日线 ${ma20Streak} 日，但偏离达 +${dev20Pct.toFixed(1)}%（超过偏离上限 ${maxDevPct.toFixed(1)}%），防假反弹追高`,
        }
      }
      const volNote = volRegime === '高波动' ? `（高波动状态，建议金额按 ${100*rules.highVolDiscount}% 计）` : ''
      return {
        state: 'LOSS',
        action: '企稳可补仓',
        tone: 'buy',
        dcaTier: 'stable',
        reason: `净值连续 ${ma20Streak} 日站上 ${rules.maFast} 日线且 ${rules.maFast} 日线 5 日斜率拐平向上、未过热偏离，可动用现金池 ${rules.stableAllocPct}% 试探补仓${volNote}`,
      }
    }

    const missing: string[] = []
    if (ma20Streak < rules.stableDays) missing.push(`连站 ${rules.maFast} 日线仅 ${ma20Streak}/${rules.stableDays} 日`)
    if (!slopeOk) missing.push(`${rules.maFast} 日线 5 日斜率仍向下`)
    return {
      state: 'LOSS',
      action: '企稳观察 · 暂缓补',
      tone: 'hold',
      dcaTier: null,
      reason: `净值暂在 ${rules.maFast} 日线上方，但${missing.join('且')}，防死猫跳暂不补仓`,
    }
  }

  if (up && above20 && ma20Streak >= rules.stableDays && slopeOk && devOk && !locked) {
    return {
      state: 'EMPTY',
      action: '建议买入',
      tone: 'buy',
      dcaTier: 'stable',
      reason: `趋势多头、连续 ${rules.stableDays} 日站稳 ${rules.maFast} 日线且均线走平向上、未过热偏离，可首次建仓`,
    }
  }
  if (locked) {
    return { state: 'EMPTY', action: '观望不买', tone: 'wait', dcaTier: null, reason: '刚完成赎回，处于等待期内暂不建仓' }
  }
  return { state: 'EMPTY', action: '观望不买', tone: 'wait', dcaTier: null, reason: '尚未满足多头企稳入场条件，继续观望' }
}

function countTradingDaysSince(series: Fund['series'], startDay: string | undefined, evalDay: string): number {
  if (!startDay || startDay >= evalDay) return startDay ? 0 : 999
  let cnt = 0
  for (const r of series) {
    if (r[0] > startDay && r[0] <= evalDay) cnt++
  }
  if (evalDay > series[series.length - 1][0]) cnt++
  return cnt
}

const streakWindow = Math.max(rules.stableDays, rules.strongDays, rules.downConfirmDays)

export function evaluateTentative(fund: Fund, holding: HoldingData, move: number, evalDay: string): ActionAdvice {
  const series = fund.series
  const lastRow = series[series.length - 1]
  const nav = lastRow[1] * (1 + move / 100)
  const fastSum = series.slice(1 - rules.maFast).reduce((acc, r) => acc + r[1], 0)
  const slowSum = series.slice(1 - rules.maSlow).reduce((acc, r) => acc + r[1], 0)
  const fast = (fastSum + nav) / rules.maFast
  const slow = (slowSum + nav) / rules.maSlow
  const ma20FiveAgo = series.length >= 5 ? series[series.length - 5][2] : series[0][2]
  let ma20Streak = 0
  if (nav > fast) {
    ma20Streak = 1
    for (const r of series.slice(1 - streakWindow).reverse()) {
      if (!(r[1] > r[2])) break
      ma20Streak++
    }
  }
  let fullStreak = 0
  if (nav > fast && fast > slow) {
    fullStreak = 1
    for (const r of series.slice(1 - streakWindow).reverse()) {
      if (!(r[1] > r[2] && r[2] > r[3])) break
      fullStreak++
    }
  }
  let downStreak = 0
  if (fast <= slow) {
    downStreak = 1
    for (const r of series.slice(1 - streakWindow).reverse()) {
      if (!(r[2] <= r[3])) break
      downStreak++
    }
  }
  let epId = fund.episodeId ?? 0
  if (nav > fast && !(lastRow[1] > lastRow[2])) epId += 1

  const lotMetrics = analyzeLots(fund.code, holding.lots, nav, evalDay)
  return evaluateAction({
    nav,
    ma20: fast,
    ma60: slow,
    ma20FiveAgo,
    ma20Streak,
    fullStreak,
    downStreak,
    sigma20Pct: fund.volatility?.sigma20 ?? null,
    volRegime: fund.volatility?.regime ?? '正常波动',
    shares: lotMetrics.shares,
    cost: lotMetrics.cost,
    netProfit: lotMetrics.netProfit,
    netReturnPct: lotMetrics.netReturnPct,
    armed: holding.armed,
    peakProfit: holding.peakProfit,
    halfDone: holding.halfDone,
    episodeId: epId,
    savedEpisode: holding.episode,
    daysSinceLastBuy: countTradingDaysSince(series, holding.episode.lastBuyDay, evalDay),
    freeShares: lotMetrics.freeShares,
    fee05Shares: lotMetrics.fee05Shares,
    fee15Shares: lotMetrics.fee15Shares,
    fee15Unlock: lotMetrics.fee15UnlockDate,
    extraCash: holding.extraCash,
    locked: fund.locked,
  })
}

export interface LiveRow extends Snapshot {
  timely: boolean
  live: boolean
  reference?: { move: number; asOf: string }
}

export function market(pulse: Pulse | undefined, now: number, failed: boolean, bookStatus = '') {
  const cn = new Date(now + 28800000).toISOString()
  const day = cn.slice(0, 10)
  const clock = cn.slice(11, 16)
  const isCurrent = pulse?.day === day
  const status = failed ? '读取失败'
    : isCurrent && pulse.session === '休市' ? '休市'
    : clock >= '15:00' ? '已收盘'
    : clock < '09:30' ? '盘前'
    : clock >= '11:30' && clock < '13:00' ? '午休'
    : !isCurrent ? '等待更新'
    : clock >= '14:45' ? '尾盘' : '盘中'
  const generated = Date.parse(pulse?.generated ?? '')
  const sessionStart = Date.parse(day + 'T' + (status === '尾盘' ? '14:45' : clock >= '13:00' ? '13:00' : '09:30') + ':00+08:00')
  const current = pulse?.session === status && ['尾盘', '盘中'].includes(status)
    && generated >= sessionStart && generated <= now
  const rows: LiveRow[] = pulse?.funds.map(row => {
    const stamp = Date.parse(row.asOf ?? '')
    const end = Date.parse(row.expires ?? '')
    const accepted = row.signal === '估算有效' && row.tone === 'hold' &&
      ['中', '较高'].includes(row.quality) && Number.isFinite(row.estMove) &&
      Number.isFinite(row.band) && row.band! > 0
    const sampled = isCurrent && stamp <= generated && generated <= now && generated - stamp <= 180000 &&
      typeof row.asOf === 'string' && row.asOf.startsWith(day) && end > stamp && end - stamp <= 600000
    const timely = !!sampled && current && stamp >= sessionStart && now < end
    const live = timely && accepted
    // Reference figures never enter evaluateTentative or the budget allocator.
    const prior = row.lastEstimate
    const reference = accepted && sampled ? { move: row.estMove!, asOf: row.asOf! }
      : prior && prior.latest === row.latest && typeof prior.asOf === 'string' && prior.asOf.startsWith(day) &&
        Date.parse(prior.asOf) <= now && Number.isFinite(prior.move) ? prior : undefined
    const reason = failed ? '报告读取失败，暂停建议'
      : status === '已收盘' ? '已收盘，等待正式净值'
      : status === '午休' ? '午休，等待下午行情'
      : status === '休市' ? '今日休市' : status === '盘前' ? '盘前，等待开盘'
      : !current ? (status === '尾盘' ? '等待今天的尾盘估算' : '等待本时段的新行情')
      : !accepted ? (row.quality === '低' ? '估算质量低，暂停建议' : row.signal === '暂停' ? row.reason : '行情字段不完整')
      : !timely ? (now >= end ? '估算已过期，等待更新' : '行情时间不匹配，暂停建议') : row.reason
    const mark = row.valuation
    const at = Date.parse(mark?.asOf ?? ''), until = Date.parse(mark?.expires ?? '')
    const valuation = current && mark && Number.isFinite(mark.move) && Math.abs(mark.move) <= 20 &&
      at >= sessionStart && at <= generated && generated - at <= 180000 && now < until &&
      until - at <= 600000 ? mark : undefined
    return { ...row, valuation, timely, live, reference, reason }
  }) ?? []
  const live = rows.filter(r => r.live)
  return { status, rows, live, day, current, bookStatus, hasActive: live.length > 0 }
}

export type Market = ReturnType<typeof market>

export type Verdict = 'buy' | 'hold' | 'sell' | 'pending'

export interface DecisionRow {
  fund: Fund
  name: string
  nav: number
  fast: number
  slow: number
  ma20Streak: number
  fullStreak: number
  holding: HoldingData
  holdingLabel: string
  state: HoldingState
  isLossMode: boolean
  /** Unified 4-class verdict for 1-second decision reading */
  verdict: Verdict
  verdictLabel: string
  plainHint: string
  sellSharesNow: number
  action: string
  shortAction: string
  tone: ActionTone
  dcaTier: 'stable' | 'strong' | null
  allocation: AllocationPlan
  reason: string
  sourceTag: string
  isLiveDecision: boolean
  estMove: number | null
  estDayProfit: number | null
  dayView?: { source: '盘中估算' | '午间估算' | '收盘估算' | '正式净值'; profit: number; amount: number }
  changeLabel: string
  changePct: number
  guide?: { label: string; hint: string; previous?: string }
  confirmedAdvice: ActionAdvice
  triggerSummary: string
  ma20Hint: string
  crossHint: string
  longMaLabel: string
  longMaTone: 'low' | 'mid' | 'high' | 'none'
  snapshot?: LiveRow
}

const shortActionLabel = (action: string) => {
  const map: Record<string, string> = {
    '躺平持有 · 严禁补仓': '躺平 · 禁补',
    '企稳观察 · 暂缓补': '企稳观察',
    '冷却期内 · 暂缓补': '冷却暂缓',
    '偏离过大 · 等回踩': '偏离等回踩',
    '本轮已补 · 等趋势转强': '本轮已补',
    '本轮已加 · 持有等待': '本轮已加',
    '趋势转强 · 积极补仓': '积极补仓',
    '回本观察 · 暂不卖出': '回本观察',
    '保本观察 · 暂不割肉': '保本观察',
    '盈利回撤 · 止盈一半': '止盈一半',
    '盈利保本 · 落袋清仓': '保本清仓',
    '趋势转弱 · 落袋清仓': '落袋清仓',
  }
  return map[action] ?? action
}

export function describeTriggers(fund: Fund, nav: number, fast: number, slow: number) {
  const { standMa20Pct, cross2060Pct } = fund.triggers
  const ma20Hint = nav > fast
    ? `已站上 ${rules.maFast} 日线（跌破需 ${pct(standMa20Pct, 1)}）`
    : `站上 ${rules.maFast} 日线（企稳门槛）需今日涨 ${pct(Math.max(0.01, standMa20Pct), 1)}`

  let crossHint: string
  let triggerSummary: string
  if (cross2060Pct === null || cross2060Pct < -20) {
    crossHint = `${rules.maFast}/${rules.maSlow} 均线处于稳固多头区，单日不易死叉`
    triggerSummary = nav > fast ? '多头已站稳 MA20' : `距站上 MA${rules.maFast} 差 ${pct(standMa20Pct, 1)}`
  } else if (cross2060Pct > 20) {
    crossHint = `${rules.maFast}/${rules.maSlow} 均线仍在空头区，先盯紧能否连站 ${rules.stableDays} 日 ${rules.maFast} 日线企稳`
    triggerSummary = `距企稳(MA20)差 ${pct(standMa20Pct, 1)}`
  } else if (fast <= slow) {
    crossHint = cross2060Pct <= 0
      ? `今日不跌超 ${pct(cross2060Pct, 1)} 即 ${rules.maFast}/${rules.maSlow} 金叉转强`
      : `今日涨超 ${pct(cross2060Pct, 1)} 即 ${rules.maFast}/${rules.maSlow} 金叉转强`
    triggerSummary = `距 MA${rules.maFast} ${pct(standMa20Pct, 1)} · 贴近金叉`
  } else {
    crossHint = cross2060Pct >= 0
      ? `今日需涨超 ${pct(cross2060Pct, 1)} 才能保住 ${rules.maFast}/${rules.maSlow} 多头`
      : `今日跌破 ${pct(cross2060Pct, 1)} 将触发 ${rules.maFast}/${rules.maSlow} 死叉`
    triggerSummary = `距 MA${rules.maFast} ${pct(standMa20Pct, 1)}`
  }
  return { ma20Hint, crossHint, triggerSummary }
}

export function describeLongMA(fund: Fund) {
  const dev = fund.longMA.dev250 ?? fund.longMA.dev100
  const labelPrefix = fund.longMA.dev250 !== null ? '年线(MA250)' : fund.longMA.dev100 !== null ? '100日线' : ''
  if (dev === null) {
    return { longMaLabel: '历史较短', longMaTone: 'none' as const }
  }
  if (dev <= -15) return { longMaLabel: `${labelPrefix}低位 ${pct(dev, 1)}`, longMaTone: 'low' as const }
  if (dev >= 15) return { longMaLabel: `${labelPrefix}高位 ${pct(dev, 1)}`, longMaTone: 'high' as const }
  return { longMaLabel: `${labelPrefix}中位 ${pct(dev, 1)}`, longMaTone: 'mid' as const }
}

// A watch list based on confirmed NAVs. Never change the executable verdict or its allocation.
function watchPlan(r: DecisionRow, book: HoldingsFile | null) {
  const entry = book?.funds[r.fund.code]
  if (!entry) return { label: '核对持仓', hint: '先核对当前持有份额和成本' }
  if (entry.pending) return { label: '先确认', hint: '上一笔交易待确认，先核对成交份额' }
  if (r.action === '临界核对') return { label: '暂不操作', hint: r.plainHint }
  const advice = r.confirmedAdvice
  if (advice.tone === 'sell' || advice.tone === 'reduce') {
    return { label: '关注减仓', hint: advice.tone === 'reduce' ? '利润回撤触及保护线，复核止盈条件' : '触及利润保护条件，复核趋势和扣费后收益' }
  }
  if (advice.tone === 'buy' || advice.tone === 'add') {
    const blocked = !book?.cashPool || r.allocation.costSharePct >= rules.fundConcCapPct || !r.allocation.rem20dAmount
    if (blocked) return { label: '暂不加仓', hint: !book?.cashPool ? '趋势达标，现金池暂无预算' : '先核对单只仓位和剩余额度' }
    return { label: '关注加仓', hint: '趋势达标，等新行情复核走势和预算' }
  }
  if (advice.state === 'EMPTY') return { label: '继续观望', hint: `等均线转强并连续 ${rules.stableDays} 天站上 ${rules.maFast} 日线` }
  const label = '持有观察'
  if (advice.state === 'PENDING') return { label, hint: `暂不加减仓，扣费后收益达 ${rules.armReturnPct}% 再看利润保护` }
  if (advice.state === 'ARMED') return { label, hint: `已开启利润保护，留意回撤和 ${rules.maFast} 日线` }
  if (r.nav <= r.fast) {
    const gap = r.fund.triggers.standMa20Pct
    return { label, hint: gap > 0 ? `暂不加仓，距站上 ${rules.maFast} 日线约差 ${gap.toFixed(1)}%` : `暂不加仓，等连续 ${rules.stableDays} 天站上 ${rules.maFast} 日线` }
  }
  return { label, hint: r.ma20Streak < rules.stableDays ? `站上 ${rules.maFast} 日线 ${r.ma20Streak}/${rules.stableDays} 天，等企稳` : advice.reason }
}

export function buildAllDecisions(
  funds: Fund[],
  marketState: Market,
  portfolio: HoldingsFile | null,
  review?: SignalReview,
): DecisionRow[] {
  const rows = allocateDecisions(decisionInputs(funds, marketState, portfolio), portfolio, marketState.day)
  for (const r of rows) {
    if (r.verdict !== 'pending') continue
    const saved = r.snapshot?.lastAdvice
    const tail = review?.recent.find(v => v.code === r.fund.code && v.day === marketState.day && v.move !== null)
    const record = tail && tail.verdict !== 'pending' ? { at: tail.day + 'T' + tail.at, verdict: tail.verdict }
      : saved?.at.startsWith(marketState.day) ? saved : undefined
    const time = record?.at.slice(11, 16)
    const previous = record && time
      ? `${time} ${time >= '14:45' ? '尾盘' : '盘中'}记录 · ${({ buy: '加仓', sell: '减仓', hold: '不动' })[record.verdict]}`
      : undefined
    r.guide = { ...watchPlan(r, portfolio), previous }
  }
  return rows
}

export function decisionInputs(funds: Fund[], marketState: Market, portfolio: HoldingsFile | null): DecisionRow[] {
  return funds.map((fund): DecisionRow => {
    const [, nav, fast, slow] = last(fund)
    const ma20FiveAgo = fund.series.length >= 6 ? fund.series[fund.series.length - 6][2] : fund.series[0][2]
    let ma20Streak = 0
    for (const r of fund.series.slice(-streakWindow).reverse()) {
      if (!(r[1] > r[2])) break
      ma20Streak++
    }
    let fullStreak = 0
    for (const r of fund.series.slice(-streakWindow).reverse()) {
      if (!(r[1] > r[2] && r[2] > r[3])) break
      fullStreak++
    }
    let downStreak = 0
    for (const r of fund.series.slice(-streakWindow).reverse()) {
      if (!(r[2] <= r[3])) break
      downStreak++
    }

    const holding = resolveUserHolding(fund, portfolio)
    const confirmedAdvice = evaluateAction({
      nav,
      ma20: fast,
      ma60: slow,
      ma20FiveAgo,
      ma20Streak,
      fullStreak,
      downStreak,
      sigma20Pct: fund.volatility?.sigma20 ?? null,
      volRegime: fund.volatility?.regime ?? '正常波动',
      shares: holding.shares,
      cost: holding.cost,
      netProfit: holding.netProfit,
      netReturnPct: holding.netReturnPct,
      armed: holding.armed,
      peakProfit: holding.peakProfit,
      halfDone: holding.halfDone,
      episodeId: fund.episodeId ?? 0,
      savedEpisode: holding.episode,
      daysSinceLastBuy: countTradingDaysSince(fund.series, holding.episode.lastBuyDay, fund.forDay),
      freeShares: holding.freeShares,
      fee05Shares: holding.fee05Shares,
      fee15Shares: holding.fee15Shares,
      fee15Unlock: holding.fee15UnlockDate,
      extraCash: holding.extraCash,
      locked: fund.locked,
    })

    const snapshot = marketState.rows.find(r => r.code === fund.code)
    let state: HoldingState = confirmedAdvice.state
    let action = confirmedAdvice.action
    let tone: ActionTone = confirmedAdvice.tone
    let dcaTier = confirmedAdvice.dcaTier
    let reason = confirmedAdvice.reason
    let sourceTag = marketState.day > fund.forDay || (marketState.day === fund.forDay && marketState.status === '已收盘')
      ? '昨收复盘'
      : '净值已确认'
    let isLiveDecision = false
    let estMove: number | null = null
    let estDayProfit: number | null = null

    const reference = fund.forDay === marketState.day && snapshot?.latest === fund.latest ? snapshot.reference : undefined
    if (reference && snapshot?.live && !marketState.bookStatus) {
      estMove = reference.move
      estDayProfit = holding.shares > 0 ? Math.round(holding.amount * (estMove / 100) * 100) / 100 : null
      const band = snapshot.band!
      const liveAdvice = evaluateTentative(fund, holding, estMove, marketState.day)
      const lowAdvice = evaluateTentative(fund, holding, estMove - band, marketState.day)
      const highAdvice = evaluateTentative(fund, holding, estMove + band, marketState.day)
      isLiveDecision = true
      sourceTag = `${marketState.status}估算`
      state = liveAdvice.state
      if (lowAdvice.action !== liveAdvice.action || highAdvice.action !== liveAdvice.action) {
        action = '临界核对'
        tone = 'pause'
        dcaTier = null
        reason = `盘中估算 ${pct(estMove)}（保守误差带 ±${band.toFixed(2)}%）跨越边界（可能为「${lowAdvice.action}」或「${highAdvice.action}」），请结合临界值人工核对`
      } else {
        action = liveAdvice.action
        tone = liveAdvice.tone
        dcaTier = liveAdvice.dcaTier
        reason = liveAdvice.reason
      }
    }

    const pending = portfolio?.funds[fund.code]?.pending
    const registered = !!portfolio?.funds[fund.code]
    if (!registered || pending || !isLiveDecision) {
      tone = 'pause'
      dcaTier = null
      const confirmed = fund.latest === marketState.day
      const needsBook = snapshot?.live && !!marketState.bookStatus
      sourceTag = confirmed ? '正式净值' : needsBook ? '待核实' : reference && !snapshot?.live ? '仅参考' : marketState.status
      action = !registered || needsBook ? '持仓未同步' : pending ? '交易待确认' : '仅供复盘'
      reason = !registered || needsBook ? (marketState.bookStatus || '持仓未同步') + '，暂停操作'
        : pending ? '已有一笔' + (pending.side === 'buy' ? '定投' : '减仓') + '待确认，请核对实际成交份额。'
        : marketState.status === '读取失败' ? '报告读取失败，请刷新页面。'
        : confirmed ? '今日正式净值已更新'
        : marketState.status === '休市' ? '今日休市'
        : fund.forDay !== marketState.day ? '等待最新正式净值与行情'
        : !snapshot ? '尚未发布行情'
        : snapshot.latest !== fund.latest ? '行情与净值日期不一致'
        : snapshot.reason || '等待有效行情'
    }

    // Display-only mark to market. Official NAV already includes the day's return.
    const close = snapshot?.closeEstimate
    const closing = marketState.status === '已收盘' && close?.day === marketState.day &&
      fund.forDay === marketState.day && snapshot?.latest === fund.latest &&
      Number.isFinite(close.move) && Math.abs(close.move) <= 20 ? close : undefined
    const formal = fund.latest === marketState.day && fund.series.at(-1)?.[0] === fund.latest
    const noon = marketState.status === '午休' && snapshot?.noonEstimate?.day === marketState.day &&
      fund.forDay === marketState.day && snapshot.latest === fund.latest && Number.isFinite(snapshot.noonEstimate.move) &&
      Math.abs(snapshot.noonEstimate.move) <= 20 ? snapshot.noonEstimate : undefined
    const valuation = fund.forDay === marketState.day && snapshot?.latest === fund.latest ? snapshot.valuation : undefined
    const estimatedMove = closing?.move ?? noon?.move ?? valuation?.move ?? (snapshot?.live ? reference?.move : undefined)
    let dayView: DecisionRow['dayView']
    if (holding.shares > 0 && formal && fund.series.length >= 2) {
      const previous = fund.series.at(-2)![1]
      dayView = { source: '正式净值', amount: holding.amount,
        profit: Math.round(holding.shares * (nav - previous) * 100) / 100 }
    } else if (holding.shares > 0 && estimatedMove !== undefined) {
      const profit = Math.round(holding.amount * estimatedMove) / 100
      dayView = { source: closing ? '收盘估算' : noon ? '午间估算' : '盘中估算', profit,
        amount: Math.round((holding.amount + profit) * 100) / 100 }
    }
    const isLossMode = state === 'LOSS'
    const holdingLabel = !registered ? '等待同步' : state === 'EMPTY'
      ? '空仓'
      : state === 'ARMED'
        ? `ARMED 利润保护已武装 · 峰值利润 ¥${holding.peakProfit.toFixed(0)}`
        : state === 'PENDING'
          ? `PENDING 回本观察期（达 +${rules.armReturnPct}% 净收益武装）`
          : 'LOSS 亏损解套期 · 绝不割肉'

    const { ma20Hint, crossHint, triggerSummary } = describeTriggers(fund, nav, fast, slow)
    const { longMaLabel, longMaTone } = describeLongMA(fund)

    return {
      fund,
      name: shortNames[fund.code] ?? fund.name,
      nav,
      fast,
      slow,
      ma20Streak,
      fullStreak,
      holding,
      holdingLabel,
      state,
      isLossMode,
      verdict: 'hold' as Verdict,
      verdictLabel: '不动',
      plainHint: '',
      sellSharesNow: 0,
      action,
      shortAction: shortActionLabel(action),
      tone,
      dcaTier,
      allocation: {
        priority: null,
        costSharePct: 0,
        cappedByConcentration: false,
        suggestedPct: 0,
        suggestedAmount: 0,
        mom20Pct: fund.mom20Pct ?? 0,
      },
      reason,
      sourceTag,
      isLiveDecision,
      estMove,
      estDayProfit,
      dayView,
      changeLabel: formal ? '今日净值' : valuation ? '估算 ' + valuation.asOf.slice(11, 16) : closing ? '今日收盘估算' : noon ? '午间估算' : reference ? (snapshot?.live ? '估算 ' : '上次估算 ') + reference.asOf.slice(11, 16)
        : (fund.latest === marketState.day ? '今日净值' : fund.latest.slice(5).replace('-', '/') + ' 净值'),
      changePct: formal ? fund.change : estimatedMove ?? reference?.move ?? fund.change,
      confirmedAdvice,
      triggerSummary,
      ma20Hint,
      crossHint,
      longMaLabel,
      longMaTone,
      snapshot,
    }
  })
}

// The planner uses isolated allocations and never changes the account or executable verdicts.
function distributeBuys(rows: DecisionRow[], portfolio: HoldingsFile | null, day: string,
  studyScale?: Record<string, number>, plan?: { limit: number; preview: boolean }) {
  const pendingBuys = Object.values(portfolio?.funds ?? {}).reduce((sum, e) =>
    sum + (e.pending?.side === 'buy' ? e.pending.amount : 0), 0)
  const poolDraws = portfolio?.poolDraws ?? []
  // Cross-fund cash pool allocation: 30% daily cap, 50% 20-trading-day rolling cap (P1-5), post-buy 30% concentration cap (P2)
  let totalCost = rows.reduce((s, r) => s + r.holding.cost, 0)
  const sampleSeries = rows[0]?.fund.series ?? []
  const windowLength = sampleSeries.at(-1)?.[0] === day ? 20 : 19
  const winStartDay = sampleSeries.at(-windowLength)?.[0] ?? TRACKING_START
  const used20d = poolDraws.reduce((s, d) => (d.day >= winStartDay ? s + (Number(d.amount) || 0) : s), 0)
  const usedToday = poolDraws.reduce((s, d) => d.day === day ? s + d.amount : s, 0)
  const recorded = portfolio?.cashPool ?? 0
  // Today's limit includes, rather than adds to, cash already in the pool.
  const cashPool = Math.max(recorded, (plan?.limit ?? 0) - usedToday)
  const startPool = cashPool + used20d
  const rem20dAmt = Math.max(0, rules.rolling20dCapPct / 100 * startPool - used20d)
  let dailyRemAmt = Math.max(0, Math.min(rules.dailyCapPct / 100 * (cashPool + usedToday) - usedToday, rem20dAmt) - pendingBuys)

  const committed = Math.round((usedToday + pendingBuys) * 100) / 100
  if (plan) dailyRemAmt = Math.max(0, Math.min(dailyRemAmt, plan.limit - committed))
  const ceiling = Math.floor(dailyRemAmt * 100) / 100
  const candidates: DecisionRow[] = []
  for (const r of rows) {
    const share = totalCost > 0 ? r.holding.cost / totalCost : 0
    r.allocation.costSharePct = Math.round(share * 1000) / 10
    r.allocation.cappedByConcentration = share >= (rules.fundConcCapPct / 100) && r.dcaTier !== null
    r.allocation.used20dAmount = Math.round(used20d * 100) / 100
    r.allocation.rem20dAmount = Math.round(rem20dAmt * 100) / 100
    if (r.dcaTier && (r.isLiveDecision || plan?.preview) && r.tone !== 'pause' && share < (rules.fundConcCapPct / 100) && cashPool > 0) candidates.push(r)
  }
  candidates.sort((a, b) => {
    const tA = a.dcaTier === 'strong' ? 1 : 0
    const tB = b.dcaTier === 'strong' ? 1 : 0
    if (tB !== tA) return tB - tA
    if (b.allocation.mom20Pct !== a.allocation.mom20Pct) return b.allocation.mom20Pct - a.allocation.mom20Pct
    return a.holding.breakevenPct - b.holding.breakevenPct
  })
  let dailyRemPct = rules.dailyCapPct
  candidates.forEach((r, idx) => {
    let base = r.dcaTier === 'strong' ? rules.strongAllocPct : rules.stableAllocPct
    if (r.fund.volatility?.regime === '高波动') base *= rules.highVolDiscount
    if (studyScale) base *= studyScale[r.fund.code]
    const alloc = Math.min(base, dailyRemPct)
    let candAmt = Math.min((cashPool * alloc) / 100, dailyRemAmt)
    const maxConcAmt = totalCost > 0 ? Math.max(0, ((rules.fundConcCapPct / 100) * totalCost - r.holding.cost) / (1 - rules.fundConcCapPct / 100)) : candAmt
    candAmt = Math.floor(Math.min(candAmt, maxConcAmt) * 100) / 100
    if (candAmt < rules.minOrderYuan) {
      if (maxConcAmt < rules.minOrderYuan) r.allocation.cappedByConcentration = true
      return
    }
    const actualPct = (candAmt / cashPool) * 100
    dailyRemAmt = Math.max(0, dailyRemAmt - candAmt)
    dailyRemPct = Math.max(0, dailyRemPct - actualPct)
    totalCost += candAmt
    r.allocation.priority = idx + 1
    r.allocation.suggestedPct = Math.round(actualPct * 10) / 10
    r.allocation.suggestedAmount = Math.round(candAmt * 100) / 100
  })

  return { committed, ceiling, cashPool }
}

export function parseBudget(text: string) {
  const input = text.trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(input)) return null
  const cents = Math.round(Number(input) * 100)
  return Number.isSafeInteger(cents) && cents > 0 ? cents / 100 : null
}

export function planBuys(rows: DecisionRow[], portfolio: HoldingsFile, marketState: Market, limit: number) {
  const { status, day, bookStatus } = marketState
  const preview = ['盘前', '午休', '已收盘', '休市'].includes(status)
  const blocked = status === '读取失败' ? '报告读取失败' :
    bookStatus && !(preview && bookStatus === '持仓未核实') ? bookStatus :
    !preview && !marketState.hasActive ? '等待本时段有效行情' : ''
  const projected = rows.map(r => {
    const entry = portfolio.funds[r.fund.code]
    const advice = preview ? r.confirmedAdvice : r
    let skip = blocked
    if (!entry) skip = '缺少持仓记录'
    else if (entry.pending) skip = '先确认上一笔交易'
    else if (preview && r.fund.forDay < day) skip = '等待最近正式净值'
    else if (!preview && (!r.isLiveDecision || r.verdict === 'pending')) skip = r.plainHint || '等待有效行情'
    else if (r.holding.shares <= 0) skip = '当前空仓，不参与加仓'
    else if (advice.tone === 'sell' || advice.tone === 'reduce') skip = '触发减仓观察，暂不加仓'
    else if (!advice.dcaTier) skip = (preview ? r.guide?.hint ?? advice.reason : r.plainHint) || '未达到加仓条件'
    return { ...r, skip, dcaTier: skip ? null : advice.dcaTier, tone: advice.tone,
      allocation: { ...r.allocation, suggestedAmount: 0, suggestedPct: 0, priority: null as number | null } }
  })
  const { committed, ceiling, cashPool } = distributeBuys(projected, portfolio, day, undefined, { limit, preview })
  const total = Math.round(projected.reduce((sum, r) => sum + r.allocation.suggestedAmount, 0) * 100) / 100
  const remaining = Math.max(0, Math.round((limit - committed - total) * 100) / 100)
  const items = projected.sort((a, b) => (a.allocation.priority ?? 99) - (b.allocation.priority ?? 99))
    .map(r => {
      const amount = r.allocation.suggestedAmount
      const reason = r.skip || (r.allocation.cappedByConcentration ? `加仓后单只成本占比将超过 ${rules.fundConcCapPct}%` :
        !amount ? ceiling < rules.minOrderYuan ? `扣除已用和待确认额度后不足 ${rules.minOrderYuan} 元` : `分配额度不足 ${rules.minOrderYuan} 元或已用完` :
        (r.dcaTier === 'strong' ? '趋势转强' : '初步企稳') +
        (r.fund.volatility?.regime === '高波动' ? ' · 高波动减半' : '') +
        ' · 近 20 日 ' + pct(r.allocation.mom20Pct, 1))
      return { name: r.name, code: r.fund.code, amount, reason }
    })
  const expires = projected.filter(r => !preview && r.allocation.suggestedAmount > 0)
    .map(r => r.snapshot?.expires).filter((s): s is string => !!s).sort()[0]
  return { items, total, committed, remaining, ceiling, cashPool, preview, blocked, expires }
}

export function allocateDecisions(rows: DecisionRow[], portfolio: HoldingsFile | null, day: string, studyScale?: Record<string, number>) {
  const { cashPool } = distributeBuys(rows, portfolio, day, studyScale)

  // Finalize unified 4-class verdict (加仓 / 不动 / 减仓 / 待定) and plain 1-line hints
  for (const r of rows) {
    if (r.tone === 'pause') {
      r.verdict = 'pending'
      r.verdictLabel = '待定'
      r.plainHint = r.action === '交易待确认' ? '请先确认上一笔交易'
        : r.action === '临界核对' ? '估算误差会改变结论，暂不操作'
        : r.reason
    } else if (r.tone === 'buy' || r.tone === 'add') {
      if (r.allocation.suggestedAmount <= 0) {
        r.action = cashPool <= 0 ? '条件达标，暂无预算' : '暂不加仓'
        r.shortAction = r.action
        r.tone = 'hold'
        r.reason = cashPool <= 0 ? '现金池余额为零。' : '本次分配未达到最低金额或仓位受限。'
        r.verdict = 'hold'
        r.verdictLabel = '不动'
        r.plainHint = cashPool <= 0 ? '条件达标，暂无预算' : r.allocation.cappedByConcentration
          ? `成本占比已达 ${r.allocation.costSharePct}%（超 ${rules.fundConcCapPct}% 上限），跳过补仓`
          : '扣除已用和待确认额度，可用预算不足'
      } else {
        r.verdict = 'buy'
        r.verdictLabel = `加仓 ¥${r.allocation.suggestedAmount.toLocaleString('zh-CN')}`
        r.plainHint = `${r.action}（优先级 #${r.allocation.priority} · 20日涨跌 ${pct(r.allocation.mom20Pct, 1)}）`
      }
    } else if (r.tone === 'sell' || r.tone === 'reduce') {
      const sellable = r.holding.freeShares + r.holding.fee05Shares
      const sharesNow = r.tone === 'reduce'
        ? Math.round((r.holding.freeShares > 0 ? Math.min(r.holding.freeShares, r.holding.shares * (1 - rules.halfKeepRatio)) : sellable * (1 - rules.halfKeepRatio)) * 100) / 100
        : Math.round(sellable * 100) / 100
      r.verdict = 'sell'
      r.sellSharesNow = sharesNow
      r.verdictLabel = `减仓 ${sharesNow.toFixed(2)} 份`
      r.plainHint = r.holding.fee15Shares > 0
        ? `${r.action} · 另有 ${r.holding.fee15Shares.toFixed(0)} 份满7天后再卖`
        : `${r.action} · 扣费净利 +¥${r.holding.netProfit.toFixed(0)}`
    } else {
      r.verdict = 'hold'
      r.verdictLabel = '不动'
      if (r.state === 'LOSS' && r.nav <= r.fast) {
        r.plainHint = `还差 ${pct(Math.max(0.1, r.fund.triggers.standMa20Pct), 1)} 站上 ${rules.maFast} 日线才会进入企稳区`
      } else if (r.state === 'LOSS') {
        r.plainHint = `${r.action}（连站 MA${rules.maFast} ${r.ma20Streak}/${rules.stableDays} 日）`
      } else if (r.state === 'PENDING') {
        r.plainHint = `刚回本（${pct(r.holding.netReturnPct ?? 0, 1)}），达 +${rules.armReturnPct}% 才开启利润保护`
      } else if (r.state === 'ARMED') {
        r.plainHint = `利润保护已开启（扣费净利 +¥${r.holding.netProfit.toFixed(0)}），继续持有`
      } else {
        r.plainHint = '尚未满足多头企稳入场条件'
      }
    }
  }

  return rows
}
