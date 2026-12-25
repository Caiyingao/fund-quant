// Offline regression fixtures. Never write a live snapshot to the audit ledger.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { verifiedBook } from './audit.mjs'
import { market } from './engine.mjs'
import { codes } from './strategies.mjs'
import { instantPulse, refreshPrices } from '../frontend/src/instant.ts'

const study = JSON.parse(readFileSync(new URL('../frontend/src/minute-study.json', import.meta.url)))
const { diagnostics, rolling, full, flat, early, late } = study
const daily = JSON.parse(readFileSync(new URL('../frontend/src/research.json', import.meta.url)))
assert.match(study.inputSha256, /^[a-f0-9]{64}$/)
assert(study.pairedEnd <= study.end && study.pairedEnd >= study.start)
function requireCommonEnd(dailyEnd, minuteEnd, pairedEnd) {
  assert(/^\d{4}-\d{2}-\d{2}$/.test(dailyEnd) && Number.isFinite(Date.parse(dailyEnd)) &&
    new Date(dailyEnd).toISOString().slice(0,10) === dailyEnd &&
    dailyEnd === minuteEnd && minuteEnd === pairedEnd,
    `研究截止日不一致，禁止发布：日线 ${dailyEnd}，分钟 ${minuteEnd}，五基完整配对 ${pairedEnd}`)
}
requireCommonEnd(daily.full.end, study.end, study.pairedEnd)
assert.throws(()=>requireCommonEnd(study.start, study.end, study.end), /禁止发布/)
assert.throws(()=>requireCommonEnd(study.end, study.end, study.start), /禁止发布/)
const times = ['14:00', '14:30', '14:40', '14:45', '14:50', '14:55']
assert(diagnostics.etfDays >= study.days * 0.95 && study.days > 440)
assert(diagnostics.closes >= diagnostics.etfDays*7 && diagnostics.maxCloseError <= 0.5)
assert.equal(diagnostics.original.time, '14:45')
assert.deepEqual(diagnostics.comparison.map(r => r.code), ['024481', '016874'])
for (const r of diagnostics.comparison) {
  const f = study.funds.find(f => f.code === r.code)
  assert(r.full.count <= f.count && r.late.count === Math.ceil(r.full.count * .3))
  assert(r.recent.count === 20 && r.recent.end === r.full.end)
  for (const span of [r.full, r.late, r.recent, r.hk].filter(Boolean)) {
    assert(span.count > 0 && span.start >= r.full.start && span.end <= r.full.end)
    for (const m of [span.old, span.mainland, span.current]) assert(m.mae >= 0 && m.p90 >= 0)
  }
  if (r.full.count === f.count) assert.equal(r.full.current.mae, f.results.find(x => x.time === '14:45').mae)
}
assert(diagnostics.comparison[1].hk.count <= diagnostics.comparison[1].full.count)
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

if (study.stageB) {
  const { catalog, multiModels, tradingAcceptance1445, managerDrift, impliedExposures, hkCoverage } = study.stageB
  assert(catalog.length === 6 && multiModels.length === codes.length)
  for (const mm of multiModels) {
    assert(codes.includes(mm.code) && mm.eligibleSessions >= 170 && mm.pairedSessions > 0)
    assert.equal(mm.approvedTradingModel, 'quote-ridge-v1.0')
    assert.equal(mm.models.length, 6)
    for (const m of mm.models) {
      assert(m.id && m.full && m.paired)
      for (const w of ['10', '20', '40']) {
        const rw = m.rolling[w]
        assert(rw && rw.coverage >= 0 && rw.coverage <= 1)
        if (rw.count > 0) assert(rw.mae >= 0 && rw.rmse >= rw.mae - 1e-4 && rw.p90 >= 0)
      }
    }
  }
  assert.equal(tradingAcceptance1445.approvedBaseline.gain, diagnostics.original.gain)
  assert.deepEqual(tradingAcceptance1445.newValuationDirect, full.results.find(r => r.time === '14:45'))
  for (const k of ['approvedBaseline', 'newValuationDirect', 'dynamicSelector', 'weightedEnsemble', 'driftBandProtected']) {
    const row = tradingAcceptance1445[k]
    assert(row && row.time === '14:45' && Number.isFinite(row.gain) && row.drawdown <= 0)
  }
  assert.deepEqual(managerDrift.map(d => d.code), ['024481', '016874', '007491'])
  for (const dr of managerDrift) {
    assert(dr.excludedAnomalies && dr.postAlertErrors['5'] && dr.postAlertErrors['10'] && dr.postAlertErrors['20'])
    assert(dr.exPostQuarterVerification && dr.exPostQuarterVerification.note.includes('严禁盘中提前使用'))
  }
  assert.deepEqual(impliedExposures.map(e => e.code), ['024481', '016874', '007491'])
  for (const ex of impliedExposures) {
    assert(ex.disclaimer.includes('模型推测暴露') && ex.disclaimer.includes('非实际持仓仓位'))
    assert(ex.unexplainedSharePct >= 0 && ex.unexplainedSharePct <= 100)
    for (const m of ['nnls', 'elastic_net', 'current_ridge']) {
      for (const w of ['20', '40', '60']) {
        assert(ex.methods[m][w].oosMae >= 0 && ex.methods[m][w].exposures.length === 6)
      }
    }
    assert(ex.methods.kalman.stateSpace.oosMae >= 0 && ex.methods.kalman.stateSpace.exposures.every(f => f.ci90.length === 2))
  }
  assert(hkCoverage.disclosedCount >= 14 && hkCoverage.twoYear1430Comparison.length >= 1)
  console.log('Verified Stage B: 6 versioned models (10/20/40d), CUSUM drift audit, 4-method implied exposures & 14-stock HK archive')
}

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
const twin = structuredClone(report)
twin.pulse.funds[0].valuationModel = { ...report.pulse.funds[0].quoteModel, beta: [1, 0], diagnostics: { quality: '中' } }
const priced = instantPulse(twin, raw, at('14:50')).funds[0]
assert.equal(priced.valuation.move, 4)
assert.equal(priced.estMove, 3.5)
twin.pulse.funds[0].valuationModel.diagnostics.quality = '低'
assert.equal(instantPulse(twin, raw, at('14:50')).funds[0].valuation, undefined)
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
assert.match(verifiedBook(git, missing).bookSha, /^[0-9a-f]{40}$/)
assert.equal(verifiedBook(missing, readApi).bookSha, sha)
assert.equal(verifiedBook(git, missing).book.origin, 'commit')
assert.equal(verifiedBook(missing, readApi).book.origin, 'api')
assert.equal(verifiedBook(() => 'invalid', readApi).book.origin, 'api')
assert.throws(() => verifiedBook(missing, missing))
console.log('Verified main commit pin, Contents fallback and refusal of unverifiable books')
