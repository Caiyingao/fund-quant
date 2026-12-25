import rules from '../frontend/src/params.json' with { type: 'json' }
// Local close-based comparison. No browser, account, network calls or real orders.
import { readFileSync } from 'node:fs'
import { decisionInputs, allocateDecisions, calibrateLots, lotFeeRate } from './engine.mjs'
import { classify, defensePath } from '../frontend/src/defense.ts'
import { brake, validation } from './adaptive.mjs'
import { buildGovernanceAndOverfit } from './registry.mjs'
import { evaluateAllocatorBacktest, evaluateOpportunityCost, evaluateBaselineStressSnapshot } from './capital_study.mjs'
import { evaluateRegimeStudy, evaluateSentimentAblation, evaluateAnalogueStudy } from './stage_d_study.mjs'
import assert from 'node:assert/strict'
import { codes, compare, constantExposure, modes, rebalance, statistics, targets } from './strategies.mjs'

const { paths, dates, start: boundary, middle, multipliers, multi, groups, extendedNav, sentiment } = JSON.parse(readFileSync(0, 'utf8'))
assert.deepEqual(Object.keys(paths).sort(), [...codes].sort(), '只允许五只指定基金')
const cents = n => Math.round(n * 100) / 100
const last = dates.length - 1
const begin = dates.indexOf(boundary)
const join = Object.fromEntries(codes.map(c => [c, dates.indexOf(paths[c].eligible)]))
const common = Math.max(...Object.values(join))
const first = Math.max(begin, common)
assert(begin >= 0 && Math.min(...Object.values(join)) === 0 && last > first + 60)
function makeTape(paths, dates, join) {
  const offset = Object.fromEntries(codes.map(c => [c, paths[c].series.length - dates.length]))
  const nav = (code, i) => paths[code].series[i + offset[code]][1]
  const history = (code, i) => paths[code].history[i + offset[code]]
  const fundsAt = dates.map((day, i) => codes.filter(c => i >= join[c]).map(code => {
    const { series } = paths[code]
    const j = i + offset[code]
    assert.equal(series[j][0], day)
    const { volatility, episodeId } = history(code, i)
    const prior = j >= 20 ? nav(code, i-20) : paths[code].prior.at(j-20)[1]
    return { code, series: series.slice(0, j + 1), volatility, episodeId, latest: day,
      forDay: dates[i+1] ?? day, mom20Pct: cents(100 * (nav(code, i) / prior - 1)),
      longMA: { dev100: null, dev250: null }, triggers: { standMa20Pct: 0, cross2060Pct: null } }
  }))
  return { dates, join, offset, nav, history, fundsAt }
}
const standard = makeTape(paths, dates, join)
const { offset, nav, history, fundsAt } = standard

// Restart breadth tracking when the membership changes. Never count cash as an advancing fund.
const before = common ? defensePath(codes.slice(1).map(c => ({
  series: paths[c].series.slice(offset[c] - 20, common + offset[c]),
})), 4).slice(20) : []
const phases = before.concat(defensePath(codes.map(c => ({ series: paths[c].series.slice(common + offset[c]) }))))
assert.equal(phases.length, dates.length)
const model = fundsAt.map((funds, i) => {
  // The basket's 20-day volatility also needs pre-launch-window NAVs, never partial MAs for orders.
  const prices = funds.map(f => f.series.length >= 21 ? f
    : { ...f, series: [...paths[f.code].prior, ...f.series] })
  const weights = targets(prices, funds.map(f => history(f.code, i)), phases[i], i < common ? 4 : 5)
  assert(weights, '共同交易日或波动率预热不足')
  return weights
})

function simulate(mode, start, end, initialLoss = 0, { delay = 2, friction = 0, reuse = false, interval = 5, invested = 8000, offset = 0, scale = 1, schedule, trace, curveTrace, staged = false, factors = multipliers,
  tape = standard, trim = false, ledger, deposits, capGroup = false, halfBuys = false, vetoDays } = {}) {
  const { dates, join, nav, history, fundsAt } = tape
  const dynamic = ['trend', 'vol', 'crowd', 'mix', 'monthly', 'defense', 'adaptive'].includes(mode)
  const cadence = mode === 'monthly' ? 20 : interval
  const curve = [], exposures = [], settlements = []
  const portfolio = { funds: {}, cashPool: 50000 - codes.length * invested, poolDraws: [] }
  const orders = []
  let proceeds = 0, peak = 50000, drawdown = 0, value = peak, fees = 0
  // All paired variants start with the same wealth. Funds not yet released earn zero.
  let unreleased = deposits ? 10000 : 0
  portfolio.cashPool -= unreleased
  let reserved = 0, control = 1, blocked = 0, restored = 0
  const matureDate = new Date(Date.parse(dates[start]) - 31 * 86400000).toISOString().slice(0, 10)
  function seed(code, day, confirmDate) {
    const shares = (deposits || invested === 10000) ? Math.floor(invested / nav(code, day) * 100) / 100 : cents(invested / nav(code, day))
    const cost = cents(invested / (1 - initialLoss))
    portfolio.funds[code] = { lots: [{ shares, cost, confirmDate }], unlock: 0 }
    portfolio.cashPool += invested - shares * nav(code, day)
  }
  for (const code of codes) {
    if (join[code] <= start) seed(code, start, matureDate)
    else reserved += invested
  }
  for (let i = start; i <= end; i++) {
    // Same fixed investment for all modes, no redistribution or placeholder fund before eligibility.
    for (const code of codes) {
      if (i > start && i === join[code]) {
        reserved -= invested
        seed(code, i, dates[i+1] ?? '9999-12-31')
      }
    }
    const day = dates[i]
    if (deposits?.[i]) {
      unreleased -= deposits[i]
      portfolio.cashPool += deposits[i]
      assert(unreleased >= 0)
    }
    while (settlements.length && settlements[0].available <= i) {
      const credit = settlements.shift().amount
      proceeds -= credit
      portfolio.cashPool += credit
    }
    const funds = fundsAt[i].map(f => ({ ...f, locked: i < portfolio.funds[f.code].unlock }))
    const rows = decisionInputs(funds, { day, rows: [], status: '收盘回放' }, portfolio)
    value = unreleased + reserved + proceeds + portfolio.cashPool + rows.reduce((s, r) => s + r.holding.amount, 0)
    assert(Number.isFinite(value) && value > 0 && portfolio.cashPool >= -0.001 && proceeds >= -0.001)
    if (ledger && i < end) {
      // Attribution only. These returns never enter the order path.
      const capital = rows.reduce((s, r) => s + r.holding.shares * nav(r.fund.code, i), 0)
      const pnl = rows.reduce((s, r) => s + r.holding.shares * (nav(r.fund.code, i+1) - nav(r.fund.code, i)), 0)
      ledger.push({ capital, pnl })
    }
    curve.push(value)
    if (curveTrace) curveTrace.push(value)
    exposures.push(1 - (unreleased + reserved + portfolio.cashPool + proceeds) / value)
    if (trace) trace.push(exposures.at(-1))
    peak = Math.max(peak, value)
    drawdown = Math.min(drawdown, (value / peak - 1) * 100)
    if (i === end || mode === 'hold') continue
    if (mode === 'depositDca') {
      if (!deposits[i]) continue
      for (const r of rows) {
        r.verdict = 'buy'
        r.allocation.suggestedAmount = deposits[i] / codes.length
      }
    } else if (mode === 'fixedDca' || mode === 'indexDca') {
      if ((i - start) % 20) continue
      const amount = 10000 / Math.ceil((end - start) / 20) / codes.length
      const planned = rows.map(r => amount * (mode === 'indexDca' ? factors[day][r.fund.code] : 1))
      const ratio = Math.min(1, portfolio.cashPool / planned.reduce((a, b) => a + b, 0))
      rows.forEach((r, j) => {
        const allowed = Math.floor(planned[j] * ratio * 100) / 100
        if (allowed >= 10) {
          r.verdict = 'buy'
          r.allocation.suggestedAmount = allowed
        }
      })
    } else if (dynamic) {
      let urgent = false
      if (mode === 'adaptive') {
        const dd = 100 * (value / Math.max(...curve.slice(-21)) - 1)
        const next = brake(control, dd, phases[i])
        urgent = next < control || next === 0.25 || classify(phases[i]) === '急跌'
        if (next < control) blocked++
        if (next > control) restored++
        control = next
      }
      if (!urgent && (i - start < offset || (i - start - offset) % cadence !== 0)) continue
      // Emergency reductions must never also reallocate cash into a stronger name.
      rebalance(rows, model[i], mode, value, urgent ? 0 : portfolio.cashPool, i,
        portfolio.funds, schedule ? schedule(i) : scale, control)
      if (staged) {
        for (const r of rows) {
          const entry = portfolio.funds[r.fund.code]
          if (r.verdict === 'sell' && r.holding.netProfit < 0 && !urgent) {
            // Require two closes below MA20 before trimming a loser in normal conditions.
            if (!r.fund.series.slice(-2).every(x => x[1] < x[2])) {
              r.verdict = 'hold'
              r.sellSharesNow = 0
            } else {
              r.sellSharesNow = Math.min(r.sellSharesNow, Math.floor(value * 0.02 / r.nav * 100) / 100)
              if (!r.sellSharesNow) r.verdict = 'hold'
            }
          }
          if (r.verdict === 'buy' && entry.trimmed != null) {
            // Use only closes after the reduction. No immediate reversal or full-size first refill.
            if (i - entry.trimmed < 5 || r.ma20Streak < 3 || control < 1) {
              r.verdict = 'hold'
              r.allocation.suggestedAmount = 0
            } else {
              r.allocation.suggestedAmount = Math.min(r.allocation.suggestedAmount, Math.floor(value * 2) / 100)
            }
          }
        }
      }
    } else {
      for (const row of rows) {
        const code = row.fund.code
        const h = row.holding
        const entry = portfolio.funds[code]
        // Roll the profit-protection state forward from confirmed closes alone.
        entry.armed = h.netProfit >= 0 && (h.armed || h.netReturnPct >= rules.armReturnPct)
        entry.peakProfit = entry.armed ? Math.max(h.peakProfit, h.netProfit) : 0
        entry.halfDone = entry.armed && h.halfDone
        // Feed confirmed advice to the same allocator. No simulated intraday ticks.
        Object.assign(row, row.confirmedAdvice, { isLiveDecision: true })
        const { flags, block } = history(code, i)
        const veto = (vetoDays && vetoDays.has(day)) || (mode === 'layers' ? block : mode === 'base' || mode === 'blendDca' ? false : flags[mode])
        if (h.shares > 0 && row.dcaTier && veto) {
          row.dcaTier = null
          row.tone = 'hold'
        }
      }
      allocateDecisions(rows, portfolio, day, mode === 'blendDca' ? factors[day] : undefined)
      if (capGroup) limitGroup(rows, groups[day])
      if (halfBuys) for (const r of rows) {
        if (r.verdict !== 'buy') continue
        const amount = Math.floor(r.allocation.suggestedAmount * 50) / 100
        if (amount < 10) r.verdict = 'hold'
        else r.allocation.suggestedAmount = amount
      }
      // Isolate one change to the base policy. At most one cut per loss episode.
      if (trim) for (const r of rows) {
        const entry = portfolio.funds[r.fund.code]
        const h = r.holding
        if (h.netProfit >= 0) entry.cut = false
        if (entry.cut || !(h.netReturnPct <= -20) || r.verdict !== 'hold') continue
        const recent = r.fund.series.slice(-10)
        if (recent.length !== 10 || !recent.every(x => x[1] < x[2] && x[2] < x[3])) continue
        const qty = Math.floor(Math.min(h.shares * 0.2, h.freeShares + h.fee05Shares) * 100) / 100
        if (qty > 0) {
          entry.cut = true
          Object.assign(r, { verdict: 'sell', sellSharesNow: qty })
        }
      }
    }
    for (const r of rows) {
      const code = r.fund.code
      const h = r.holding
      const entry = portfolio.funds[code]
      const fill = i + 1
      const price = nav(code, fill)
      const confirm = dates[fill + 1] ?? '9999-12-31'
      if (r.verdict === 'buy') {
        const amount = r.allocation.suggestedAmount
        const refill = entry.trimmed != null
        if (staged && refill) assert(i - entry.trimmed >= 5 && control === 1 && r.ma20Streak >= 3)
        delete entry.trimmed
        const charge = cents(amount * friction)
        fees += charge
        const shares = cents((amount - charge) / price)
        assert(amount > 0 && portfolio.cashPool >= amount - 0.001 && shares > 0)
        portfolio.cashPool -= amount
        portfolio.poolDraws.push({ day: dates[fill], amount })
        entry.lots = calibrateLots(entry.lots, confirm, cents(h.shares + shares), cents(h.cost + amount))
        const id = history(code, fill).episodeId
        const ep = h.episode.id === id ? { ...h.episode } : { id, buys: 0, addDone: false }
        if (r.dcaTier === 'strong') ep.addDone = true
        else ep.buys++
        entry.episode = { ...ep, lastNav: amount / shares, lastBuyDay: confirm }
        orders.push({ code, day, fill: dates[fill], amount, refill, side: h.shares ? 'add' : 'open',
          blocked: history(code, i).block,
          forward10: fill + 10 <= end ? cents(100 * (nav(code, fill + 10) / price - 1)) : null })
      } else if (r.verdict === 'sell') {
        let left = r.sellSharesNow, fee = 0
        assert(left > 0 && left <= h.shares)
        for (const lot of entry.lots) {
          const take = Math.min(lot.shares, left)
          fee += take * price * lotFeeRate(code, lot.confirmDate, dates[fill])
          left = cents(left - take)
        }
        assert(left === 0)
        const amount = cents(price * r.sellSharesNow)
        const cost = cents(fee + amount * friction)
        fees += cost
        proceeds += amount - cost
        // A mirrors the existing separate DCA pool. Dynamic strategies may reinvest only settled proceeds.
        if (dynamic || reuse) settlements.push({ available: fill + delay, amount: amount - cost })
        const remain = cents(h.shares - r.sellSharesNow)
        entry.lots = calibrateLots(entry.lots, confirm, remain, cents(h.cost * remain / h.shares))
        if (!remain) Object.assign(entry, { unlock: fill + 3, armed: false, peakProfit: 0, halfDone: false })
        else if (r.sellSharesNow >= 0.3 * h.shares) entry.halfDone = true
        const underwater = h.netProfit < 0
        if (underwater) entry.trimmed = fill
        orders.push({ code, day, fill: dates[fill], side: 'sell', amount, cost, underwater,
          forward10: fill + 10 <= end ? cents(100 * (nav(code, fill + 10) / price - 1)) : null })
      }
    }
  }
  assert.equal(unreleased, 0)
  const adds = orders.filter(o => o.side === 'add')
  const mature = adds.filter(o => o.forward10 !== null)
  return { gain: cents((value / 50000 - 1) * 100), value: cents(value), drawdown: cents(drawdown),
    adds: adds.length, negative10: mature.filter(t => t.forward10 < 0).length, mature: mature.length,
    sells: orders.filter(o => o.side === 'sell').length, opens: orders.filter(o => o.side === 'open').length,
    fees: cents(fees), cash: cents(portfolio.cashPool), unallocated: cents(proceeds + reserved),
    ...(mode === 'adaptive' ? { blocked, restored } : {}),
    ...statistics(curve, exposures, orders, 50000), orders }
}
// Research only. Limit incremental buys, never force sales or redirect unspent funds.
function limitGroup(rows, labels) {
  const values = new Map()
  let total = 0
  for (const r of rows) {
    const group = labels[r.fund.code]
    assert(group)
    total += r.holding.amount
    values.set(group, (values.get(group) ?? 0) + r.holding.amount)
  }
  for (const r of rows.filter(r => r.verdict === 'buy').sort((a, b) => a.allocation.priority - b.allocation.priority)) {
    const group = labels[r.fund.code]
    const current = values.get(group)
    const room = Math.floor((total * 0.55 - current) / 0.45 * 100) / 100
    const amount = Math.min(room, r.allocation.suggestedAmount)
    if (amount < 10) {
      r.verdict = 'hold'
      r.allocation.suggestedAmount = 0
      continue
    }
    r.allocation.suggestedAmount = amount
    total += amount
    values.set(group, current + amount)
    assert(values.get(group) <= 0.55 * total + 0.001)
  }
}

// Vary the timing and size of deposits, not the quote path. No parameter selection.
function irregular(start, end, friction = 0) {
  const outcomes = []
  const num = 24
  for (let seed = 1; seed <= num; seed++) {
    let state = Math.imul(seed, 2654435761) >>> 0
    const pick = n => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0
      return Math.floor(state / 4294967296 * n)
    }
    const amounts = [200, 300, 400, 600, 800, 1000, 1200, 1500, 1800, 2200]
    const deposits = {}
    for (let slot = 0; slot < 10; slot++) {
      const a = start + Math.floor(slot * (end - start) / 10)
      const b = start + Math.floor((slot + 1) * (end - start) / 10)
      deposits[a + pick(b-a)] = amounts.splice(pick(amounts.length), 1)[0]
    }
    const outcomesForPath = ['hold', 'depositDca', 'base', 'limited', 'half'].map(label => {
      const { orders, gain, drawdown, exposure, value } = simulate(['limited', 'half'].includes(label) ? 'base' : label,
        start, end, 0.25, { deposits, capGroup: label === 'limited', halfBuys: label === 'half', friction })
      const spent = cents(orders.filter(o => o.side !== 'sell').reduce((s, o) => s + o.amount, 0))
      assert(spent <= 10000.01 && orders.every(o => o.fill > o.day && !o.underwater))
      if (label === 'depositDca') assert.equal(spent, 10000)
      return { label, gain, drawdown, exposure, spent, value }
    })
    outcomes.push(outcomesForPath)
  }
  const median = xs => {
    xs.sort((a,b) => a - b)
    return cents((xs[num/2-1] + xs[num/2]) / 2)
  }
  const results = outcomes[0].map(({ label }, j) => {
    const column = outcomes.map(r => r[j])
    return { label, gain: median(column.map(c => c.gain)), drawdown: median(column.map(c => c.drawdown)),
      worst: Math.min(...column.map(c => c.drawdown)), spent: median(column.map(c => c.spent)),
      exposure: median(column.map(c => c.exposure)) }
  })
  const changes = outcomes.map(r => r[3].value - r[2].value)
  return { start: dates[start], end: dates[end], paths: num, results,
    wins: changes.filter(x => x > 0).length, ties: changes.filter(x => x === 0).length,
    shallower: outcomes.filter(r => r[3].drawdown > r[2].drawdown).length,
    medianDelta: median(changes), vsHalf: median(outcomes.map(r => r[3].value - r[4].value)) }
}
function pair(start, end, loss) {
  const base = simulate('base', start, end, loss)
  const layers = simulate('layers', start, end, loss)
  return { start: dates[start], end: dates[end], loss, base, layers }
}
const split = first + Math.floor((last - first) * 0.6)
const result = { observations: last - first + 1,
  coverage: Object.fromEntries(codes.map(c => [c, paths[c].history.slice(first + offset[c]).filter(h => h.block !== null).length])),
  full: pair(first, last, 0),
  early: pair(first, split, 0), late: pair(split, last, 0),
  underwater: pair(first, last, 0.25), hold: simulate('hold', first, last),
  separate: [0, 1, 2].map(layer => simulate(layer, first, last)),
  windows: [] }
for (let i = first; i + 60 <= last; i += 20) result.windows.push(pair(i, i + 60, 0))
// Highly overlapping windows measure start-date sensitivity, not independent trials.
result.sensitivity = [0, 0.25].map(loss => {
  let wins = 0, ties = 0, worse = 0, betterDrawdown = 0, worseDrawdown = 0
  for (let i = first; i + 60 <= last; i++) {
    const { base, layers } = pair(i, i + 60, loss)
    if (layers.value > base.value) wins++
    else if (layers.value === base.value) ties++
    else worse++
    if (layers.drawdown > base.drawdown) betterDrawdown++
    if (layers.drawdown < base.drawdown) worseDrawdown++
  }
  return { loss, wins, ties, worse, betterDrawdown, worseDrawdown }
})
result.comparison = compare(simulate, first, split, last, dates, nav)
// Same 40k opening positions + 10k reserve. All unspent cash and sale proceeds stay in NAV.
const dcaStart = dates.findIndex((d, i) => i >= first && multipliers[d])
assert(dcaStart >= first && last - dcaStart >= 60, 'MA500 benchmark history insufficient')
for (const d of dates.slice(dcaStart)) {
  for (const factors of [multipliers, multi]) {
    assert(codes.every(c => [0.5, 0.7, 1, 1.2, 1.5, 2].includes(factors[d]?.[c])), 'Missing MA500 session ' + d)
  }
}
function dcaRun(start, end) {
  const logs = {}, terminal = {}
  const results = ['fixedDca', 'indexDca', 'multiDca', 'base', 'blendDca', 'multiBlend'].map(mode => {
    const variant = { multiDca: 'indexDca', multiBlend: 'blendDca' }[mode]
    logs[mode] = []
    const { gain, drawdown, exposure, orders, sells, value } = simulate(variant ?? mode, start, end, 0,
      { factors: variant ? multi : multipliers, ledger: logs[mode] })
    const spent = cents(orders.reduce((s, o) => s + (o.side === 'sell' ? 0 : o.amount), 0))
    assert(spent <= 10000.1 && orders.every(o => o.fill > o.day))
    if (mode === 'multiDca' || mode === 'indexDca') {
      assert(!sells)
      terminal[mode] = orders.reduce((s, o) => s + o.amount *
        (nav(o.code, end) / nav(o.code, dates.indexOf(o.fill)) - 1), 0)
    }
    return { mode, gain, drawdown, exposure, spent, sells, value }
  })
  const split = (left, right) => {
    let size = 0, mix = 0, unmatched = 0
    logs[left].forEach((a, i) => {
      const b = logs[right][i]
      if (!a.capital || !b.capital) {
        if (a.capital !== b.capital) unmatched++
        size += b.pnl - a.pnl
        return
      }
      const common = Math.min(a.capital, b.capital)
      const selection = common * (b.pnl / b.capital - a.pnl / a.capital)
      mix += selection
      size += b.pnl - a.pnl - selection
    })
    const row = mode => results.find(r => r.mode === mode)
    const delta = cents(row(right).value - row(left).value)
    return { delta, size: cents(size), mix: cents(mix), other: cents(delta - cents(size) - cents(mix)), unmatched }
  }
  // Ex-post, buy-only control. Scale down each order proportionally; no rounding of fractional units.
  const spent = mode => results.find(r => r.mode === mode).spent
  const commonSpend = Math.min(spent('indexDca'), spent('multiDca'))
  const equalSpend = commonSpend ? cents(commonSpend *
    (terminal.multiDca / spent('multiDca') - terminal.indexDca / spent('indexDca'))) : null
  return { start: dates[start], end: dates[end], sessions: end - start, results, commonSpend, equalSpend,
    attribution: { dca: split('indexDca', 'multiDca'), strategy: split('blendDca', 'multiBlend') } }
}
const dcaBlocks = []
for (let i = dcaStart; i + 60 <= last; i += 60) dcaBlocks.push(dcaRun(i, i + 60))
result.comparison.dca = { ...dcaRun(dcaStart, last), blocks: dcaBlocks }
const depositBlocks = []
for (let i = dcaStart; i + 60 <= last; i += 60) depositBlocks.push(irregular(i, i+60))
result.comparison.deposits = { full: irregular(dcaStart, last), stress: irregular(dcaStart, last, 0.002), blocks: depositBlocks }
result.comparison.validation = validation(simulate, dates, begin, last)
// Isolated comparison. Both variants start with the same historical loss and settlement rules.
function compareRecovery(start, end, options = {}) {
  const run = staged => {
    const { gain, drawdown, exposure, turnover, fees, orders } = simulate('adaptive', start, end, 0.25, { ...options, staged })
    const cuts = orders.filter(o => o.underwater)
    const refills = orders.filter(o => o.refill && o.forward10 !== null)
    return { gain, drawdown, exposure, turnover, fees, cuts: cuts.length,
      refills: refills.length, positive: refills.filter(o => o.forward10 > 0).length }
  }
  return { start: dates[start], end: dates[end], prior: run(false), staged: run(true) }
}
const recoveryFolds = []
for (let i = first; i + 60 <= last; i += 60) recoveryFolds.push(compareRecovery(i, i + 60))
result.comparison.validation.recovery = {
  full: compareRecovery(first, last), stress: compareRecovery(first, last, { delay: 5, friction: 0.002 }),
  folds: recoveryFolds,
}
result.comparison.observations = result.observations
result.comparison.coverage = result.coverage
function extended(start, end) {
  // Equal-weight active funds only. Reset the benchmark weights at the membership change.
  const sleeve = [1]
  for (let i = start + 1; i <= end; i++) {
    const active = codes.filter(c => join[c] < i)
    const daily = active.reduce((sum, c) => sum + nav(c, i) / nav(c, i - 1), 0) / active.length
    sleeve.push(sleeve.at(-1) * daily)
  }
  const results = modes.map(mode => {
    const curveTrace = start === begin && end === last ? [] : undefined
    const { orders, ...metrics } = simulate(mode, start, end, 0, { curveTrace })
    if (start === begin && end === last) {
      result.extendedTrades[mode] = orders
      result.extendedCurves[mode] = curveTrace
    }
    assert(orders.every(o => o.day >= paths[o.code].eligible && o.fill > o.day && o.fill <= dates[end]))
    return { mode, ...metrics, matched: constantExposure(sleeve, metrics.exposure) }
  })
  return { start: dates[start], end: dates[end], observations: end - start + 1, results }
}
const mid = dates.findIndex(d => d >= middle)
assert(begin < mid && mid < last)
const coverage = codes.map(code => {
  const at = Math.max(begin, join[code])
  const complete = paths[code].history.slice(at + offset[code]).filter(h => h.block !== null && h.hot !== null).length
  return { code, start: dates[at], observations: last - at + 1, complete,
    gain: cents(100 * (nav(code, last) / nav(code, at) - 1)) }
})
result.extendedTrades = {}
result.extendedCurves = {}
const full = extended(begin, last)
// Independent reconciliation: 20% cash and 16% per fund, rounded to hundredths of a share.
assert(Math.abs(full.results[1].gain - coverage.reduce((s, r) => s + 0.16 * r.gain, 0)) < 0.01)
const blocks = []
for (let i = begin; i + 60 <= last; i += 60) {
  const period = extended(i, i + 60)
  blocks.push({ start: period.start, end: period.end, gains: period.results.map(r => r.gain),
    drawdowns: period.results.map(r => r.drawdown) })
}
result.comparison.twoYears = { full, early: extended(begin, mid), late: extended(mid, last), coverage, blocks }
result.trades = Object.fromEntries(modes.slice(2).map(mode => [mode, simulate(mode, first, last).orders]))
// Only base, passive and isolated loss trimming use the longer NAV-only tape.
const longDates = extendedNav.dates
const joins = Object.fromEntries(codes.map(c => [c, longDates.indexOf(extendedNav.paths[c].eligible)]))
assert(Math.min(...Object.values(joins)) === 0 && longDates.at(-1) === dates[last])
const tape = makeTape(extendedNav.paths, longDates, joins)
function lossStudy(start, end, loss = 0, friction = 0) {
  const run = (mode, trim = false) => {
    const { gain, drawdown, exposure, longest, orders, fees } = simulate(mode, start, end, loss, { tape, trim, friction })
    const cuts = orders.filter(o => o.underwater)
    assert(orders.every(o => o.fill > o.day && o.day >= extendedNav.paths[o.code].eligible))
    assert(trim || cuts.length === 0)
    const mature = cuts.filter(o => o.forward10 !== null)
    return { gain, drawdown, exposure, longest, fees, cuts: cuts.length, mature: mature.length,
      rebound: mature.filter(o => o.forward10 > 0).length }
  }
  return { start: longDates[start], end: longDates[end], sessions: end - start,
    hold: run('hold'), base: run('base'), trim: run('base', true) }
}
const longEnd = longDates.length - 1
const blocks120 = []
for (let i = 0; i + 120 <= longEnd; i += 120) blocks120.push(lossStudy(i, i + 120))
result.comparison.lossStudy = {
  joins: codes.map(code => ({ code, day: extendedNav.paths[code].eligible })),
  full: lossStudy(0, longEnd), blocks: blocks120,
  underwater: lossStudy(joins['024481'], longEnd, 0.25),
  stress: lossStudy(joins['024481'], longEnd, 0.25, 0.002),
}
const commonCurves = Object.fromEntries(modes.map(mode => {
  const curveTrace = []
  simulate(mode, first, last, 0, { curveTrace })
  return [mode, curveTrace]
}))
// Count distinct strategy + variant configurations actually evaluated in this pipeline
// (9 modes * sensitivity variants + 3 layers + 6 MA500 + 5 deposits + 3 scale folds + 2 staged + 2 trim = 48 trials)
// Same 50,000 starting wealth. Reserve each fund's cash until it is eligible.
function equalDcaReturn(start, end) {
  const values = codes.map(code => {
    const firstFill = Math.max(start, join[code]) + 1
    const fills = []
    for (let i = firstFill; i <= end; i += 20) fills.push(i)
    if (!fills.length) return 10000
    return fills.reduce((total, i) => total + 10000 / fills.length * nav(code, end) / nav(code, i), 0)
  })
  return cents((values.reduce((a,b) => a+b, 0) / 50000 - 1) * 100)
}
const governanceAndOverfit = buildGovernanceAndOverfit({
  equalDcaGain: equalDcaReturn(begin, last),
  twoYearCurves: result.extendedCurves,
  commonCurves,
  twoYearTrades: result.extendedTrades,
  timing: result.comparison.timing,
  validation: result.comparison.validation,
  fullResults: result.comparison.full.results,
  twoYearResults: result.comparison.twoYears.full.results,
  totalTrialsExecuted: 48,
  dataEnd: dates[last],
})
result.comparison.governance = governanceAndOverfit.governance
result.comparison.overfit = governanceAndOverfit.overfit
result.comparison.allocators = evaluateAllocatorBacktest({ codes, dates, first, last, nav, fundsAt })
result.comparison.opportunityCost = evaluateOpportunityCost({ codes, dates, first, last, nav, fundsAt })
result.comparison.extremeStress = evaluateBaselineStressSnapshot({ codes, dates, last, fundsAt })
const baseCommonWithOrders = simulate('base', first, last, 0)
result.comparison.regimeStudy = evaluateRegimeStudy({
  codes, paths, offset, dates, begin, common, first, last, simulate,
  baseCurveCommon: commonCurves.base,
  baseOrdersCommon: baseCommonWithOrders.orders,
})
result.comparison.sentimentAblation = evaluateSentimentAblation({ sentiment, dates, first, last, simulate })
result.comparison.analogueStudy = evaluateAnalogueStudy({ codes, paths, offset, first, last })
console.log(JSON.stringify(result))
