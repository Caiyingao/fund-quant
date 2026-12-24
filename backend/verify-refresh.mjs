// Offline fixtures only. Never use a GitHub token or issue network requests.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { market, buildAllDecisions } from './engine.mjs'
import { rememberEstimates } from './audit.mjs'
const { reportInterval } = await import('../frontend/src/report.ts')
import { usePortfolio, retryTime } from '../frontend/src/portfolio.ts'

const report = JSON.parse(readFileSync(new URL('../frontend/public/report.json', import.meta.url)))
const { funds, pulse, portfolio } = report
const day = funds[0].forDay
const stamp = time => day + 'T' + time + ':00+08:00'
const at = time => Date.parse(stamp(time))
assert.equal(reportInterval(at('10:00')), 60000)
assert.equal(reportInterval(at('12:00')), 300000)
assert.equal(reportInterval(at('14:50')), 30000)

for (const f of funds) f.forDay = day
Object.assign(pulse, { day, session: '盘中', generated: stamp('11:15') })
for (const s of pulse.funds) {
  delete s.closeEstimate
  delete s.lastAdvice
  delete s.lastEstimate
  Object.assign(s, { asOf: stamp('11:15'), expires: stamp('11:25'), signal: '估算有效',
    tone: 'hold', quality: '中', band: 0.7, estMove: 1.23 })
}
const decide = (time, problem = '') => buildAllDecisions(funds, market(pulse, at(time), false, problem), portfolio)
const paused = rows => assert(rows.every(r => r.verdict === 'pending' && !r.isLiveDecision &&
  r.sellSharesNow === 0 && r.allocation.suggestedAmount === 0 && r.estDayProfit === null))
assert(decide('11:16').every(r => r.isLiveDecision))
const restricted = decide('11:16', '持仓读取受限')
paused(restricted)
assert(restricted.every(r => r.changePct === 1.23 && r.plainHint.includes('受限')))
for (const t of ['11:25', '12:00', '13:01', '14:50', '15:00']) {
  const rows = decide(t)
  paused(rows)
  assert(rows.every(r => r.guide?.hint))
  assert(rows.every(r => r.changeLabel.includes('上次估算 11:15')))
}
const saved = rememberEstimates(report, {})
assert.equal(Object.keys(saved).length, 5)
for (const r of decide('15:01')) {
  if (saved[r.fund.code].advice) assert(r.guide.previous.startsWith('11:15 盘中记录'))
}
Object.assign(pulse, { session: '午休', generated: stamp('12:00') })
for (const s of pulse.funds) {
  delete s.asOf
  delete s.expires
  Object.assign(s, { tone: 'pause', signal: '暂停', estMove: null, reason: '午休' })
}
assert.deepEqual(rememberEstimates(report, saved), saved)
assert(decide('12:05').every(r => r.changePct === 1.23 && r.plainHint.includes('午休')))
paused(decide('12:05'))
assert(market(pulse, at('12:05') + 86400000, false).rows.every(r => !r.live && !r.reference))
Object.assign(pulse, { session: '已收盘', generated: stamp('15:20') })
for (const s of pulse.funds) s.closeEstimate = { day, move: -2.5 }
const cache = rememberEstimates(report, saved)
for (const s of pulse.funds) delete s.closeEstimate
rememberEstimates(report, cache)
const closing = decide('17:05')
paused(closing)
assert(closing.every(r => r.changePct === -2.5 && r.changeLabel === '今日收盘估算'))
for (const r of closing.filter(r => r.holding.shares > 0)) {
  assert.equal(r.dayView.source, '收盘估算')
  assert.equal(r.dayView.profit, Math.round(r.holding.amount * -2.5) / 100)
  assert.equal(r.dayView.amount, Math.round((r.holding.amount + r.dayView.profit) * 100) / 100)
}
assert(buildAllDecisions(funds, market(pulse, at('17:05') + 86400000, false), portfolio).every(r => !r.dayView))
for (const f of funds) {
  f.latest = day
  f.forDay = '2099-12-31'
  f.series.at(-1)[0] = day
}
assert(decide('22:30').filter(r => r.holding.shares > 0).every(r =>
  r.dayView?.source === '正式净值' && r.dayView.amount === r.holding.amount))
for (const s of pulse.funds) delete s.closeEstimate
assert(decide('15:30').every(r => r.changePct === r.fund.change && r.changeLabel === '今日净值'))
const archived = rememberEstimates(report, saved)
assert(Object.values(archived).every(v => !v.asOf && v.advice))
const history = { recent: funds.map(f => ({ day, at: '14:46:00', code: f.code, verdict: 'sell', move: 0.8 })) }
const after = buildAllDecisions(funds, market(pulse, at('17:00'), false), portfolio, history)
paused(after)
assert(after.every(r => r.guide?.previous === '14:46 尾盘记录 · 减仓' && r.guide.hint))
const withOrder = structuredClone(portfolio)
withOrder.funds[funds[0].code].pending = { side: 'buy', amount: 100 }
const waiting = buildAllDecisions(funds, market(pulse, at('17:00'), false), withOrder)
assert.equal(waiting[0].guide.label, '先确认')
assert.equal(waiting[0].allocation.suggestedAmount, 0)
const next = buildAllDecisions(funds, market(pulse, at('11:00') + 86400000, false), portfolio, history)
paused(next)
assert(next.every(r => r.guide?.label && !r.guide.previous))

const { createRenderer } = createRequire(new URL('../frontend/package.json', import.meta.url))('vue')
const renderer = createRenderer({ createComment: () => ({}), insert() {}, remove() {}, parentNode() {}, nextSibling() {} })
const store = new Map()
globalThis.localStorage = { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) }
let now = Date.now(), requests = 0
Date.now = () => now
assert.equal(retryTime(new Headers(), now, 60000), now + 60000)
assert.equal(retryTime(new Headers({ 'retry-after': '120' }), now, 60000), now + 121000)
const reset = Math.ceil(now / 1000) + 300
globalThis.fetch = async (url, options) => {
  assert(url.endsWith('/backend/holdings.json?ref=main') && !options.headers && !options.method)
  requests++
  if (requests === 1) return new Response(null, { status: 403,
    headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } })
  if (requests === 2) return new Response(null, { status: 429, headers: { 'retry-after': '75' } })
  return Response.json({ encoding: 'base64', sha: 'fixture', content: Buffer.from(JSON.stringify(portfolio)).toString('base64') })
}
function mount() {
  let client
  const app = renderer.createApp({ setup() { client = usePortfolio(); return () => null } })
  app.mount({})
  return { client, app }
}
const a = mount()
await Promise.all([a.client.sync(), a.client.sync(true)])
assert.equal(requests, 1)
assert(a.client.readError.value.includes('受限'))
assert.equal(a.client.version.value, '')
a.app.unmount()
const { client, app } = mount()
now += 120000
await client.sync(true)
assert.equal(requests, 1)
now = reset * 1000 + 1500
await client.sync()
assert.equal(requests, 2)
now += 60000
await client.sync(true)
assert.equal(requests, 2)
now += 16000
await client.sync()
assert.equal(requests, 3)
assert.equal(client.readError.value, '')
assert.equal(client.version.value, 'fixture')
await client.sync(true)
now += 60000
await client.sync()
assert.equal(requests, 3)
now += 240000
await client.sync()
assert.equal(requests, 4)
app.unmount()
console.log('Verified 403/429 cooldown across reload, retry, deduplication, session transitions and reference-only estimates')
