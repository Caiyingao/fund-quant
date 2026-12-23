import { last, pct, type ActionAdvice, type ActionTone, type Fund, type HoldingData, type Pulse, type Snapshot } from './report'
import { resolveUserHolding, type HoldingsFile } from './portfolio'

export const shortNames: Record<string, string> = {
  '024481': '财通品质甄选 C',
  '020900': '天弘通信设备 C',
  '017470': '嘉实科创芯片 C',
  '007491': '南方信息创新 C',
  '016874': '广发远见智选 C',
}

export const positions = ['空仓', '一档', '两档']

export function evaluateAction(params: {
  nav: number
  ma20: number
  ma60: number
  prevUp: boolean
  streak: number
  shares: number
  extraCash: number
  returnPct: number | null
  locked: boolean
}): ActionAdvice {
  const { nav, ma20, ma60, prevUp, streak, shares, extraCash, returnPct, locked } = params
  const up = ma20 > ma60
  const above20 = nav > ma20
  const dev60 = (nav / ma60 - 1) * 100

  if (shares > 0) {
    if (!up) {
      if (prevUp) {
        return {
          action: '建议卖出',
          tone: 'sell',
          reason: '20 日线刚下穿 60 日线，触发右侧趋势卖出',
        }
      }
      const oversold = dev60 <= -10 || (returnPct !== null && returnPct <= -20)
      if (oversold) {
        return {
          action: '严禁补仓 · 反弹减仓',
          tone: 'reduce',
          reason: `趋势仍空头且已深跌超卖（低于 60 日线 ${Math.abs(dev60).toFixed(1)}%），严禁抄底补仓；等反弹靠近 20 日线或反抽无力时分批减仓`,
        }
      }
      return {
        action: '建议卖出',
        tone: 'sell',
        reason: `20 日线低于 60 日线（偏离 ${dev60.toFixed(1)}%），趋势未修复按纪律退出`,
      }
    }
    if (!above20) {
      return {
        action: '持有观察',
        tone: 'hold',
        reason: '20 日线已高于 60 日线，但净值尚未站上 20 日线，暂不加仓',
      }
    }
    if (extraCash > 0) {
      if (streak >= 5) {
        return {
          action: '建议加仓',
          tone: 'add',
          reason: '趋势多头且连续 5 个净值日站稳 20 日线上方，触发加仓',
        }
      }
      return {
        action: '持有待加',
        tone: 'hold',
        reason: `趋势多头且站上 20 日线，加仓条件已连续满足 ${streak} / 5 天`,
      }
    }
    return {
      action: '继续持有',
      tone: 'hold',
      reason: '20 日线高于 60 日线且净值站稳 20 日线上方，当前满仓继续持有',
    }
  }

  if (!up) {
    return {
      action: '观望不买',
      tone: 'wait',
      reason: '20 日线未高于 60 日线，空头趋势不入场',
    }
  }
  if (locked) {
    return {
      action: '观望不买',
      tone: 'wait',
      reason: '刚完成赎回，处于等待期内暂不建仓',
    }
  }
  if (!above20) {
    return {
      action: '观望不买',
      tone: 'wait',
      reason: '20 日线已高于 60 日线，等待净值站上 20 日线后首次建仓',
    }
  }
  return {
    action: '建议买入',
    tone: 'buy',
    reason: '20 日线高于 60 日线且净值站上 20 日线，可首次建仓半数预算',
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
  const prevUp = lastRow[2] > lastRow[3]
  let streak = 0
  if (nav > fast && fast > slow) {
    streak = 1
    for (const r of series.slice(-4).reverse()) {
      if (!(r[1] > r[2] && r[2] > r[3])) break
      streak++
    }
  }
  const estReturn = holding.shares > 0 && holding.cost > 0
    ? ((holding.shares * nav) / holding.cost - 1) * 100
    : holding.returnPct
  return evaluateAction({
    nav,
    ma20: fast,
    ma60: slow,
    prevUp,
    streak,
    shares: holding.shares,
    extraCash: holding.extraCash,
    returnPct: estReturn,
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
  streak: number
  holding: HoldingData
  holdingLabel: string
  /** Final displayed today action combining live estimate (if valid) or confirmed NAV */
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
  if (action === '严禁补仓 · 反弹减仓') return '禁补 · 减仓'
  return action
}

export function describeTriggers(fund: Fund, nav: number, fast: number, slow: number) {
  const { standMa20Pct, cross2060Pct } = fund.triggers
  const ma20Hint = nav > fast
    ? `已站上 20 日线（跌破需 ${pct(standMa20Pct, 1)}）`
    : `站上 20 日线需今日涨 ${pct(Math.max(0.01, standMa20Pct), 1)}`

  let crossHint: string
  let triggerSummary: string
  if (cross2060Pct === null || cross2060Pct < -20) {
    crossHint = '20/60 均线处于稳固多头区，单日不易死叉'
    triggerSummary = nav > fast ? '趋势多头 · 已站稳 MA20' : `趋势多头 · 差 ${pct(standMa20Pct, 1)} 站上 MA20`
  } else if (cross2060Pct > 20) {
    crossHint = '20/60 均线深度空头，单日无法金叉转强'
    triggerSummary = `深度空头 · 距 MA20 差 ${pct(standMa20Pct, 1)}`
  } else if (fast <= slow) {
    crossHint = cross2060Pct <= 0
      ? `今日不跌超 ${pct(cross2060Pct, 1)} 即 20/60 金叉转强`
      : `今日涨超 ${pct(cross2060Pct, 1)} 即 20/60 金叉转强`
    triggerSummary = cross2060Pct <= 0
      ? `贴近金叉（不跌超 ${pct(cross2060Pct, 1)} 转强）`
      : `距金叉 ${pct(cross2060Pct, 1)}`
  } else {
    crossHint = cross2060Pct >= 0
      ? `今日需涨超 ${pct(cross2060Pct, 1)} 才能保住 20/60 多头`
      : `今日跌破 ${pct(cross2060Pct, 1)} 将触发 20/60 死叉卖出`
    triggerSummary = `多头保护线 ${pct(cross2060Pct, 1)}`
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
  let streak = 0
  for (const r of fund.series.slice(-5).reverse()) {
    if (!(r[1] > r[2] && r[2] > r[3])) break
    streak++
  }

  const holding = resolveUserHolding(fund, remoteHoldings)
  const holdingLabel = holding.shares <= 0
    ? (holding.extraCash > 0 ? '空仓待建' : '空仓')
    : (holding.extraCash > 0 ? '持仓 · 留有加仓金' : '已满仓')

  const confirmedAdvice = evaluateAction({
    nav,
    ma20: fast,
    ma60: slow,
    prevUp: prev[2] > prev[3],
    streak,
    shares: holding.shares,
    extraCash: holding.extraCash,
    returnPct: holding.returnPct,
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
      reason = `盘中估算 ${pct(estMove)}（误差带 ±${band.toFixed(2)}%）跨越触发边界（可能为「${lowAdvice.action}」或「${highAdvice.action}」），请结合临界值人工核对`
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
    streak,
    holding,
    holdingLabel,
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
