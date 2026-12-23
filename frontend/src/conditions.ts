import { last, pct, type ActionAdvice, type ActionTone, type Fund, type HoldingData, type Pulse, type Snapshot } from './report'
import { resolveUserHolding, type HoldingsFile } from './portfolio'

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
  prevMa20: number
  ma20Streak: number
  fullStreak: number
  shares: number
  extraCash: number
  returnPct: number | null
  peakNav: number
  locked: boolean
}): ActionAdvice {
  const { nav, ma20, ma60, prevMa20, ma20Streak, fullStreak, shares, extraCash, returnPct, peakNav, locked } = params
  const up = ma20 > ma60
  const above20 = nav > ma20

  if (shares > 0) {
    const isProfit = returnPct !== null && returnPct >= 0
    if (!isProfit) {
      if (up && above20 && fullStreak >= 5) {
        return {
          action: '趋势转强 · 积极补仓',
          tone: 'add',
          reason: '20 日线高于 60 日线且连续 5 日站稳 20 日线上方，右侧趋势确立，可把攒下的定投打入加速解套',
        }
      }
      if (above20 && (ma20 >= prevMa20 || ma20Streak >= 3)) {
        return {
          action: '企稳可补仓',
          tone: 'buy',
          reason: `净值已站上 20 日线且短期趋势企稳（连续站上 ${ma20Streak} 日），可分批补仓拉低成本，不再盲接飞刀`,
        }
      }
      if (above20) {
        return {
          action: '企稳观察 · 暂缓补',
          tone: 'hold',
          reason: '净值刚站上 20 日线但均线仍向下，待连续站稳 3 日或 20 日线拐平后再补仓',
        }
      }
      const gapPct = (ma20 / nav - 1) * 100
      return {
        action: '躺平持有 · 严禁补仓',
        tone: 'wait',
        reason: `当前亏损不割肉，但净值仍在 20 日线下方（差 +${gapPct.toFixed(1)}% 站上），严禁半山腰抄底，随机定投先攒现金`,
      }
    }

    if (!up) {
      return {
        action: '趋势转弱 · 落袋清仓',
        tone: 'sell',
        reason: '已回本转盈且 20 日线跌破 60 日线，按右侧趋势纪律落袋为安',
      }
    }
    if (peakNav > 0) {
      const ddPct = (nav / peakNav - 1) * 100
      if (ddPct <= -15.0) {
        return {
          action: '盈利回撤 · 止盈一半',
          tone: 'reduce',
          reason: `已从盈利期高点回撤 ${Math.abs(ddPct).toFixed(1)}%（触及 15% 保护线），先止盈一半锁住利润`,
        }
      }
    }
    if (!above20) {
      return {
        action: '持有观察',
        tone: 'hold',
        reason: '盈利多头但净值暂回落至 20 日线下方，暂不加仓，盯紧 15% 回撤保护线与 20/60 均线',
      }
    }
    if (extraCash > 0 && fullStreak >= 5) {
      return {
        action: '建议加仓',
        tone: 'add',
        reason: '盈利趋势健康且连续 5 日站稳 20 日线上方，可动用预留资金加仓',
      }
    }
    return {
      action: '继续持有',
      tone: 'hold',
      reason: '已盈利且趋势多头站稳 20 日线，坐稳拿住主升浪',
    }
  }

  if (up && above20 && !locked) {
    return {
      action: '建议买入',
      tone: 'buy',
      reason: '20 日线高于 60 日线且净值站上 20 日线，可首次建仓半数预算',
    }
  }
  if (locked) {
    return {
      action: '观望不买',
      tone: 'wait',
      reason: '刚完成赎回，处于等待期内暂不建仓',
    }
  }
  return {
    action: '观望不买',
    tone: 'wait',
    reason: '尚未同时满足 20 日线高于 60 日线且净值站上 20 日线，继续观望',
  }
}

export function evaluateTentative(fund: Fund, holding: HoldingData, move: number): ActionAdvice {
  const series = fund.series
  const lastRow = series[series.length - 1]
  const nav = lastRow[1] * (1 + move / 100)
  const sum19 = series.slice(-19).reduce((acc, r) => acc + r[1], 0)
  const sum59 = series.slice(-59).reduce((acc, r) => acc + r[1], 0)
  const fast = (sum19 + nav) / 20
  const slow = (sum59 + nav) / 60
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
  const estReturn = holding.shares > 0 && holding.cost > 0
    ? ((holding.shares * nav) / holding.cost - 1) * 100
    : holding.returnPct
  return evaluateAction({
    nav,
    ma20: fast,
    ma60: slow,
    prevMa20: lastRow[2],
    ma20Streak,
    fullStreak,
    shares: holding.shares,
    extraCash: holding.extraCash,
    returnPct: estReturn,
    peakNav: Math.max(holding.peakNav || nav, nav),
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
  isLossMode: boolean
  action: string
  shortAction: string
  tone: ActionTone
  reason: string
  sourceTag: string
  isLiveDecision: boolean
  estMove: number | null
  estDayProfit: number | null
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
    '趋势转强 · 积极补仓': '积极补仓',
    '盈利回撤 · 止盈一半': '止盈一半',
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
    crossHint = '20/60 均线仍在空头区，先盯紧能否站上 20 日线企稳'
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

export function buildDecision(fund: Fund, marketState: Market, remoteHoldings: HoldingsFile | null): DecisionRow {
  const [, nav, fast, slow] = last(fund)
  const prev = fund.series[fund.series.length - 2]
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

  const holding = resolveUserHolding(fund, remoteHoldings)
  const isLossMode = holding.shares > 0 && holding.returnPct !== null && holding.returnPct < 0
  const holdingLabel = holding.shares <= 0
    ? '空仓'
    : isLossMode
      ? '亏损解套模式 · 绝不割肉'
      : '盈利保护模式 · 已开启 15% 回撤止盈'

  const confirmedAdvice = evaluateAction({
    nav,
    ma20: fast,
    ma60: slow,
    prevMa20: prev[2],
    ma20Streak,
    fullStreak,
    shares: holding.shares,
    extraCash: holding.extraCash,
    returnPct: holding.returnPct,
    peakNav: holding.peakNav,
    locked: fund.locked,
  })

  const snapshot = marketState.rows.find(r => r.code === fund.code)
  let action = confirmedAdvice.action
  let tone: ActionTone = confirmedAdvice.tone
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
    const liveAdvice = evaluateTentative(fund, holding, estMove)
    const lowAdvice = evaluateTentative(fund, holding, estMove - band)
    const highAdvice = evaluateTentative(fund, holding, estMove + band)
    isLiveDecision = true
    sourceTag = `${marketState.status}估算`
    if (lowAdvice.action !== liveAdvice.action || highAdvice.action !== liveAdvice.action) {
      action = '临界核对'
      tone = 'pause'
      reason = `盘中估算 ${pct(estMove)}（误差带 ±${band.toFixed(2)}%）跨越边界（可能为「${lowAdvice.action}」或「${highAdvice.action}」），请结合临界值人工核对`
    } else {
      action = liveAdvice.action
      tone = liveAdvice.tone
      reason = liveAdvice.reason
    }
  } else if (marketState.current && snapshot) {
    sourceTag = `${marketState.status}暂停`
  }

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
    isLossMode,
    action,
    shortAction: shortActionLabel(action),
    tone,
    reason,
    sourceTag,
    isLiveDecision,
    estMove,
    estDayProfit,
    confirmedAdvice,
    triggerSummary,
    ma20Hint,
    crossHint,
    longMaLabel,
    longMaTone,
    snapshot,
  }
}
