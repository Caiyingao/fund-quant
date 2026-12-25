// Research orders only. Targets depend on information available at the signal close.
import { basket } from '../frontend/src/portfolioRisk.ts'
import { allocation } from './adaptive.mjs'
import assert from 'node:assert/strict'

export const codes = ['024481', '020900', '017470', '007491', '016874']
export const modes = ['base', 'hold', 'trend', 'vol', 'crowd', 'mix', 'monthly', 'defense', 'adaptive']
const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length
const round = x => Math.round(x * 100) / 100

function trendWeight(fund) {
  const [, price, fast, slow] = fund.series.at(-1)
  return price < fast && fast < slow ? 0.04 : price >= fast && fast >= slow ? 0.2 : 0.12
}

export function targets(funds, history, phase, count = 5) {
  assert(count === 4 || count === 5)
  assert.deepEqual(funds.map(f => f.code), count === 4 ? codes.slice(1) : codes)
  // Keep the fifth slot unallocated, including its share of the rank and volatility budgets.
  const env = basket(funds, history[0].broad, 20, undefined, count)
  if (!env) return null
  const adaptive = allocation(funds, history, env, phase)
  const cap = Math.max(0.2, Math.min(1, 0.25 / env.volatility))
  const ranked = [...funds].sort((a, b) => b.mom20Pct - a.mom20Pct)
  return funds.map((f, j) => {
    const { flags, hot } = history[j]
    const trend = trendWeight(f)
    const penalty = flags[1] === true || hot === true
    const rank = ranked.indexOf(f)
    const budget = env.score === null ? null : Math.min(cap, (env.score + 1) / 5)
    const crowd = penalty ? trend * 0.5 : flags[1] === null || hot === null ? null : trend
    const weak = flags[2] === true || penalty
    const mix = budget === null || flags.includes(null) || hot === null ? null
      : budget * (0.24 - 0.02 * rank) * (weak ? 0.5 : 1)
    return { trend, vol: cap / 5, crowd, mix, monthly: mix, defense: phase.stage / 500, adaptive: adaptive[j] }
  })
}

export function rebalance(rows, targets, mode, value, cash, i, entries, scale = 1, brake = 1) {
  if (!targets) return
  const buys = []
  rows.forEach((r, j) => {
    const signal = targets[j][mode]
    const target = mode === 'adaptive' ? Math.min(0.24, signal.weight * scale * brake) : signal
    if (target === null) return
    assert(target >= 0 && target <= 0.24)
    const delta = target * value - r.holding.amount
    if (Math.abs(delta) < value * 0.015) return
    // Per review, move at most four percentage points per fund. Use signal NAV for share sizing.
    const amount = Math.min(Math.abs(delta), value * 0.04)
    if (delta > 0) {
      if (mode === 'adaptive' && (!signal.buy || brake === 0.25)) return
      if (mode === 'defense' && (target < 0.1 || r.nav < r.fast)) return
      if (i >= entries[r.fund.code].unlock) buys.push({ r, amount })
    } else {
      const eligible = r.holding.freeShares + r.holding.fee05Shares
      const qty = Math.floor(Math.min(eligible, amount / r.nav) * 100 + 1e-7) / 100
      if (qty > 0) Object.assign(r, { verdict: 'sell', sellSharesNow: qty })
    }
  })
  const needed = buys.reduce((s, b) => s + b.amount, 0)
  for (const { r, amount } of buys) {
    const allowed = Math.floor(amount * Math.min(1, cash / needed) * 100) / 100
    if (allowed >= 10) {
      r.verdict = 'buy'
      r.allocation.suggestedAmount = allowed
    }
  }
}

export function statistics(curve, exposures, orders, initial) {
  const returns = curve.slice(1).map((v, i) => v / curve[i] - 1)
  const mu = mean(returns)
  const sd = returns.length > 1
    ? Math.sqrt(returns.reduce((s, x) => s + (x - mu) ** 2, 0) / (returns.length - 1)) : null
  let high = curve[0], peakAt = 0, longest = 0, trough = 0
  for (const [i, v] of curve.entries()) {
    if (v >= high) { high = v; peakAt = i }
    longest = Math.max(longest, i - peakAt)
    trough = Math.min(trough, v / high - 1)
  }
  const growth = (curve.at(-1) / curve[0]) ** (252 / returns.length) - 1
  const exits = orders.filter(o => o.side === 'sell' && o.forward10 !== null)
  const sold = new Set()
  let reentries = 0
  for (const o of orders) {
    if (o.side === 'sell') sold.add(o.code)
    else if (sold.delete(o.code)) reentries++
  }
  return { sharpe: sd ? round(Math.sqrt(252) * mu / sd) : null,
    calmar: trough < 0 ? round(growth / -trough) : null,
    longest, exposure: round(mean(exposures.slice(0, -1)) * 100),
    rebound: exits.filter(o => o.forward10 > 0).length, matureExits: exits.length, reentries,
    turnover: round(orders.reduce((s, o) => s + o.amount, 0) / initial * 100) }
}

// Diagnostic only. Fix daily exposure at the model's ex-post mean. No fees on this benchmark.
export function constantExposure(sleeve, exposure) {
  let value = 1, high = 1, worst = 0
  for (let i = 1; i < sleeve.length; i++) {
    value *= 1 + exposure / 100 * (sleeve[i] / sleeve[i - 1] - 1)
    high = Math.max(high, value)
    worst = Math.min(worst, value / high - 1)
  }
  return { gain: round(100 * (value - 1)), drawdown: round(100 * worst) }
}

export function compare(simulate, first, split, last, dates, nav) {
  function run(start, end, loss, options = {}) {
    const outcomes = modes.map(mode => simulate(mode, start, end, loss, options))
    const sleeve = dates.slice(start, end + 1).map((_, j) => mean(codes.map(c => nav(c, start + j) / nav(c, start))))
    return { start: dates[start], end: dates[end], loss, results: outcomes.map((o, i) => {
      const { orders, ...metrics } = o
      return { mode: modes[i], ...metrics, matched: constantExposure(sleeve, metrics.exposure) }
    }) }
  }
  const full = run(first, last, 0)
  const rolling = modes.map(mode => ({ mode, wins: 0, ties: 0, shallower: 0, n: 0, gains: [] }))
  for (let start = first; start + 60 <= last; start++) {
    const { results } = run(start, start + 60, 0)
    results.forEach((r, i) => {
      const row = rolling[i]
      row.n++
      row.wins += Number(r.value > results[0].value)
      row.ties += Number(r.value === results[0].value)
      row.shallower += Number(r.drawdown > results[0].drawdown)
      row.gains.push(r.gain)
    })
  }
  // Anchor at the first eligible day, no overlapping outcome windows or parameter fitting.
  const blocks = []
  for (let i = first; i + 40 <= last; i += 40) {
    const test = run(i, i + 40, 0)
    blocks.push({ start: test.start, end: test.end, gains: test.results.map(r => r.gain),
      drawdowns: test.results.map(r => r.drawdown) })
  }
  const timing = modes.map(mode => {
    const offsets = mode === 'monthly' ? 20 : ['base', 'hold'].includes(mode) ? 1 : 5
    const runs = Array.from({ length: offsets }, (_, offset) => simulate(mode, first, last, 0, { offset }))
    return { mode, count: offsets, min: Math.min(...runs.map(r => r.gain)), max: Math.max(...runs.map(r => r.gain)),
      worst: Math.min(...runs.map(r => r.drawdown)) }
  })
  // Freeze the research cutoff. Do not splice old fitted periods into the forward comparison.
  const cutoff = dates.indexOf('2026-12-23')
  const forward = cutoff >= 0 && last > cutoff ? run(cutoff, last, 0) : null
  return { blocks, timing, forward, full, early: run(first, split, 0), late: run(split, last, 0), loss: run(first, last, 0.25),
    reuse: run(first, last, 0, { reuse: true }),
    noCash: run(first, last, 0, { invested: 10000 }),
    slow: run(first, last, 0, { interval: 20 }),
    stress: run(first, last, 0, { delay: 4, friction: 0.001 }),
    rolling: rolling.map(({gains, ...r}) => ({ ...r, worst: Math.min(...gains), average: round(mean(gains)) })) }
}
