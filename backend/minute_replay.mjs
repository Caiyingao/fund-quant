// Event order: known NAVs -> clock-specific quotes -> same-day OTC NAV fill -> next-day lots.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { market, buildAllDecisions, calibrateLots, lotFeeRate } from './engine.mjs'
import { codes } from './strategies.mjs'

const { dates, paths, times, diagnostics } = JSON.parse(readFileSync(0, 'utf8'))
assert.deepEqual(Object.keys(paths), codes)
assert.deepEqual(times, ['14:00', '14:30', '14:40', '14:45', '14:50', '14:55'])
const round = (n, digits = 2) => Number(n.toFixed(digits))
const mean = a => a.reduce((s, v) => s + v, 0) / a.length
const indices = Object.fromEntries(codes.map(c => [c, new Map(paths[c].series.map((r, i) => [r[0], i]))]))
const nav = (c, d) => paths[c].series[indices[c].get(d)][1]
const complete = (c, d) => times.every(t => paths[c].history[d]?.samples[t])
const paired = dates.filter(d => codes.every(c => complete(c, d)))
const sessions = dates.filter(d => codes.every(c => paths[c].history[d]))
assert(sessions.length >= 80 && paired.length >= 0.8 * sessions.length)
const stats = (days, members) => times.map(time => {
  const errors = days.flatMap(day => members.map(c => {
    const h = paths[c].history[day]
    return Math.abs(h.actual - h.samples[time][0])
  })).sort((a, b) => a-b)
  return { time, mae: round(mean(errors), 4), p90: round(errors[Math.ceil(errors.length * 0.9)-1], 4) }
})
const funds = codes.map(code => {
  const days = dates.filter(d => complete(code, d))
  return { code, start: days[0], end: days.at(-1), count: days.length,
    hybrid: days.filter(d => paths[code].history[d].hybrid).length, results: stats(days, [code]) }
})

function simulate(days, time, loss) {
  const book = { funds: {}, cashPool: 10000, poolDraws: [] }
  let value = 50000, peak = value, drawdown = 0, proceeds = 0, buys = 0, sells = 0, pending = 0
  const start = paths[codes[0]].history[days[0]].prev
  const mature = new Date(Date.parse(start)-35*86400000).toISOString().slice(0, 10)
  for (const code of codes) {
    const shares = Math.floor(800000 / nav(code, start)) / 100
    book.cashPool += 8000 - shares * nav(code, start)
    book.funds[code] = { lots: [{ shares, cost: round(8000/(1-loss)), confirmDate: mature }], unlock: 0 }
  }
  const seed = structuredClone(book)
  for (const [i, day] of days.entries()) {
    const generated = day + 'T' + time + ':00+08:00'
    const now = Date.parse(generated)
    const session = time < '14:45' ? '盘中' : '尾盘'
    const expiry = Math.min(now+600000, Date.parse(day + 'T' + (session === '盘中' ? '14:45' : '15:00') + ':00+08:00'))
    const snapshots = []
    const view = codes.map(code => {
      const path = paths[code], h = path.history[day]
      const series = path.series.slice(0, indices[code].get(day))
      assert.equal(series.at(-1)[0], h.prev)
      assert(h.prev < day && series.length >= 59 && series.slice(-5).every(r => r[2] > 0 && r[3] > 0))
      const [estMove, band, quality] = h.samples[time] ?? [null, null, '未知']
      snapshots.push({ code, latest: h.prev, history: [], band, quality, asOf: generated, estMove,
        expires: new Date(expiry).toISOString(), signal: estMove == null ? '暂停' : '估算有效', tone: 'hold' })
      return { code, latest: h.prev, series, forDay: day, volatility: h.volatility, episodeId: h.episodeId,
        locked: i < book.funds[code].unlock, mom20Pct: round(100*(series.at(-1)[1]/series.at(-21)[1]-1)),
        triggers: { standMa20Pct: 0, cross2060Pct: null }, longMA: { dev100: null, dev250: null } }
    })
    const clock = market({ day, generated, session, funds: snapshots }, now, false)
    const rows = buildAllDecisions(view, clock, book)
    const confirm = days[i+1] ?? '9999-12-31'
    value = proceeds
    for (const r of rows) {
      const c = r.fund.code, entry = book.funds[c], h = r.holding
      entry.armed = h.netProfit >= 0 && (h.armed || h.netReturnPct >= 10)
      entry.peakProfit = entry.armed ? Math.max(h.peakProfit, h.netProfit) : 0
      entry.halfDone = entry.armed && h.halfDone
      const price = nav(c, day)
      if (r.verdict === 'pending') pending++
      if (r.verdict === 'buy') {
        const amount = r.allocation.suggestedAmount
        assert(r.isLiveDecision && amount >= 10 && amount <= book.cashPool + 0.001)
        const shares = round(amount / price)
        entry.lots = calibrateLots(entry.lots, confirm, round(h.shares + shares), round(h.cost+amount))
        book.poolDraws.push({ day, amount })
        book.cashPool -= amount
        const id = paths[c].history[confirm]?.episodeId ?? r.fund.episodeId
        const ep = h.episode.id === id ? { ...h.episode } : { id, buys: 0, addDone: false }
        if (r.dcaTier === 'strong') ep.addDone = true
        else ep.buys++
        entry.episode = { ...ep, lastNav: price, lastBuyDay: confirm }
        buys++
      } else if (r.verdict === 'sell') {
        assert(r.isLiveDecision && r.sellSharesNow > 0 && r.sellSharesNow <= h.shares)
        let left = r.sellSharesNow, fee = 0
        for (const lot of entry.lots) {
          const qty = Math.min(left, lot.shares)
          fee += qty * price * lotFeeRate(c, lot.confirmDate, day)
          left = round(left - qty)
        }
        assert.equal(left, 0)
        const cash = round(r.sellSharesNow * price) - round(fee)
        proceeds += cash
        value += cash
        const remain = round(h.shares - r.sellSharesNow)
        entry.lots = calibrateLots(entry.lots, confirm, remain, round(h.cost * remain / h.shares))
        if (!remain) Object.assign(entry, { unlock: i+3, armed: false, peakProfit: 0, halfDone: false })
        else if (r.tone === 'reduce') entry.halfDone = true
        sells++
      }
      value += entry.lots.reduce((s,l) => s+l.shares*price, 0)
    }
    value += book.cashPool
    peak = Math.max(peak, value)
    drawdown = Math.min(drawdown, (value/peak-1)*100)
  }
  const passive = seed.cashPool + codes.reduce((s,c) => s+seed.funds[c].lots[0].shares*nav(c, days.at(-1)),0)
  return { gain: round(value/500-100, 3), drawdown: round(drawdown, 3), buys, sells, pending,
    passive: round(passive/500-100, 3) }
}
function period(days, loss = 0.25) {
  const common = days.filter(d => paired.includes(d))
  const results = stats(common, codes).map(x => ({ ...x, ...simulate(days, x.time, loss) }))
  return { start: days[0], end: days.at(-1), sessions: days.length, paired: common.length, loss, results }
}
const split = Math.floor(sessions.length * 0.7)
const full = period(sessions), early = period(sessions.slice(0, split)), late = period(sessions.slice(split))
const flat = period(sessions, 0)
// Same-length, staggered portfolios expose sensitivity to the first purchase date.
// Overlapping periods are not independent observations. Count ties separately.
const rolling = { windows: 0, tied: 0, wins: times.map(() => 0) }
for (let i = 0; i + 60 <= sessions.length; i += 10) {
  const gains = times.map(time => simulate(sessions.slice(i, i+60), time, 0.25).gain)
  const best = Math.max(...gains)
  rolling.windows++
  if (gains.filter(x => x === best).length > 1) rolling.tied++
  else rolling.wins[gains.indexOf(best)]++
}
console.log(JSON.stringify({ pairedEnd: paired.at(-1), rolling, start: dates[0], end: dates.at(-1), days: dates.length, diagnostics, funds, full, early, late, flat }))
