// Read the local report, exercise synthetic clocks in memory, never write research observations.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { reconcile, evaluate } from './audit.mjs'
import { codes } from './strategies.mjs'
import { defensePath, defenseReview } from '../frontend/src/defense.ts'

const report = JSON.parse(readFileSync(new URL('../frontend/public/report.json', import.meta.url)))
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
assert.deepEqual(reconcile(report, shortLedger, Date.parse(time('15:00'))).horizons.map(h => h.count), [2, 0, 0])
const path = defensePath(funds)
for (let i = 21; i < path.length; i += 7) {
  assert.deepEqual(defensePath(funds.map(f => ({ series: f.series.slice(0, i) }))), path.slice(0, i))
}
const { matches } = defenseReview(funds)
assert(matches.every((x, i) => x.offset + 20 < path.length &&
  matches.slice(0, i).every(y => Math.abs(x.offset - y.offset) >= 20)))
console.log('Verified first snapshot, expiry, budget, code whitelist, delayed scoring and causal states')
