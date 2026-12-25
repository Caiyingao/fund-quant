import { syncFixture } from './nav-window.mjs'
// Offline fixtures only. Never use a GitHub token or issue network requests.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { market, buildAllDecisions, validateReport } from './engine.mjs'
import { referenceRisk, historicalStress } from '../frontend/src/portfolioRisk.ts'
import { rememberEstimates, tailQuality } from './audit.mjs'
const { planBuys, parseBudget } = await import('../frontend/src/conditions.ts')
const { reportInterval, trustedClock } = await import('../frontend/src/report.ts')
const { usePortfolio, retryTime } = await import('../frontend/src/portfolio.ts')

const report = JSON.parse(readFileSync(new URL('../frontend/public/report.json', import.meta.url)))
validateReport(structuredClone(report))
for (const change of [
  d => { d.funds[0].code = d.pulse.funds[0].code = d.funds[1].code },
  d => { d.funds[0].series.at(-1)[1] = 0 },
  d => { d.pulse.funds[0].latest = '2000-01-01' },
  d => { d.pulse.generated = 'invalid' },
  d => { const f = d.funds[0]; f.series.pop(); d.pulse.funds[0].latest = f.latest = f.series.at(-1)[0] },
]) {
  const copy = structuredClone(report)
  change(copy)
  assert.throws(() => validateReport(copy, report))
}
syncFixture(report)
const { funds, pulse, portfolio } = report
const positions = funds.map(f => ({ holding: { amount: 100 }, fund: { code: f.code, latest: '120',
  series: Array.from({ length: 121 }, (_, i) => [String(i).padStart(3, '0'), 0.9 ** Math.min(i, 6)]) } }))
const stress = historicalStress(positions, [{ code: funds[0].code, amount: 100 }])
assert.equal(stress.current.mean, -50)
assert.equal(stress.after.mean, -60)
positions[0].fund.series[4][0] = 'wrong-day'
assert.equal(historicalStress(positions), null)
console.log('Verified roster, snapshot dates, per-fund rollbacks and synchronized stress losses')
const day = funds[0].forDay
const stamp = time => day + 'T' + time + ':00+08:00'
const at = time => Date.parse(stamp(time))
const serverTime = new Date(at('14:49')).toUTCString()
assert(trustedClock(stamp('08:00'),serverTime,at('14:49')))
assert(!trustedClock(stamp('08:00'),null,at('14:49')))
assert(!trustedClock(stamp('08:00'),serverTime,at('14:44')))
assert(!trustedClock(stamp('14:55'),serverTime,at('14:49')))
assert.equal(reportInterval(at('10:00')), 60000)
assert.equal(reportInterval(at('12:00')), 300000)
assert.equal(reportInterval(at('14:50')), 30000)

for (const f of funds) f.forDay = day
Object.assign(pulse, { day, session: '盘中', generated: stamp('11:15') })
for (const s of pulse.funds) {
  delete s.closeEstimate
  delete s.lastAdvice
  delete s.valuation
  delete s.lastEstimate
  Object.assign(s, { asOf: stamp('11:15'), expires: stamp('11:25'), signal: '估算有效',
    tone: 'hold', quality: '中', band: 0.7, estMove: 1.23 })
}
const decide = (time, problem = '') => buildAllDecisions(funds, market(pulse, at(time), false, problem), portfolio)
const paused = rows => assert(rows.every(r => r.verdict === 'pending' && !r.isLiveDecision &&
  r.sellSharesNow === 0 && r.allocation.suggestedAmount === 0 && r.estDayProfit === null))
assert(decide('11:16').every(r => r.isLiveDecision))
const beforeMark = decide('11:16')[0]
pulse.funds[0].valuation = { move: -8, asOf: stamp('11:14'), expires: stamp('11:24') }
const marked = decide('11:16')[0]
assert.equal(marked.changePct, -8)
assert.equal(marked.estMove, 1.23)
assert.equal(marked.verdict, beforeMark.verdict)
assert.deepEqual(marked.allocation, beforeMark.allocation)
assert.notEqual(decide('11:24')[0].changePct, -8)
delete pulse.funds[0].valuation
const restricted = decide('11:16', '持仓读取受限')
paused(restricted)
assert(restricted.every(r => r.changePct === 1.23 && r.plainHint.includes('受限')))
for (const t of ['11:25', '12:00', '13:01', '14:50', '15:00']) {
  const rows = decide(t)
  paused(rows)
  assert(rows.every(r => r.guide?.hint))
  assert(rows.every(r => r.changeLabel.includes('上次估算 11:15')))
}
// A budget is hypothetical and must not mutate the book or the dashboard's existing verdicts.
for (const bad of ['', '0', '-2', '1e3', '2.341', 'Infinity', 'NaN', '2..0', '99999999999999999999']) {
  assert.equal(parseBudget(bad), null)
}
assert.equal(parseBudget(' 1288.09 '), 1288.09)
const book = structuredClone(portfolio)
book.cashPool = 0
book.poolDraws = []
const live = market(pulse, at('11:16'), false)
const candidates = structuredClone(decide('11:16'))
candidates.forEach((r, i) => {
  delete book.funds[r.fund.code].pending
  r.holding.cost = 10000
  r.holding.shares = 1000
  r.fund.volatility = { regime: '正常波动' }
  r.allocation.mom20Pct = 10 - i
  // A valid signal with no recorded cash has a hold verdict but retains its tier.
  r.tone = 'hold'
  r.verdict = 'hold'
  r.dcaTier = i === 1 ? 'strong' : 'stable'
  r.confirmedAdvice = { tone: 'add', dcaTier: r.dcaTier }
})
const before = JSON.stringify([candidates, book])
const scenario = (limit = 1000) => planBuys(candidates, book, live, limit)
const split = scenario()
assert.deepEqual(split.items.map(x => x.amount), [200,100,0,0,0])
assert.equal(split.items[0].code, funds[1].code)
assert.equal(split.remaining, 700)
assert.equal(split.total, 300)
assert.equal(split.expires, stamp('11:25'))
assert.equal(scenario(9.99).total, 0)
assert.equal(JSON.stringify([candidates, book]), before)
assert.equal(planBuys(candidates, book, market(pulse, at('11:26'), false), 1000).total, 0)
assert.equal(planBuys(candidates, book, market(pulse, at('11:16'), false, '持仓读取受限'), 1000).total, 0)
const preview = planBuys(candidates, book, market(pulse, at('15:10'), false, '持仓未核实'), 1000)
assert(preview.preview && preview.total === 300 && !preview.expires)
book.cashPool = 10000
assert.equal(scenario(123.45).total, 123.45)
assert.equal(scenario().cashPool, 10000)
book.funds[funds[1].code].pending = { day, side: 'buy', amount: 150 }
book.poolDraws = [{ day, amount: 250 }]
const capped = scenario()
assert.equal(capped.committed, 400)
assert.equal(capped.total, 600)
assert.equal(capped.remaining, 0)
assert(!capped.items.find(x => x.code === funds[1].code).amount)
assert.equal(scenario(200).total, 0)
book.poolDraws = [{ day: funds[0].latest, amount: 10000 }]
assert.equal(scenario().total, 0)
book.poolDraws = []
book.cashPool = 0
delete book.funds[funds[1].code].pending
candidates[1].fund.volatility.regime = '高波动'
assert.equal(scenario().items[0].amount, 100)
candidates[1].holding.cost = 20000
assert(!scenario().items.find(x => x.code === funds[1].code).amount)
candidates[0].verdict = 'pending'
candidates[0].plainHint = '临界核对'
candidates[2].tone = 'sell'
candidates[3].holding.shares = 0
candidates[4].isLiveDecision = false
candidates[4].plainHint = '过期'
assert.equal(scenario().total, 0)
console.log('Verified trial-only budget, priority, volatility, caps, blocked signals and after-close preview')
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


// Fully synthetic dates so missing days and incomplete NAVs remain testable as the live window moves.
const trialDates = Array.from({ length: 22 }, (_, i) => '2027-01-' + String(i + 1).padStart(2, '0'))
const groupRows = funds.map(f => ({ fund: { code: f.code, latest: day }, holding: { amount: 100 } }))
const ref = { day, levels: { x: { name: '甲' }, y: { name: '乙' } }, missing: [],
  matches: Object.fromEntries(funds.map((f, i) => [f.code, { symbol: i < 3 ? 'x' : 'y' }])) }
const group = referenceRisk(ref, groupRows, [{ code: funds[4].code, amount: 300 }])
assert.equal(group.groups[0].current, 40)
assert.equal(group.groups[0].after, 62.5)
assert.equal(group.groups[0].shockLoss, 25)
assert.equal(referenceRisk({ ...ref, missing: ['甲'] }, groupRows), null)
assert.equal(referenceRisk({ ...ref, day: '' }, groupRows), null)
const cohort = funds.map((f, i) => ({ code: f.code, series: trialDates.slice(0, i ? 22 : 21).map(d => [d]) }))
const marks = (day, at) => cohort.map(f => ({ day, at, code: f.code, move: 1, actual: 1.25, error: 0.25, band: 0.2 }))
const quality = tailQuality(cohort, [...marks(trialDates[0], '14:45:01'), ...marks(trialDates[1], '14:50:00'),
  ...marks(trialDates[2], '14:50:01'), ...marks(trialDates[3], '14:46:00').slice(1)], trialDates.at(-1))
assert.deepEqual(quality, { end: trialDates[20], sessions: 20, complete: 2, byCutoff: 1, count: 14,
  missing: 86, mae: 0.25, bias: -0.25, p90: 0.25, outside: 14 })
assert.equal(tailQuality(cohort, [], trialDates.at(-1)).p90, null)
console.log('Verified group concentration, budget impact, cutoff, missing days and signed errors')

const { browserHealth, recordBrowser } = await import('../frontend/src/browserHealth.ts')
for (let i=0; i<3; i++) recordBrowser('腾讯即时行情',false)
assert.equal(browserHealth.value.find(r=>r.name==='腾讯即时行情').alert,true)
recordBrowser('腾讯即时行情',true)
assert.equal(browserHealth.value.find(r=>r.name==='腾讯即时行情').failures,0)
assert.equal(browserHealth.value.find(r=>r.name==='腾讯即时行情').alert,false)
assert.ok(browserHealth.value.find(r=>r.name==='腾讯即时行情').success)
