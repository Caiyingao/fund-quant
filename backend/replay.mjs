// Local close-based comparison. No browser, account, network calls or real orders.
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import assert from 'node:assert/strict'

const paths = JSON.parse(readFileSync(0, 'utf8'))
// Resolve Vite's extensionless local TS imports using Node 24, without a dev server.
const src = new URL('../frontend/src/', import.meta.url).href
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(src) && /^\.\/[a-z]+$/i.test(specifier)) specifier += '.ts'
    return next(specifier, context)
  },
})
const { decisionInputs, allocateDecisions } = await import(src + 'conditions.ts')
const { calibrateLots, lotFeeRate } = await import(src + 'portfolio.ts')
hook.deregister()
const codes = Object.keys(paths)
const dates = paths[codes[0]].series.map(r => r[0])
const nav = (code, i) => paths[code].series[i][1]
const cents = n => Math.round(n * 100) / 100
const first = 20, last = dates.length - 1
assert(last > first + 60)
const fundsAt = dates.map((day, i) => codes.map(code => {
  const { series, history } = paths[code]
  const { volatility, episodeId } = history[i]
  return { code, series: series.slice(0, i + 1), volatility, episodeId, latest: day,
    forDay: dates[i+1] ?? day, mom20Pct: i < 20 ? 0 : cents(100 * (nav(code, i) / nav(code, i-20) - 1)),
    longMA: { dev100: null, dev250: null }, triggers: { standMa20Pct: 0, cross2060Pct: null } }
}))

function simulate(mode, start, end, initialLoss = 0) {
  const portfolio = { funds: {}, cashPool: 10000, poolDraws: [] }
  const orders = []
  let proceeds = 0, peak = 50000, drawdown = 0, value = peak, fees = 0
  for (const code of codes) {
    const shares = cents(8000 / nav(code, start))
    const cost = cents(8000 / (1 - initialLoss))
    portfolio.funds[code] = { lots: [{ shares, cost, confirmDate: '2025-12-01' }], unlock: 0 }
    portfolio.cashPool += 8000 - shares * nav(code, start)
  }
  for (let i = start; i <= end; i++) {
    const day = dates[i]
    const funds = fundsAt[i].map(f => ({ ...f, locked: i < portfolio.funds[f.code].unlock }))
    const rows = decisionInputs(funds, { day, rows: [], status: '收盘回放' }, portfolio)
    value = proceeds + portfolio.cashPool + rows.reduce((s, r) => s + r.holding.amount, 0)
    peak = Math.max(peak, value)
    drawdown = Math.min(drawdown, (value / peak - 1) * 100)
    if (i === end || mode === 'hold') continue
    for (const row of rows) {
      const code = row.fund.code
      const h = row.holding
      const entry = portfolio.funds[code]
      // Roll the profit-protection state forward from confirmed closes alone.
      entry.armed = h.netProfit >= 0 && (h.armed || h.netReturnPct >= 10)
      entry.peakProfit = entry.armed ? Math.max(h.peakProfit, h.netProfit) : 0
      entry.halfDone = entry.armed && h.halfDone
      // Feed confirmed advice to the same allocator. No simulated intraday ticks.
      Object.assign(row, row.confirmedAdvice, { isLiveDecision: true })
      const { flags, block } = paths[code].history[i]
      const veto = mode === 'layers' ? block : mode === 'base' ? false : flags[mode]
      if (h.shares > 0 && row.dcaTier && veto) {
        row.dcaTier = null
        row.tone = 'hold'
      }
    }
    allocateDecisions(rows, portfolio, day)
    for (const r of rows) {
      const code = r.fund.code
      const h = r.holding
      const entry = portfolio.funds[code]
      const fill = i + 1
      const price = nav(code, fill)
      const confirm = dates[fill + 1] ?? '9999-12-31'
      if (r.verdict === 'buy') {
        const amount = r.allocation.suggestedAmount
        const shares = cents(amount / price)
        assert(amount > 0 && portfolio.cashPool >= amount - 0.001 && shares > 0)
        portfolio.cashPool -= amount
        portfolio.poolDraws.push({ day: dates[fill], amount })
        entry.lots = calibrateLots(entry.lots, confirm, cents(h.shares + shares), cents(h.cost + amount))
        const id = paths[code].history[fill].episodeId
        const ep = h.episode.id === id ? { ...h.episode } : { id, buys: 0, addDone: false }
        if (r.dcaTier === 'strong') ep.addDone = true
        else ep.buys++
        entry.episode = { ...ep, lastNav: amount / shares, lastBuyDay: confirm }
        orders.push({ code, day, fill: dates[fill], amount, side: h.shares ? 'add' : 'open',
          blocked: paths[code].history[i].block,
          forward10: fill + 10 <= end ? cents(100 * (nav(code, fill + 10) / price - 1)) : null })
      } else if (r.verdict === 'sell') {
        let left = r.sellSharesNow, fee = 0
        assert(left > 0 && left <= h.shares)
        for (const lot of entry.lots) {
          const take = Math.min(lot.shares, left)
          fee += take * price * lotFeeRate(code, lot.confirmDate, dates[fill])
          left = cents(left - take)
        }
        fees += cents(fee)
        proceeds += cents(price * r.sellSharesNow - fee) // outside the DCA pool
        const remain = cents(h.shares - r.sellSharesNow)
        entry.lots = calibrateLots(entry.lots, confirm, remain, cents(h.cost * remain / h.shares))
        if (!remain) Object.assign(entry, { unlock: fill + 3, armed: false, peakProfit: 0, halfDone: false })
        else if (r.sellSharesNow >= 0.3 * h.shares) entry.halfDone = true
        orders.push({ code, day, fill: dates[fill], side: 'sell' })
      }
    }
  }
  const adds = orders.filter(o => o.side === 'add')
  const mature = adds.filter(o => o.forward10 !== null)
  return { gain: cents((value / 50000 - 1) * 100), value: cents(value), drawdown: cents(drawdown),
    adds: adds.length, negative10: mature.filter(t => t.forward10 < 0).length, mature: mature.length,
    sells: orders.filter(o => o.side === 'sell').length, opens: orders.filter(o => o.side === 'open').length,
    fees: cents(fees), cash: cents(portfolio.cashPool), orders }
}
function pair(start, end, loss) {
  const base = simulate('base', start, end, loss)
  const layers = simulate('layers', start, end, loss)
  return { start: dates[start], end: dates[end], loss, base, layers }
}
const split = first + Math.floor((last - first) * 0.6)
const result = { observations: last - first + 1,
  coverage: Object.fromEntries(codes.map(c => [c, paths[c].history.slice(first).filter(h => h.block !== null).length])),
  fromFebruary: pair(0, last, 0), full: pair(first, last, 0),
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
console.log(JSON.stringify(result))
