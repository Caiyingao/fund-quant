import { syncFixture } from './nav-window.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { walkForward, health, executionReview } from '../frontend/src/forward.ts'
import { parsePortfolio } from './engine.mjs'
import { reconcile } from './audit.mjs'

const report = JSON.parse(readFileSync(new URL('../frontend/public/report.json', import.meta.url)))
syncFixture(report)
const { funds, portfolio, pulse } = report
const run = walkForward(funds)
assert(run && run.folds >= 1)
assert.equal(walkForward(funds.slice(1)), null)
assert.equal(walkForward(funds.map(f => ({ ...f, series: f.series.slice(0,80) }))), null)
for (const { weights } of run.periods) {
  assert(weights.every(w => w >= 0 && w <= 0.3))
  assert(weights.reduce((a,b) => a+b,0) <= 0.900001)
}
for (const row of run.rows) assert(Number.isFinite(row.gain) && row.drawdown <= 0 && row.fees >= 0)
const flat = funds.map(f=>({...f,series:f.series.map(([d])=>[d,1])}))
assert(walkForward(flat).rows.every(r => Math.abs(r.gain) < 0.001))
for (const [k, p] of run.periods.entries()) {
  const copy = structuredClone(funds)
  for (const row of copy[0].series) if (row[0] >= p.day) row[1] *= 3
  const after = walkForward(copy).periods[k]
  assert.deepEqual(after.weights, p.weights)
  assert.deepEqual(after.orders, p.orders)
}
const f = flat[0]
const book = structuredClone(portfolio)
const entry = book.funds[f.code]
entry.executions = [{day:f.series[1][0],pricing:f.series[0][0],side:'buy',shares:110,amount:100},
  {day:f.series[1][0],pricing:f.series[0][0],side:'sell',shares:100,amount:90},
  {day:f.latest,side:'buy',shares:1,amount:1}]
const events = executionReview(flat, parsePortfolio(book)).filter(t=>t.code===f.code)
assert.deepEqual(events.map(x=>x.delta),[null,10,-10])
assert.equal(events[1].vsEqual,10)
delete entry.executions[0].pricing
assert.equal(executionReview(flat,parsePortfolio(book)).find(t=>t.amount===100).delta,null)
entry.executions[0].amount=-1
assert.throws(()=>parsePortfolio(book))
const records = Array.from({length:11},()=>({code:f.code,version:'trade-v1.0',move:2,displayMove:1,actual:1,band:0.5}))
assert.equal(health(funds,{records})[0].blendDelta,-1)
assert.equal(health(funds,{records})[0].status,'误差超限')
assert.equal(health(funds,{records:[]})[0].mae,null)
const day=funds[0].forDay
const time=t=>day+'T14:'+t+':00+08:00'
Object.assign(pulse,{session:'尾盘',source:'actions',day,generated:time('46')})
for (const row of pulse.funds) Object.assign(row,{asOf:time('45'),expires:time('55'),signal:'估算有效',tone:'hold',quality:'中',estMove:1,band:0.6,
  valuation:{move:2,asOf:time('45'),expires:time('55')}})
const first=reconcile(report,[],Date.parse(time('47')))
assert.equal(first.records[0].displayMove,2)
pulse.funds[0].valuation.move=3
assert.equal(reconcile(report,first.records,Date.parse(time('48'))).records[0].displayMove,2)
console.log('Forward validation OK',run.start,run.end,run.folds,run.robust)
