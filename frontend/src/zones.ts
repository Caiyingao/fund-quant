import p from './params.json' with { type: 'json' }
import type { DecisionRow } from './conditions'
import type { Arena } from './report'

const round = (n: number) => Math.round(n*100)/100
const mean = (xs: number[]) => xs.reduce((a,b)=>a+b,0)/xs.length

export function closeSignal(prices: number[], confirmation?: boolean | null) {
  const price=prices.at(-1)!, window=prices.slice(-20), ma=mean(window)
  const changes=prices.slice(-14).map((p,i)=>p-prices[prices.length-15+i])
  const total=changes.reduce((n,x)=>n+Math.abs(x),0)
  const rsi=total ? 100*changes.reduce((n,x)=>n+Math.max(0,x),0)/total : 50
  const dev=100*(price/ma-1), draw=100*(price/Math.max(...prices)-1)
  const low=ma-2*Math.sqrt(mean(window.map(x=>(x-ma)**2)))
  const hits=[rsi<30,dev<=-10,price<low,draw<=-20].filter(Boolean).length
  const dip=hits>=2 && price<ma
  const turn=dip && price>prices.at(-2)! && price>prices.at(-4)!
  const linked=typeof confirmation==='boolean'?confirmation:null
  return {rsi:round(rsi),dev:round(dev),draw:round(draw),hits,dip,turn,linked,
    breadthTurn:turn && linked===true,blend:turn}
}

// At fixed prior closes all four oversold tests become easier as the next NAV falls.
// Keep the largest qualifying 4-decimal tick, including strict inequalities.
function dipCeiling(prices: number[]) {
  const history = prices.slice(-59)
  let lo = 0, hi = Math.ceil(Math.max(...history) * 10000)
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (closeSignal([...history, mid / 10000]).dip) lo = mid
    else hi = mid
  }
  return lo / 10000
}

export const zones = ['深度超跌', '超跌', '低位观察', '均线上方', '偏离过高']
export function priceZone(row: DecisionRow, arena?: Arena) {
  const { fund, holding: h, nav, confirmedAdvice: advice } = row
  const prices = fund.series.slice(-60).map(r => r[1])
  if (prices.length < 60 || !prices.every(v => v > 0 && Number.isFinite(v))) return null
  const link = arena?.day === fund.latest && arena.rebound?.simulationOnly
    ? arena.rebound.latest.find(f => f.code === fund.code)?.linked : null
  const signal = closeSignal(prices, link)
  const maxDev = Math.max(p.minDeviationPct,p.maxSigma*(fund.volatility?.sigma20 ?? p.fallbackSigma))
  const index = signal.dip ? (signal.hits >= 3 ? 0 : 1) : nav <= row.fast ? 2 :
    (nav/row.fast-1)*100 > maxDev ? 4 : 3
  const target = (value: number) => ({
    value: Number(value.toFixed(4)), change: round(100*(value/nav-1)),
  })
  const low = dipCeiling(prices)
  const turnFloor = Math.max(nav, prices.at(-3)!)
  const turn = low > turnFloor ? target(turnFloor) : null
  const ma = mean(prices.slice(1-p.maFast))
  const ep = nav > row.fast && h.episode.id === fund.episodeId ? h.episode : null
  const lastBuy = h.episode.lastBuyDay
  const elapsed = lastBuy && lastBuy < fund.forDay
    ? fund.series.filter(([day]) => day > lastBuy && day <= fund.forDay).length + Number(fund.forDay > fund.latest) : 0
  const cooldown = lastBuy ? Math.max(0, p.stableCooldownDays - elapsed) : 0
  const stable = row.ma20Streak >= p.stableDays && row.fast >= fund.series.at(-6)![2]
  const strong = row.fullStreak >= p.strongDays
  const armed = advice.state === 'ARMED'
  const valid = h.cost > 0 && h.netValue > 0 && h.shares > 0
  const atProfit = (profit: number) => target(nav * (h.cost + profit) / h.netValue)
  const line = (rate: number) => atProfit(h.cost * rate / 100)
  const peak = Math.max(h.peakProfit, h.netProfit)
  const protect = valid ? {
    armed, arm: line(p.armReturnPct), floor: line(p.safeFloorPct), upper: line(p.floorBandHighPct),
    half: armed && !h.halfDone && peak >= h.cost*p.halfPeakPct/100 ? atProfit(peak*p.halfKeepRatio) : null,
    peakGate: line(p.halfPeakPct), halfDone: h.halfDone,
    sellable: round(h.freeShares + h.fee05Shares),
  } : null
  let downDays = 0
  for (const [, , fast, slow] of fund.series.slice(-p.downConfirmDays).reverse()) {
    if (fast > slow) break
    downDays++
  }
  const next = !valid ? '暂无有效持仓成本' : advice.tone === 'sell' || advice.tone === 'reduce'
    ? '复核可赎回份额' : armed ? '跟踪利润保护线' : advice.state === 'PENDING'
    ? '等待开启利润保护' : advice.dcaTier ? '核对现金和持仓上限' : index === 4
    ? '等偏离收窄' : nav <= row.fast ? '等站上均线' : advice.action
  return { date: fund.latest, cooldown, index, label: zones[index], next, signal, low: target(low), turn,
    ma: target(ma), maxDev: round(maxDev), stable, strong, stableUsed: !!ep?.buys, strongUsed: !!ep?.addDone,
    downDays, protect }
}
export type Zone = ReturnType<typeof priceZone>
export type ZoneMap = Record<string, Zone>
export function distance(t: { change: number }) {
  return t.change === 0 ? '已到附近' : '还需' + (t.change > 0 ? '涨' : '跌') + Math.abs(t.change).toFixed(2) + '%'
}

// Single-fund what-if ceilings, never added together or written to an order.
export function ladderLimits(row: DecisionRow, totalCost: number, pool: number, remaining: number) {
  const cap = p.fundConcCapPct / 100
  const room = Math.max(0, (totalCost*cap-row.holding.cost)/(1-cap))
  const factor = row.fund.volatility?.regime === '高波动' ? p.highVolDiscount : 1
  const limit = (rate: number) => {
    const amount = Math.floor(100*Math.min(room, remaining, pool*rate/100*factor))/100
    return amount >= p.minOrderYuan ? amount : 0
  }
  return { probe: limit(p.stableAllocPct/2), stable: limit(p.stableAllocPct), strong: limit(p.strongAllocPct) }
}
