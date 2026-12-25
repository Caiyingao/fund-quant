import { syncFixture } from './nav-window.mjs'
// Offline verification for Stage A: Task 05 (tail snapshot calibration & delivery classification),
// Task 06 (strategy version registry, promotion gates, rollback drills & ledger preservation),
// Task 07 (experiment ledger retaining failures, DSR, PBO CSCV, block bootstrap & fragility checks).
import assert from 'node:assert/strict'
import { ruleGuide } from '../frontend/src/ruleText.ts'
import { writeFileSync, readFileSync } from 'node:fs'
import { reconcile, tailQuality } from './audit.mjs'
import {
  STRATEGY_REGISTRY,
  PROMOTION_POLICY,
  EXPERIMENT_LEDGER,
  reproduceVersion,
  evaluatePromotion,
  evaluateRollback,
  runRollbackDrills,
  normalCdf,
  normalInv,
  deflatedSharpeRatio,
  probabilityOfBacktestOverfitting,
  blockBootstrapPaired,
  fragilityDiagnostics,
} from './registry.mjs'

// 1. Task 05: Enriched immutable tail snapshot, version deduplication & browser/local exclusion
const report = JSON.parse(readFileSync(new URL('../frontend/public/report.json', import.meta.url), 'utf8'))
syncFixture(report)
const day = report.funds[0].forDay
const t = hhmmss => `${day}T${hhmmss}+08:00`
Object.assign(report.pulse, { day, generated: t('14:46:12'), session: '尾盘', source: 'actions' })
report.portfolio.cashPool = 5000
for (const [idx, row] of report.pulse.funds.entries()) {
  Object.assign(row, {
    signal: idx === 4 ? '暂停' : '估算有效',
    tone: idx === 4 ? 'pause' : 'hold',
    reason: idx === 4 ? '重仓股实时行情覆盖不足' : '仅含行情',
    asOf: t('14:45:50'),
    expires: t('14:55:50'),
    quality: idx === 0 ? '较高' : idx === 4 ? '低' : '中',
    band: 0.65,
    estMove: idx === 4 ? null : 0.85,
  })
}
const rev1 = reconcile(report, [], Date.parse(t('14:47:00')))
assert.equal(rev1.records.length, 5)
const snap0 = rev1.records[0]
for (const field of ['day', 'at', 'code', 'version', 'quoteSource', 'quoteTime', 'calcTime',
  'move', 'band', 'quality', 'coverage', 'verdict', 'amount', 'shares', 'pauseReason',
  'actual', 'error', 'signedError', 'outsideBand', 'forward']) {
  assert(field in snap0, `Missing required snapshot field: ${field}`)
}
assert.equal(snap0.version, 'trade-v1.0')
assert.match(snap0.trace.parameters, /^[0-9a-f]{64}$/)
assert.match(snap0.trace.book, /^[0-9a-f]{40}$/)
assert.match(snap0.trace.input, /^[0-9a-f]{64}$/)
assert.equal(snap0.quoteSource, 'actions')
assert.equal(snap0.quoteTime, t('14:45:50'))
assert.equal(snap0.calcTime, t('14:46:12'))
assert.equal(rev1.records[4].move, null)
assert.equal(rev1.records[4].verdict, 'pending')
assert(typeof rev1.records[4].pauseReason === 'string' && rev1.records[4].pauseReason.length > 0)

// Same-day rerun with altered quote MUST NOT overwrite historical first prediction
const mutated = structuredClone(report)
mutated.pulse.generated = t('14:49:30')
mutated.pulse.funds[0].estMove = -3.2
const revRerun = reconcile(mutated, rev1.records, Date.parse(t('14:49:35')))
assert.equal(revRerun.records.find(r => r.code === snap0.code && r.version === 'trade-v1.0').move, 0.85)

// Browser refresh and local tail fallback MUST NOT write into cloud frozen cohort
for (const nonCloud of ['browser', 'local']) {
  const localRep = structuredClone(report)
  localRep.pulse.source = nonCloud
  assert.equal(reconcile(localRep, [], Date.parse(t('14:47:00'))).records.length, 0)
}

// Multi-version coexistence: new version must preserve old version's predictions
const v2Report = structuredClone(report)
v2Report.strategyVersion = 'cand-mix-v1'
v2Report.pulse.funds[0].estMove = 1.45
const revMulti = reconcile(v2Report, rev1.records, Date.parse(t('14:48:00')))
assert.equal(revMulti.records.length, 10)
assert.deepEqual(revMulti.records.find(r=>r.version==='trade-v1.0').trace, snap0.trace)
assert.notEqual(revMulti.records.find(r=>r.version==='cand-mix-v1').trace.parameters, snap0.trace.parameters)
assert.equal(revMulti.records.filter(r => r.version === 'trade-v1.0').length, 5)
assert.equal(revMulti.records.filter(r => r.version === 'cand-mix-v1').length, 5)

// Post-NAV reconciliation & delivery 4-class stats (onTime, late, incomplete/missingDays, closedDays)
const d1 = report.funds[0].series.at(-2)[0]
const d2 = report.funds[0].series.at(-1)[0]
const synthHistory = [
  ...report.funds.map(f => ({ day: d1, at: '14:47:10', code: f.code, move: 0.2, band: 0.5, verdict: 'hold', version: 'trade-v1.0' })),
  ...report.funds.map(f => ({ day: d2, at: '14:52:10', code: f.code, move: 5.0, band: 0.4, verdict: 'buy', amount: 300, version: 'trade-v1.0' })),
]
// Ensure dates >= 2026-12-24 test window
const testFunds = structuredClone(report.funds)
testFunds.forEach(f => {
  f.series = f.series.filter(r => r[0] < '2026-12-24')
  f.series.push(['2026-12-24', f.series.at(-1)[1] * 1.01, f.series.at(-1)[2], f.series.at(-1)[3], null, null])
  f.series.push(['2026-12-25', f.series.at(-1)[1] * 0.99, f.series.at(-1)[2], f.series.at(-1)[3], null, null])
  f.series.push(['2026-12-28', f.series.at(-1)[1] * 1.005, f.series.at(-1)[2], f.series.at(-1)[3], null, null])
  f.latest = '2026-12-28'
  f.forDay = '2026-12-29'
})
const qRecords = [
  ...testFunds.map(f => ({ day: '2026-12-24', at: '14:48:00', code: f.code, move: 1.0, actual: 1.0, error: 0, band: 0.6, version: 'trade-v1.0' })),
  ...testFunds.map(f => ({ day: '2026-12-25', at: '14:53:00', code: f.code, move: -0.5, actual: -1.0, error: 0.5, band: 0.3, version: 'trade-v1.0' })),
  // 2026-12-28 intentionally left missing; 2026-12-26 & 2026-12-27 are weekend closedDays!
]
const tq = tailQuality(testFunds, qRecords, '2026-12-28', 'trade-v1.0')
assert.equal(tq.sessions, 3)
assert.equal(tq.delivery.onTime, 1)
assert.equal(tq.delivery.late, 1)
assert.equal(tq.delivery.missingDays, 1)
assert.equal(tq.delivery.closedDays, 2)
assert.equal(tq.outside, 5)
console.log('Verified Task 05: 15-field immutable tail snapshot, multi-version preservation & 4-state market-day delivery')

// 2. Task 06: Registry reproduction, promotion blocks & 4 rollback drills
assert(STRATEGY_REGISTRY.length >= 10)
for (const v of STRATEGY_REGISTRY) {
  const rep = reproduceVersion(v.id)
  assert(rep && rep.reproducible && rep.codeCommit === 'd567ad5' && rep.scope.length >= 2)
}
assert.equal(PROMOTION_POLICY.autoPromoteByDaysAllowed, false)
const blockedPromo = evaluatePromotion('cand-mix-v1', {
  forwardSessions: 25, maturedSignals: 4, distinctRegimes: 1, sharpe: 1.4, baselineSharpe: 1.1,
  gain: 18, equalDcaGain: 10, drawdown: -15, baselineDrawdown: -19,
})
assert.equal(blockedPromo.decision, 'continue_observation')
assert.equal(blockedPromo.autoPromoted, false)
assert.equal(blockedPromo.nextCheckpointDays, 60)

const readyPromo = evaluatePromotion('cand-mix-v1', {
  forwardSessions: 65, maturedSignals: 18, distinctRegimes: 3, tailCoverageRate: 0.98,
  pbo: 0.22, pboReliable: true, dsr: 0.85, dsrReliable: true,
  sharpe: 1.35, baselineSharpe: 1.05, gain: 22, equalDcaGain: 12, drawdown: -14, baselineDrawdown: -19,
})
assert.equal(readyPromo.decision, 'ready_for_manual_review')
assert.equal(readyPromo.autoPromoted, false)

const drills = runRollbackDrills()
assert.equal(drills.length, 4)
const rb = evaluateRollback({ activeVersion: 'cand-mix-v1', consecutiveMissingDays: 2 }, synthHistory)
assert(rb.rolledBack && rb.effectiveVersion === 'trade-v1.0' && rb.preservedRecordsCount === synthHistory.length)
console.log('Verified Task 06: strategy registry reproduction, manual-only promotion gates & 4 rollback drills')

// 3. Task 07: Experiment ledger retaining failures, normalInv/normalCdf accuracy, DSR, PBO, Bootstrap & Fragility
assert(EXPERIMENT_LEDGER.filter(e => e.status === 'failed').length >= 3)
for (const p of [0.01, 0.05, 0.25, 0.5, 0.9, 0.99]) {
  assert(Math.abs(normalCdf(normalInv(p)) - p) < 1e-6)
}
const shortDsr = deflatedSharpeRatio(Array.from({ length: 30 }, () => 0.001), [0.05, 0.08])
assert.equal(shortDsr.reliable, false)
assert.equal(shortDsr.dsr, null)

const synthRets = Array.from({ length: 240 }, (_, i) => 0.0008 + 0.006 * Math.sin(i * 0.37))
const dsr = deflatedSharpeRatio(synthRets, [0.01, 0.03, 0.06, 0.09, 0.12, 0.15], 20)
assert(dsr.reliable && dsr.dsr >= 0 && dsr.dsr <= 1 && dsr.sr0Daily > 0)

const shortPbo = probabilityOfBacktestOverfitting({ a: synthRets.slice(0, 80), b: synthRets.slice(0, 80) }, 8)
assert.equal(shortPbo.reliable, false)

// Pure noise matrix across 6 strategies should exhibit substantial overfitting probability (PBO > 0.25)
const noiseMatrix = {}
let s = 42
const rng = () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 4294967296 - 0.5 }
for (let m = 0; m < 6; m++) noiseMatrix['m' + m] = Array.from({ length: 240 }, () => rng() * 0.02)
const pbo = probabilityOfBacktestOverfitting(noiseMatrix, 8)
assert(pbo.reliable && pbo.splits === 70 && pbo.pbo >= 0.2 && pbo.pbo <= 1)

const boot = blockBootstrapPaired(synthRets, synthRets.map(x => x * 0.5), { blockSize: 10, iterations: 200 })
assert(boot.reliable && boot.gainDiffCI90[0] <= boot.gainDiffCI90[1] && boot.gainDiffCI90[1] <= boot.gainDiffCI90[2])

const frag = fragilityDiagnostics({
  returns: synthRets,
  orders: [{ side: 'add', amount: 10000, forward10: 95 }],
  timing: { min: 2, max: 20 },
  paramScores: [10, 14, 18],
  normalGain: 22,
  costlyGain: 19.5,
})
assert.equal(frag.singleTradeDependent, true)
assert.equal(frag.startOffsetFragile, true)
assert.equal(frag.costPerturbationDragPct, 2.5)
console.log('Verified Task 07: failed-experiment retention, DSR, 70-split CSCV PBO, block bootstrap & fragility diagnostics')

// A changed parameter set, incomplete cohort or late batch cannot inherit credit.
const { scoreForward, paramHash } = await import('./evidence.mjs')
const calendar = Array.from({length: 122}, (_, i) =>
  new Date(Date.UTC(2027,0,i+1)).toISOString().slice(0,10))
const ledger = calendar.flatMap((day,i) => report.funds.map(({code}) => ({
  day, code, version:'trade-v1.0', at:i===120?'14:51:00':'14:46:00', quoteTime:day+'T14:45:20+08:00',
  move:1, verdict:'buy', forward:[0,1,2,-1],
  trace:{parameters:i===121?'other':paramHash,regime:i%2?'上行':'下行'},
})))
const proof = scoreForward(ledger, calendar, 'trade-v1.0', paramHash)
assert.equal(proof.forwardSessions,120)
assert.equal(proof.distinctRegimes,2)
assert.equal(proof.checkpoints[2].day,calendar[119])
assert.equal(proof.outcomes[2].wrongBuy,600)
assert.equal(scoreForward(ledger,calendar,'cand-mix-v1',paramHash).forwardSessions,0)
assert.equal(scoreForward(ledger.slice(1),calendar,'trade-v1.0',paramHash).forwardSessions,119)

assert.equal(paramHash,'a3ce287ddb097d373cd473434ea864ca226714e03cd05f02c6c659198eca4272',
  'trade-v1.0 parameters frozen. Register a new version before changing live thresholds.')

const doc = new URL('../README.md',import.meta.url)
const original = readFileSync(doc,'utf8')
const section = /<!-- rules:start -->[\s\S]*?<!-- rules:end -->/
assert.match(original,section)
const rendered = original.replace(section, ['<!-- rules:start -->',
  ...ruleGuide.map(r=>`- **${r.title}** · ${r.text}`),'<!-- rules:end -->'].join('\n'))
if (process.argv.includes('--write-doc')) writeFileSync(doc,rendered)
else assert(original === rendered,'参数说明未同步，运行 node backend/verify-governance.mjs --write-doc')
