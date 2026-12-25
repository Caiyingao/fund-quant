// Offline regression fixtures. Never write a live snapshot to the audit ledger.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { verifiedBook } from './audit.mjs'
import { market } from './engine.mjs'
import { codes } from './strategies.mjs'
import { instantPulse, refreshPrices } from '../frontend/src/instant.ts'

const study = JSON.parse(readFileSync(new URL('../frontend/src/minute-study.json', import.meta.url)))
const { diagnostics, rolling, full, flat, early, late } = study
const times = ['14:00', '14:30', '14:40', '14:45', '14:50', '14:55']
assert(diagnostics.etfDays >= study.days * 0.95 && study.days > 440)
assert(diagnostics.closes >= diagnostics.etfDays*7 && diagnostics.maxCloseError <= 0.5)
const [before, exact, after] = diagnostics.offsetErrors
assert(diagnostics.checked >= 500 && exact < before && exact < after)
assert.deepEqual(study.funds.map(f => f.code), codes)
assert.equal(full.sessions, early.sessions + late.sessions)
assert.equal(full.paired, early.paired + late.paired)
assert(early.end < late.start && full.start === early.start && full.end === late.end && full.end === study.end)
assert.equal(flat.loss, 0)
assert.equal(full.loss, 0.25)
assert.equal(rolling.wins.reduce((s, n) => s + n, rolling.tied), rolling.windows)
for (const p of [...study.funds, full, early, late, flat]) {
  assert.deepEqual(p.results.map(r => r.time), times)
  assert(p.start >= study.start && p.end <= study.end)
  if (p.code) assert(p.count >= full.paired && p.count <= study.days && p.hybrid <= p.count)
  else assert(p.paired > 0 && p.paired <= p.sessions)
  for (const r of p.results) {
    assert(r.mae >= 0 && r.mae < 20 && r.p90 >= 0 && r.p90 <= 40)
    if (!p.code) {
      assert(Number.isFinite(r.gain) && r.drawdown >= -100 && r.drawdown <= 0)
      assert(r.pending + r.buys + r.sells <= 5*p.sessions && r.passive === p.results[0].passive)
    }
  }
}
console.log('Verified six-clock coverage, split dates, independent close checks and rolling windows')

const day = '2026-12-25', latest = '2026-12-24'
const at = t => Date.parse(day + 'T' + t + ':00+08:00')
const report = { generated: latest, funds: codes.map(code => ({ code, latest, forDay: day })),
  pulse: { base: latest, day, funds: codes.map((code,i) => ({ code, latest, quality: '中', history: [], band: 0.5,
    quoteModel: { symbols: ['sh515880'], closes: { sh515880: 1 }, beta: i ? [0.5] : [0.75, 0.25],
      top10: i ? [] : [['sz300408', 6], ['hk01888', 4]], top10WeightSum: i ? 0 : 10, useHybrid: !i } })) } }
function tick(s, t, price, prev = 1) {
  const fields = Array(31).fill('')
  fields[2] = s.slice(2)
  fields[3] = price
  fields[4] = prev
  fields[30] = '20261225' + t + '00'
  return 'v_' + s + '="' + fields.join('~') + '";'
}
const raw = tick('sh515880', '1449', 1.02) + tick('sz300408', '1449', 1.04)
const pulse = instantPulse(report, raw, at('14:50'))
assert.deepEqual(pulse.funds.map(r => r.estMove), [3.5, 1, 1, 1, 1])
assert.equal(market(pulse, at('14:50'), false).live.length, 5)
assert.equal(market(pulse, at('15:00'), false).live.length, 0)
assert.equal(instantPulse(report, tick('sh515880', '1444', 1), at('14:45')), null)
assert.equal(instantPulse(report, tick('sh515880', '1446', 1), at('14:50')), null)
assert.equal(instantPulse(report, tick('sh515880', '1451', 1), at('14:50')), null)
assert.equal(instantPulse(report, tick('sh515880', '1449', 1, 1.01), at('14:50')), null)
const partial = instantPulse(report, tick('sh515880', '1449', 1.02) + tick('hk01888', '1449', 1.04), at('14:50'))
assert.equal(market(partial, at('14:50'), false).live.length, 4)
assert.equal(partial.funds[0].estMove, null)
for (const [clock, field] of [['11:30', 'noonEstimate'], ['15:00', 'closeEstimate']]) {
  const result = instantPulse(report, tick('sh515880', clock.replace(':', ''), 1.02), at(clock))
  assert.equal(market(result, at(clock), false).live.length, 0)
  assert.equal(result.funds[1][field].move, 1)
}
const saved = globalThis.fetch, savedNow = Date.now
try {
  let calls = 0
  let now = at('14:50')
  Date.now = () => now
  globalThis.fetch = async (url, options) => {
    calls++
    assert.equal(options.credentials, 'omit')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(url, 'https://qt.gtimg.cn/q=sh515880,sz300408,hk01888')
    return calls === 1 ? new Response('', {status:429}) : new Response(raw)
  }
  assert(!(await refreshPrices(report)).pulse)
  now += 59999
  assert(!(await refreshPrices(report)).pulse && calls === 1)
  now++
  assert((await refreshPrices(report)).pulse && calls === 2)
} finally {
  globalThis.fetch = saved
  Date.now = savedNow
}
console.log('Verified browser valuation, stale/future quote isolation, breaks, close and rate limits')

const sha = 'a'.repeat(40)
const git = (_, args) => {
  if (args.includes('ls-remote')) return sha + '\trefs/heads/main\n'
  assert.equal(args.at(-1), sha + ':backend/holdings.json')
  return '{"origin":"commit"}'
}
const missing = () => { throw Error('unavailable') }
const readApi = () => ({ sha, encoding: 'base64', content: Buffer.from('{"origin":"api"}').toString('base64') })
assert.equal(verifiedBook(git, missing).book.origin, 'commit')
assert.equal(verifiedBook(missing, readApi).book.origin, 'api')
assert.equal(verifiedBook(() => 'invalid', readApi).book.origin, 'api')
assert.throws(() => verifiedBook(missing, missing))
console.log('Verified main commit pin, Contents fallback and refusal of unverifiable books')
