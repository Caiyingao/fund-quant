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
  type PoolDraw,
  type Pulse,
  type Snapshot,
} from './report'
import { analyzeLots, resolveUserHolding, type HoldingsFile } from './portfolio'

const ARM_RETURN_PCT = 10.0
const SAFE_FLOOR_PCT = 3.0
const FLOOR_BAND_HIGH_PCT = 6.0
const HALF_PEAK_PCT = 20.0
const HALF_KEEP_RATIO = 0.50
const DOWN_CONFIRM_DAYS = 2
const STABLE_COOLDOWN_DAYS = 10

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
  const maxDevPct = Math.max(2.0, 2.0 * (sigma20Pct ?? 2.5))
  const devOk = dev20Pct <= maxDevPct
  const slopeOk = ma20 >= ma20FiveAgo

  const epSame = savedEpisode && savedEpisode.id === episodeId
  const epBuys = epSame ? savedEpisode.buys : 0
  const epAddDone = epSame ? savedEpisode.addDone : false
  const epLastNav = epSame ? savedEpisode.lastNav : 0

  const sellLotNote = () => {
    const parts: string[] = []
    if (freeShares > 0) parts.push(`免赎回费 ${freeShares.toFixed(2)} 份`)
    if (fee05Shares > 0) parts.push(`0.5%档 ${fee05Shares.toFixed(2)} 份`)
    if (fee15Shares > 0) {
      parts.push(`1.5%档 ${fee15Shares.toFixed(2)} 份暂不卖${fee15Unlock ? `（${fee15Unlock} 满7天后再卖）` : '（满7天后再卖）'}`)
    }
    return parts.join('；')
  }

  if (shares > 0) {
    // P1-1: automatically disarm if profit falls below 0 so LOSS-mode DCA stays reachable
    const effectiveArmed = netProfit < 0
      ? false
      : (armed || (netReturnPct !== null && netReturnPct >= ARM_RETURN_PCT))
    const effectivePeak = effectiveArmed ? Math.max(peakProfit || 0, netProfit) : 0
    const safeFloor = (SAFE_FLOOR_PCT / 100) * cost
    const floorHi = (FLOOR_BAND_HIGH_PCT / 100) * cost
    const halfPeakReq = (HALF_PEAK_PCT / 100) * cost
    const sellable = freeShares + fee05Shares

    if (effectiveArmed) {
      if (netProfit >= safeFloor && sellable > 0) {
        if (downStreak >= DOWN_CONFIRM_DAYS) {
          return {
            state: 'ARMED',
            action: '趋势转弱 · 落袋清仓',
            tone: 'sell',
            dcaTier: null,
            reason: `已武装且 20 日线连续 ${downStreak} 日低于 60 日线，扣费净盈利 +¥${netProfit.toFixed(2)}（≥3%安全垫），落袋清仓。份额：${sellLotNote()}`,
          }
        }
        if (netProfit <= floorHi && !above20) {
          return {
            state: 'ARMED',
            action: '盈利保本 · 落袋清仓',
            tone: 'sell',
            dcaTier: null,
            reason: `盈利回落至保本保护带（扣费净利 +¥${netProfit.toFixed(2)}，占成本 ${netReturnPct?.toFixed(1) ?? '—'}%）且跌破 20 日线，趁仍盈利落袋清仓。份额：${sellLotNote()}`,
          }
        }
        if (!halfDone && effectivePeak >= halfPeakReq && netProfit <= HALF_KEEP_RATIO * effectivePeak) {
          return {
            state: 'ARMED',
            action: '盈利回撤 · 止盈一半',
            tone: 'reduce',
            dcaTier: null,
            reason: `盈利自峰值 ¥${effectivePeak.toFixed(0)} 回吐至 ¥${netProfit.toFixed(0)}（触及 50% 利润保护线），先止盈一半锁住利润。优先赎回免赎回费份额（${sellLotNote()}）`,
          }
        }
      } else if (netProfit < safeFloor) {
        return {
          state: 'ARMED',
          action: '保本观察 · 暂不割肉',
          tone: 'hold',
          dcaTier: null,
          reason: `曾进入盈利保护，但当前扣费净利（${netProfit >= 0 ? '+' : ''}${netProfit.toFixed(2)}元）已低于 3% 安全垫，遵守铁律绝不带亏卖出，暂持有观察`,
        }
      }

      if (!above20) {
        return {
          state: 'ARMED',
          action: '盈利持有观察',
          tone: 'hold',
          dcaTier: null,
          reason: `已武装（峰值利润 ¥${effectivePeak.toFixed(0)}），净值暂回落至 20 日线下方，暂不加仓，盯紧保本线与 20/60 均线`,
        }
      }
      if (up && fullStreak >= 5 && extraCash > 0 && netProfit >= safeFloor + 0.03 * cost && !epAddDone) {
        return {
          state: 'ARMED',
          action: '建议加仓',
          tone: 'add',
          dcaTier: 'strong',
          reason: '已盈利且远离保本线，连续 5 日站稳 20/60 均线上方，可按资金池计划加仓',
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
        reason: `已小幅回本（扣费净收益 +${netReturnPct.toFixed(2)}%），尚未达 +${ARM_RETURN_PCT}% 利润武装线，防止回本线附近来回抖动，先持有不动`,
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
        reason: `亏损不割肉，净值仍在 20 日线下方（差 +${gapPct.toFixed(1)}% 站上），严禁半山腰抄底，随机定投先入现金池`,
      }
    }

    if (up && fullStreak >= 5) {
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
          reason: `趋势转强但净值高于 20 日线 ${dev20Pct.toFixed(1)}%（超过 2σ20 阈值 ${maxDevPct.toFixed(1)}%），避免脉冲追高，等回踩再补`,
        }
      }
      const volNote = volRegime === '高波动' ? '（高波动状态，建议金额减半）' : ''
      return {
        state: 'LOSS',
        action: '趋势转强 · 积极补仓',
        tone: 'add',
        dcaTier: 'strong',
        reason: `20 日线高于 60 日线且连续 5 日站稳 20 日线上方，未过热偏离，可动用现金池 20% 加速解套${volNote}`,
      }
    }

    if (ma20Streak >= 3 && slopeOk) {
      if (epBuys >= 1) {
        return {
          state: 'LOSS',
          action: '本轮已补 · 等趋势转强',
          tone: 'hold',
          dcaTier: null,
          reason: '本轮站上 20 日线周期的企稳补仓已用完，等 20/60 金叉连站 5 日再考虑二次加仓',
        }
      }
      if (daysSinceLastBuy < STABLE_COOLDOWN_DAYS) {
        return {
          state: 'LOSS',
          action: '冷却期内 · 暂缓补',
          tone: 'hold',
          dcaTier: null,
          reason: `距上次补仓仅 ${daysSinceLastBuy} 个交易日，需间隔满 ${STABLE_COOLDOWN_DAYS} 个交易日再补`,
        }
      }
      if (!devOk) {
        return {
          state: 'LOSS',
          action: '偏离过大 · 等回踩',
          tone: 'hold',
          dcaTier: null,
          reason: `已连续站上 20 日线 ${ma20Streak} 日，但偏离达 +${dev20Pct.toFixed(1)}%（超 2σ20 阈值 ${maxDevPct.toFixed(1)}%），防假反弹追高`,
        }
      }
      const volNote = volRegime === '高波动' ? '（高波动状态，建议金额减半）' : ''
      return {
        state: 'LOSS',
        action: '企稳可补仓',
        tone: 'buy',
        dcaTier: 'stable',
        reason: `净值连续 ${ma20Streak} 日站上 20 日线且 20 日线 5 日斜率拐平向上、未过热偏离，可动用现金池 10% 试探补仓${volNote}`,
      }
    }

    const missing: string[] = []
    if (ma20Streak < 3) missing.push(`连站 20 日线仅 ${ma20Streak}/3 日`)
    if (!slopeOk) missing.push('20 日线 5 日斜率仍向下')
    return {
      state: 'LOSS',
      action: '企稳观察 · 暂缓补',
      tone: 'hold',
      dcaTier: null,
      reason: `净值暂在 20 日线上方，但${missing.join('且')}，防死猫跳暂不补仓`,
    }
  }

  if (up && above20 && ma20Streak >= 3 && slopeOk && devOk && !locked) {
    return {
      state: 'EMPTY',
      action: '建议买入',
      tone: 'buy',
      dcaTier: 'stable',
      reason: '趋势多头、连续 3 日站稳 20 日线且均线走平向上、未过热偏离，可首次建仓',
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

export function evaluateTentative(fund: Fund, holding: HoldingData, move: number, evalDay: string): ActionAdvice {
  const series = fund.series
  const lastRow = series[series.length - 1]
  const nav = lastRow[1] * (1 + move / 100)
  const sum19 = series.slice(-19).reduce((acc, r) => acc + r[1], 0)
  const sum59 = series.slice(-59).reduce((acc, r) => acc + r[1], 0)
  const fast = (sum19 + nav) / 20
  const slow = (sum59 + nav) / 60
  const ma20FiveAgo = series.length >= 5 ? series[series.length - 5][2] : series[0][2]
  let ma20Streak = 0
  if (nav > fast) {
    ma20Streak = 1
    for (const r of series.slice(-4).reverse()) {
      if (!(r[1] > r[2])) break
      ma20Streak++
    }
  }
  let fullStreak = 0
  if (nav > fast && fast > slow) {
    fullStreak = 1
    for (const r of series.slice(-4).reverse()) {
      if (!(r[1] > r[2] && r[2] > r[3])) break
      fullStreak++
    }
  }
  let downStreak = 0
  if (fast <= slow) {
    downStreak = 1
    for (const r of series.slice(-4).reverse()) {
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
}

export function market(pulse: Pulse | undefined, now: number, failed: boolean) {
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
    const timely = current && stamp <= generated && generated - stamp <= 180000 &&
      now < end && end - stamp <= 600000
    const live = timely && row.quality !== '低' && row.estMove !== null && row.estMove !== undefined
    return {
      ...row,
      timely,
      live,
      reason: !current ? status : !timely && row.expires ? '快照已过期' : row.reason,
    }
  }) ?? []
  const live = rows.filter(r => r.live)
  return { status, rows, live, day, current, hasActive: live.length > 0 }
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
  changeLabel: string
  changePct: number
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
    ? `已站上 20 日线（跌破需 ${pct(standMa20Pct, 1)}）`
    : `站上 20 日线（企稳门槛）需今日涨 ${pct(Math.max(0.01, standMa20Pct), 1)}`

  let crossHint: string
  let triggerSummary: string
  if (cross2060Pct === null || cross2060Pct < -20) {
    crossHint = '20/60 均线处于稳固多头区，单日不易死叉'
    triggerSummary = nav > fast ? '多头已站稳 MA20' : `距站上 MA20 差 ${pct(standMa20Pct, 1)}`
  } else if (cross2060Pct > 20) {
    crossHint = '20/60 均线仍在空头区，先盯紧能否连站 3 日 20 日线企稳'
    triggerSummary = `距企稳(MA20)差 ${pct(standMa20Pct, 1)}`
  } else if (fast <= slow) {
    crossHint = cross2060Pct <= 0
      ? `今日不跌超 ${pct(cross2060Pct, 1)} 即 20/60 金叉转强`
      : `今日涨超 ${pct(cross2060Pct, 1)} 即 20/60 金叉转强`
    triggerSummary = `距 MA20 ${pct(standMa20Pct, 1)} · 贴近金叉`
  } else {
    crossHint = cross2060Pct >= 0
      ? `今日需涨超 ${pct(cross2060Pct, 1)} 才能保住 20/60 多头`
      : `今日跌破 ${pct(cross2060Pct, 1)} 将触发 20/60 死叉`
    triggerSummary = `距 MA20 ${pct(standMa20Pct, 1)}`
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

export function buildAllDecisions(
  funds: Fund[],
  marketState: Market,
  remoteHoldings: HoldingsFile | null,
  defaultCashPool: number,
  defaultPoolDraws: PoolDraw[],
): DecisionRow[] {
  const cashPool = remoteHoldings?.cashPool ?? defaultCashPool ?? 0
  const poolDraws = remoteHoldings?.poolDraws ?? defaultPoolDraws ?? []
  const rows: DecisionRow[] = funds.map(fund => {
    const [, nav, fast, slow] = last(fund)
    const ma20FiveAgo = fund.series.length >= 6 ? fund.series[fund.series.length - 6][2] : fund.series[0][2]
    let ma20Streak = 0
    for (const r of fund.series.slice(-5).reverse()) {
      if (!(r[1] > r[2])) break
      ma20Streak++
    }
    let fullStreak = 0
    for (const r of fund.series.slice(-5).reverse()) {
      if (!(r[1] > r[2] && r[2] > r[3])) break
      fullStreak++
    }
    let downStreak = 0
    for (const r of fund.series.slice(-5).reverse()) {
      if (!(r[2] <= r[3])) break
      downStreak++
    }

    const holding = resolveUserHolding(fund, remoteHoldings)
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

    if (snapshot?.live && snapshot.estMove !== null && snapshot.estMove !== undefined) {
      estMove = snapshot.estMove
      estDayProfit = holding.shares > 0 ? Math.round(holding.amount * (estMove / 100) * 100) / 100 : null
      const band = snapshot.band ?? 0.3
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
    } else if (marketState.current && snapshot) {
      sourceTag = `${marketState.status}暂停`
    }

    const isLossMode = state === 'LOSS'
    const holdingLabel = state === 'EMPTY'
      ? '空仓'
      : state === 'ARMED'
        ? `ARMED 利润保护已武装 · 峰值利润 ¥${holding.peakProfit.toFixed(0)}`
        : state === 'PENDING'
          ? 'PENDING 回本观察期（达 +10% 净收益武装）'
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
      changeLabel: estMove !== null ? '今估' : (fund.latest === marketState.day ? '今日' : fund.latest.slice(5).replace('-', '/')),
      changePct: estMove !== null ? estMove : fund.change,
      confirmedAdvice,
      triggerSummary,
      ma20Hint,
      crossHint,
      longMaLabel,
      longMaTone,
      snapshot,
    }
  })

  // Cross-fund cash pool allocation: 30% daily cap, 50% 20-trading-day rolling cap (P1-5), post-buy 30% concentration cap (P2)
  let totalCost = rows.reduce((s, r) => s + r.holding.cost, 0)
  const sampleSeries = funds[0]?.series ?? []
  const winStartDay = sampleSeries.length >= 20 ? sampleSeries[sampleSeries.length - 20][0] : '2000-01-01'
  const used20d = poolDraws.reduce((s, d) => (d.day >= winStartDay ? s + (Number(d.amount) || 0) : s), 0)
  const startPool = cashPool + used20d
  const rem20dAmt = Math.max(0, 0.50 * startPool - used20d)
  let dailyRemAmt = cashPool > 0 ? Math.min(0.30 * cashPool, rem20dAmt) : 0

  const candidates: DecisionRow[] = []
  for (const r of rows) {
    const share = totalCost > 0 ? r.holding.cost / totalCost : 0
    r.allocation.costSharePct = Math.round(share * 1000) / 10
    r.allocation.cappedByConcentration = share >= 0.30 && r.dcaTier !== null
    r.allocation.used20dAmount = Math.round(used20d * 100) / 100
    r.allocation.rem20dAmount = Math.round(rem20dAmt * 100) / 100
    if (r.dcaTier && share < 0.30) candidates.push(r)
  }
  candidates.sort((a, b) => {
    const tA = a.dcaTier === 'strong' ? 1 : 0
    const tB = b.dcaTier === 'strong' ? 1 : 0
    if (tB !== tA) return tB - tA
    if (b.allocation.mom20Pct !== a.allocation.mom20Pct) return b.allocation.mom20Pct - a.allocation.mom20Pct
    return a.holding.breakevenPct - b.holding.breakevenPct
  })
  let dailyRemPct = 30.0
  candidates.forEach((r, idx) => {
    let base = r.dcaTier === 'strong' ? 20.0 : 10.0
    if (r.fund.volatility?.regime === '高波动') base *= 0.5
    const alloc = Math.min(base, dailyRemPct)
    if (cashPool > 0) {
      let candAmt = Math.min((cashPool * alloc) / 100, dailyRemAmt)
      const maxConcAmt = totalCost > 0 ? Math.max(0, (0.30 * totalCost - r.holding.cost) / 0.70) : candAmt
      candAmt = Math.min(candAmt, maxConcAmt)
      if (candAmt < 10) {
        if (maxConcAmt < 10) r.allocation.cappedByConcentration = true
        return
      }
      const actualPct = (candAmt / cashPool) * 100
      dailyRemAmt = Math.max(0, dailyRemAmt - candAmt)
      dailyRemPct = Math.max(0, dailyRemPct - actualPct)
      totalCost += candAmt
      r.allocation.priority = idx + 1
      r.allocation.suggestedPct = Math.round(actualPct * 10) / 10
      r.allocation.suggestedAmount = Math.round(candAmt * 100) / 100
    } else {
      dailyRemPct = Math.max(0, dailyRemPct - alloc)
      r.allocation.priority = idx + 1
      r.allocation.suggestedPct = Math.round(alloc * 10) / 10
      r.allocation.suggestedAmount = 0
    }
  })

  // Finalize unified 4-class verdict (加仓 / 不动 / 减仓 / 待定) and plain 1-line hints
  for (const r of rows) {
    if (r.tone === 'pause') {
      r.verdict = 'pending'
      r.verdictLabel = '待定'
      r.plainHint = '14:55 再刷新一次，或者今天不操作'
    } else if (r.tone === 'buy' || r.tone === 'add') {
      if (r.allocation.cappedByConcentration || (cashPool > 0 && r.allocation.suggestedAmount <= 0)) {
        r.verdict = 'hold'
        r.verdictLabel = '不动'
        r.plainHint = r.allocation.cappedByConcentration
          ? `成本占比已达 ${r.allocation.costSharePct}%（超 30% 上限），跳过补仓`
          : '今日或近 20 日现金池额度已用完，今天暂不加仓'
      } else {
        r.verdict = 'buy'
        r.verdictLabel = r.allocation.suggestedAmount > 0
          ? `加仓 ¥${Math.round(r.allocation.suggestedAmount).toLocaleString('zh-CN')}`
          : r.allocation.suggestedPct > 0
            ? `加仓 ${r.allocation.suggestedPct}%`
            : '加仓'
        r.plainHint = r.allocation.suggestedAmount > 0
          ? `${r.action}（优先级 #${r.allocation.priority} · 20日涨跌 ${pct(r.allocation.mom20Pct, 1)}）`
          : `${r.action}（去持仓编辑填现金池余额可算出金额）`
      }
    } else if (r.tone === 'sell' || r.tone === 'reduce') {
      const sellable = r.holding.freeShares + r.holding.fee05Shares
      const sharesNow = r.tone === 'reduce'
        ? Math.round((r.holding.freeShares > 0 ? Math.min(r.holding.freeShares, r.holding.shares * 0.5) : sellable * 0.5) * 100) / 100
        : Math.round(sellable * 100) / 100
      r.verdict = 'sell'
      r.sellSharesNow = sharesNow
      r.verdictLabel = `减仓 ${Math.round(sharesNow)} 份`
      r.plainHint = r.holding.fee15Shares > 0
        ? `${r.action} · 另有 ${r.holding.fee15Shares.toFixed(0)} 份满7天后再卖`
        : `${r.action} · 扣费净利 +¥${r.holding.netProfit.toFixed(0)}`
    } else {
      r.verdict = 'hold'
      r.verdictLabel = '不动'
      if (r.state === 'LOSS' && r.nav <= r.fast) {
        r.plainHint = `还差 ${pct(Math.max(0.1, r.fund.triggers.standMa20Pct), 1)} 站上 20 日线才会进入企稳区`
      } else if (r.state === 'LOSS') {
        r.plainHint = `${r.action}（连站 MA20 ${r.ma20Streak}/3 日）`
      } else if (r.state === 'PENDING') {
        r.plainHint = `刚回本（${pct(r.holding.netReturnPct ?? 0, 1)}），达 +10% 才开启利润保护`
      } else if (r.state === 'ARMED') {
        r.plainHint = `利润保护已开启（扣费净利 +¥${r.holding.netProfit.toFixed(0)}），继续持有`
      } else {
        r.plainHint = '尚未满足多头企稳入场条件'
      }
    }
  }

  return rows
}
