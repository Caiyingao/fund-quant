import type { Fund, Pulse, SignalReview } from './report'
import type { HoldingsFile } from './portfolio'

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0)
const mean = (xs: number[]) => sum(xs) / xs.length
const round = (x: number) => Math.round(x * 100) / 100
const variants = [15, 20, 25] as const
type Policy = 'hold' | 'dca' | 'exposure' | 'guard' | typeof variants[number]

// Freeze weights with data through t. Trades settle at t+1 NAV, every 20 sessions.
function decision(history: number[][], period: number) {
  const features = history.map(nav => {
    const prices = nav.slice(-period - 1)
    const returns = prices.slice(1).map((x, i) => x / prices[i] - 1)
    const avg = mean(returns)
    const centered = returns.map(x => x - avg)
    const norm = Math.sqrt(sum(centered.map(x => x * x)))
    const last = nav.at(-1)!
    return { centered, norm, momentum: last / prices[0] - 1,
      rising: last > mean(nav.slice(-period)) && last > mean(nav.slice(-60)) }
  })
  const breadth = features.filter(x => x.rising).length
  const regime = breadth >= 4 ? '偏强' : breadth <= 1 ? '偏弱' : '分化'
  const scores = features.map(f => {
    const crowding = mean(features.filter(g => g !== f).map(g => {
      const product = f.norm * g.norm
      return product ? Math.max(0, sum(f.centered.map((x, i) => x * g.centered[i])) / product) : 1
    }))
    return (f.rising ? 1 : 0.5) * Math.max(0.5, Math.min(1.5, 1 + f.momentum)) /
      (Math.max(0.005, f.norm / Math.sqrt(period)) * (1 + crowding))
  })
  const exposure = breadth >= 4 ? 0.9 : breadth <= 1 ? 0.3 : 0.6
  return { regime, weights: scores.map(x => Math.min(0.3, exposure * x / sum(scores))) }
}

export function walkForward(funds: Fund[]) {
  if (funds.length !== 5 || new Set(funds.map(f => f.code)).size !== 5) return null
  const maps = funds.map(f => new Map(f.series.map(([day, nav]) => [day, nav])))
  const days = [...maps[0].keys()].filter(day => maps.every(m => m.has(day)))
  if (days.length < 81) return null
  const navs = maps.map(m => days.map(day => m.get(day)!))
  const folds = Math.floor((days.length - 61) / 20)
  const end = 60 + folds * 20
  const equal = funds.map(() => 0.2)
  const plans = Array.from({ length: folds }, (_, k) => {
    const t = 60 + k * 20
    const train = navs.map(nav => nav.slice(t - 60, t))
    return { t, choices: variants.map(period => decision(train, period)) }
  })
  function replay(policy: Policy, fee: number, benchmark: number[] = [], reference: number[] = []) {
    let cash = 10000, peak = cash, worst = 0, costs = 0, pauses = 0
    const shares = funds.map(() => 0)
    const value = (t: number) => cash + sum(shares.map((s, i) => s * navs[i][t]))
    const returns: number[] = []
    const lagged: number[] = []
    const targets: number[][] = []
    const orders: number[][] = []
    for (const [k, { t, choices }] of plans.entries()) {
      const before = value(t)
      const underperform = policy === 'guard' && k >= 3 &&
        benchmark.slice(k - 3, k).every((x, j) => x < reference[k - 3 + j])
      if (underperform) pauses++
      let w = choices[variants.indexOf(typeof policy === 'number' ? policy : 20)].weights
      if (policy === 'exposure' || underperform) w = equal.map(x => x * sum(choices[1].weights))
      if (policy === 'hold') w = equal
      const drawdown = value(t - 1) / peak - 1
      if (policy !== 'hold' && policy !== 'dca' && drawdown <= -0.1) w = w.map(x => x * 0.5)
      targets.push(w)
      if (policy === 'dca') {
        const tranche = Math.min(1000, cash)
        for (let i = 0; i < 5; i++) shares[i] += tranche / 5 / navs[i][t]
        cash -= tranche
      } else if (policy !== 'hold' || !k) {
        // Fix cash orders and redemption units at the prior close. Proceeds are
        // included in wealth at T and become spendable before the next 20-day cycle.
        const available = cash
        const prior = value(t - 1)
        const delta = w.map((weight, i) => prior * weight - shares[i] * navs[i][t - 1])
        const requested = sum(delta.filter(amount => amount > 0))
        const scale = requested ? Math.min(1, available / requested) : 0
        cash = Math.max(0, available - requested * scale)
        orders.push(delta.map((amount, i) => amount >= 0 ? amount * scale : amount / navs[i][t - 1]))
        delta.forEach((amount, i) => {
          if (amount >= 0) {
            shares[i] += amount * scale / navs[i][t]
          } else {
            const units = Math.min(shares[i], -amount / navs[i][t - 1])
            const proceeds = units * navs[i][t]
            shares[i] -= units
            costs += proceeds * fee
            cash += proceeds * (1 - fee)
          }
        })
      }
      for (let d = t; d < t + 20; d++) {
        const v = value(d)
        peak = Math.max(peak, v)
        worst = Math.min(worst, v / peak - 1)
      }
      lagged.push(value(t + 19) / before - 1)
      returns.push(value(t + 20) / before - 1)
    }
    worst = Math.min(worst, value(end) / peak - 1)
    return { orders, lagged, gain: round(value(end) / 100 - 100), drawdown: round(100 * worst), fees: round(costs), pauses, returns, targets }
  }
  // Equal-weight control holds the same planned risk budget before the drawdown brake.
  const control = replay('exposure', 0.005)
  const runs = variants.map(n => replay(n, 0.005))
  const guarded = replay('guard', 0.005, runs[1].lagged, control.lagged)
  const stress = replay(20, 0.015)
  const results = [replay('hold', 0), replay('dca', 0), control, ...runs, guarded, stress]
  const labels = ['等权持有', '等额定投', '分档等权', '动态 15 日', '动态 20 日', '动态 25 日', '动态 20 日＋降级', '20 日高费压力']
  return { start: days[60], end: days[end], folds, unused: days.length - 1 - end,
    rows: results.map(({ gain, drawdown, fees, pauses }, i) => ({ label: labels[i], gain, drawdown, fees, pauses })),
    robust: runs.every(x => x.gain > control.gain && x.drawdown >= control.drawdown),
    periods: plans.map(({ t, choices }, k) => ({ day: days[t], regime: choices[1].regime,
      gain: round(guarded.returns[k] * 100), control: round(control.returns[k] * 100), weights: guarded.targets[k], orders: guarded.orders[k] })) }
}

// Independent event comparisons, never inferred from changes in portfolio value.
export function executionReview(funds: Fund[], book?: HoldingsFile | null) {
  const result = []
  for (const fund of funds) {
    for (const trade of book?.funds[fund.code]?.executions ?? []) {
      const i = fund.series.findIndex(row => row[0] === trade.pricing)
      const end = i < 0 ? undefined : fund.series[i + 20]
      const sign = trade.side === 'buy' ? 1 : -1
      const delta = end ? round(sign * (trade.shares * end[1] - trade.amount)) : null
      const ratios = end && trade.side === 'buy' ? funds.map(other => {
        const startNav = other.series.find(r => r[0] === trade.pricing)?.[1]
        const endNav = other.series.find(r => r[0] === end[0])?.[1]
        return startNav && endNav ? endNav / startNav : null
      }) : []
      const vsEqual = end && ratios.length === 5 && ratios.every(n => n !== null)
        ? round(trade.shares * end[1] - trade.amount * mean(ratios)) : null
      result.push({ ...trade, code: fund.code, delta, vsEqual, end: end?.[0] })
    }
  }
  return result.sort((a, b) => b.day.localeCompare(a.day))
}

export function health(funds: Fund[], review?: SignalReview, pulse?: Pulse) {
  return funds.map(f => {
    const s = pulse?.funds.find(x => x.code === f.code)
    const history = (review?.records ?? []).filter(x => x.code === f.code && x.version === 'trade-v1.0' && x.move != null && x.actual != null)
    const recent = history.slice(-20)
    const paired = recent.filter(x => x.displayMove != null)
    const error = (x: typeof recent[number]) => Math.abs(x.move! - x.actual!)
    // Forecast an independent display blend from prior paired errors only.
    const pairs = history.filter(r => r.displayMove != null)
    const replay = pairs.slice(10).map((r, i) => {
      const prior = pairs.slice(i, i + 10)
      const baseline = mean(prior.map(error))
      const adaptive = mean(prior.map(x => Math.abs(x.displayMove! - x.actual!)))
      const weight = adaptive > baseline + 0.1 ? 0 : adaptive < baseline - 0.1 ? 1 : 0.5
      const estimate = r.move! + weight * (r.displayMove! - r.move!)
      return Math.abs(estimate - r.actual!) - error(r)
    })
    const outside = recent.filter(x => x.band != null && error(x) > x.band).length
    const shift = !!(s?.styleDrift || s?.driftMonitor?.alert)
    const worse = paired.length >= 10 && mean(paired.map(x => Math.abs(x.displayMove! - x.actual!) - error(x))) > 0.1
    const weak = recent.length >= 10 && outside / recent.length > 0.3
    return { code: f.code, shift, outside, blendCount: replay.length,
      blendDelta: replay.length ? round(mean(replay)) : null, count: recent.length, paired: paired.length,
      mae: recent.length ? round(mean(recent.map(error))) : null,
      delta: paired.length ? round(mean(paired.map(x => Math.abs(x.displayMove! - x.actual!) - error(x)))) : null,
      status: weak ? '误差超限' : shift ? '风格偏移' : worse ? '新估值偏弱' : recent.length < 20 ? '样本不足' : '继续观察' }
  })
}
