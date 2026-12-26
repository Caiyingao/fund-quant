import { syncFixture } from './nav-window.mjs'
// Read the local report, exercise synthetic clocks in memory, never write research observations.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { observe } from '../frontend/src/portfolioRisk.ts'
import { reconcile, evaluate, refreshTail, evidence } from './audit.mjs'
import { codes } from './strategies.mjs'
import { allocation, brake } from './adaptive.mjs'
import { classify, defensePath, defenseReview } from '../frontend/src/defense.ts'

const report = JSON.parse(readFileSync(new URL('../frontend/public/report.json', import.meta.url)))
syncFixture(report)
const { funds, pulse } = report
const day = funds[0].forDay
const time = t => day + 'T' + t + ':00+08:00'
const now = Date.parse(time('14:50'))
Object.assign(pulse, { day, generated: time('14:45'), session: '尾盘' })
for (const row of pulse.funds) {
  Object.assign(row, { signal: '估算有效', tone: 'hold', asOf: time('14:45'), expires: time('14:55'),
    quality: '中', band: 0.6, estMove: -1 })
}
report.portfolio.cashPool = 0
const fresh = structuredClone(pulse)
const delayed = structuredClone(report)
delayed.pulse.session = '已收盘'
delayed.pulse.day = funds[0].latest
assert.equal(refreshTail(delayed, now, () => JSON.stringify({ ...fresh, source: 'local' }), () => now), '本机补算')
assert(evaluate(delayed, report.portfolio, now).rows.every(r => r.isLiveDecision))
assert.equal(refreshTail(delayed, now, () => { throw Error() }), 'Pages')
delayed.pulse.session = '盘中'
assert.equal(refreshTail(delayed, now, () => JSON.stringify({ ...fresh, source: 'local' }), () => Date.parse(time('15:00'))), '本机补算无有效行情')
assert.equal(delayed.pulse.session, '盘中')
const first = reconcile(report, [], now)
assert.deepEqual(first.records.map(r => r.code), codes)
assert(first.records.every(r => r.verdict !== 'buy' && r.move === -1))
assert.equal(first.count, 0)
assert.equal(reconcile(report, [], Date.parse(time('15:00'))).days, 0)
assert(evaluate(report, report.portfolio, Date.parse(time('14:55'))).rows.every(r => r.verdict === 'pending'))
pulse.funds[0].estMove = 2
assert.deepEqual(reconcile(report, first.records, now).records, first.records)
pulse.funds[1].quality = '低'
pulse.funds[2].asOf = time('14:41')
const stale = reconcile(report, [], now)
assert(stale.records.slice(1, 3).every(r => r.move === null && r.verdict === 'pending'))
const duplicate = structuredClone(report)
duplicate.pulse.funds[1].code = codes[0]
assert.throws(() => evaluate(duplicate, report.portfolio, now))

const mature = funds[0].series.at(-21)[0]
const ledger = first.records.map((r, i) => ({ ...r, day: mature, verdict: ['buy', 'sell', 'hold', 'pending', 'hold'][i] }))
const closed = reconcile(report, ledger, Date.parse(time('15:00')))
assert.equal(closed.count, 5)
for (const [i, h] of closed.horizons.entries()) {
  assert.equal(h.count, 2)
  const diff = closed.recent[0].forward[i] - closed.recent[1].forward[i]
  assert(Math.abs(h.mean - diff / 2) < 0.001)
}
const shortLedger = ledger.map(r => ({ ...r, day: funds[0].series.at(-6)[0] }))
assert.deepEqual(reconcile(report, shortLedger, Date.parse(time('15:00'))).horizons.map(h => h.count), [2, 2, 0, 0])
assert.deepEqual(closed.horizons.map(h => h.days), [1, 5, 10, 20])
// The 20-day scorecard can legitimately exclude a signal already 20 sessions old.
assert(closed.daily.length <= 20)
const shortReview = reconcile(report, shortLedger, Date.parse(time('15:00')))
assert(shortReview.daily.some(d => d.day === shortLedger[0].day && d.rows.length === 5 && d.valid === 4))
const flat = { series: Array.from({ length: 106 }, () => ['', 1, 1, 1]) }
const scores = { count: 10, mae: 0.6, outside: 1 }
assert.equal(evidence(flat, scores).count, 10)
assert.equal(evidence(flat, { ...scores, count: 9 }).level, '样本不足')
assert.equal(evidence(flat, { ...scores, outside: 3 }).level, '误差偏大')
const baskets = funds.map(f => ({ code: f.code, risk: { day: funds[0].latest, broad: [], quarter: '2026-09-30',
  stocks: [{ symbol: 'same', name: '共同', weight: 10 }, { symbol: f.code, name: '独有', weight: 5 }] } }))
const risk = observe(funds.map(f => ({ ...f, series: funds[0].series })), baskets, [100, 100, 100, 100, 100])
assert.equal(risk.concentration.sharedWeight, 10)
assert.equal(risk.concentration.shockLoss, 2.5)
assert.equal(risk.concentration.covered, 15)
assert.equal(risk.concentration.top.length, 1)
const path = defensePath(funds)
for (let i = 21; i < path.length; i += 7) {
  assert.deepEqual(defensePath(funds.map(f => ({ series: f.series.slice(0, i) }))), path.slice(0, i))
}
const { matches } = defenseReview(funds)
assert(matches.every((x, i) => x.offset + 20 < path.length &&
  matches.slice(0, i).every(y => Math.abs(x.offset - y.offset) >= 20)))
console.log('Verified first snapshot, expiry, budget, code whitelist, delayed scoring and causal states')

assert.deepEqual(closed.byFund.map(r => r.actions), [1, 1, 0, 0, 0])
assert.equal(closed.byFund.reduce((s, r) => s + r.correct, 0), closed.horizons[2].positive)
assert.equal(reconcile(report, [...ledger, ...ledger], Date.parse(time('15:00'))).count, 5)
assert.equal(reconcile(report, shortLedger, Date.parse(time('15:00'))).byFund[0].actions, 0)
const soft = { shock: 0, breadth: 3, ret5: 1, dd: -1, rebound: 0, strong: 0 }
assert.equal(classify(soft), '震荡')
assert.equal(classify({ ...soft, ret5: -10 }), '急跌')
assert.equal(classify({ ...soft, breadth: 1, ret5: -1 }), '下行')
assert.equal(classify({ ...soft, strong: 3 }), '上行')
assert.equal(brake(1, -7, soft), 0.5)
assert.equal(brake(0.5, -12, soft), 0.25)
assert.equal(brake(0.25, 0, soft), 0.25)
assert.equal(brake(0.25, -4, { ...soft, rebound: 3 }), 0.5)
assert.equal(brake(0.5, -4, { ...soft, strong: 5 }), 1)
const prices = funds.map(f => ({ ...f, series: [['2026-01-01', 2, 1, 1]] }))
const data = funds.map(f => ({ volatility: f.volatility, flags: [false, false, false], hot: false }))
const allowed = () => allocation(prices, data, { score: 4, volatility: 0.3 }, { ...soft, rebound: 3 })
assert(allowed().every(t => t.buy))
data[0].hot = null
data[1].flags[2] = null
assert.deepEqual(allowed().map(t => t.buy), [false, false, true, true, true])
console.log('Verified per-fund evaluation, deduplication, missing inputs and risk recovery')

import { closeSignal, ladderLimits, priceZone } from '../frontend/src/zones.ts'
const zoneRows = evaluate(report, report.portfolio, now).rows
assert.equal(zoneRows.length, 5)
for (const row of zoneRows) {
  const saved = structuredClone(row)
  const z = priceZone(row)
  assert(z && z.index >= 0 && z.index <= 4)
  const prev = row.fund.series.slice(-59).map(v => v[1])
  assert(closeSignal([...prev,z.low.value]).dip)
  assert(!closeSignal([...prev,z.low.value+0.0001]).dip)
  assert(Math.abs(z.ma.change - 100*(prev.slice(-19).reduce((a,b)=>a+b,0)/19/row.nav-1))<0.006)
  assert.deepEqual(ladderLimits(row, 1e6, 10000, 0),{probe:0,stable:0,strong:0})
  assert.deepEqual(ladderLimits(row, row.holding.cost, 10000, 3000),{probe:0,stable:0,strong:0})
  assert.deepEqual(row, saved)
  const sample = structuredClone(row)
  sample.holding.episode.lastBuyDay = sample.fund.forDay
  assert(priceZone(sample).cooldown > 0)
  Object.assign(sample.holding,{cost:100,netValue:120,shares:100,netProfit:20,peakProfit:30,halfDone:false})
  sample.confirmedAdvice.state='ARMED'
  assert(Math.abs(priceZone(sample).protect.half.value - sample.nav*115/120)<0.0001)
  sample.holding.shares=0
  assert.equal(priceZone(sample).protect,null)
  sample.fund.series=sample.fund.series.slice(-10)
  assert.equal(priceZone(sample),null)
}
console.log('Verified five price bands, adjacent NAV ticks, cooldown, protection and simulation isolation')
