// Offline release check. Run on both cached and freshly generated comparisons.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { codes, modes } from './strategies.mjs'
import { basket } from '../frontend/src/portfolioRisk.ts'
import { defensePath } from '../frontend/src/defense.ts'

const study = JSON.parse(readFileSync(new URL('../frontend/src/research.json', import.meta.url)))
const { full, early, late, coverage, blocks } = study.twoYears
const days = (Date.parse(full.end) - Date.parse(full.start)) / 86400000
assert(days >= 715 && days <= 731 && full.observations > 440)
assert.equal(early.start, full.start)
assert.equal(early.end, late.start)
assert.equal(late.end, full.end)
assert.equal(early.observations + late.observations - 1, full.observations)
assert.deepEqual(coverage.map(f => f.code), codes)
assert.equal(study.full.start, coverage[0].start)
assert.equal(study.full.end, full.end)
assert.equal(study.observations, coverage[0].observations)
for (const f of coverage) {
  assert(f.complete >= 0 && f.complete <= f.observations && f.observations <= full.observations)
  if (f.code !== '024481') assert(f.observations === full.observations && f.start === full.start)
}
for (const period of [full, early, late, study.full]) {
  assert.deepEqual(period.results.map(r => r.mode), modes)
  for (const r of period.results) {
    assert(r.value > 0 && Math.abs(r.value / 500 - 100 - r.gain) < 0.006)
    assert(r.exposure >= 0 && r.exposure <= 100 && r.drawdown <= 0 && r.drawdown >= -100)
  }
}
assert.equal(blocks.length, Math.floor((full.observations - 1) / 60))
blocks.forEach((b, i) => {
  assert.equal(b.start, i === 0 ? full.start : blocks[i - 1].end)
  assert(b.start < b.end && b.end <= full.end)
  assert(b.gains.length === modes.length && b.drawdowns.length === modes.length)
})
// The experimental four-fund phase must never relax the default live checks.
const four = codes.slice(1).map(code => ({ code, series: Array.from({ length: 21 }, (_, i) => [String(i), i + 1, 1, 1]) }))
assert.equal(basket(four, [true, true], 20), null)
assert.deepEqual(defensePath(four), [])
assert(Math.abs(basket(four, [true, true], 20, undefined, 4).correlation - 1) < 1e-8)
assert.equal(defensePath(four, 4).length, 21)
console.log('Verified two-year coverage, nine modes, interval boundaries and live five-fund checks')

const { folds, continuous, stress } = study.validation
assert.equal(folds.length, Math.floor((full.observations - 122) / 40))
assert.equal(continuous.start, folds[0].start)
assert.equal(continuous.end, folds.at(-1).end)
assert.equal(continuous.remaining, full.observations - 122 - folds.length * 40)
for (const [i, f] of folds.entries()) {
  assert(f.train < f.freeze && f.freeze < f.start && f.start < f.end && f.end <= full.end)
  if (i) assert.equal(folds[i - 1].end, f.start)
  assert.deepEqual(f.scores.map(s => s.scale), [1, 0.75, 1.25])
  assert.equal(f.scale, f.scores.reduce((a, b) => b.score > a.score ? b : a).scale)
  if (f.scale === 1) assert.deepEqual(f.test, f.fixed)
  for (const m of [f.test, f.fixed, f.base, f.hold]) {
    assert(Number.isFinite(m.gain) && m.drawdown <= 0 && m.exposure >= 0 && m.exposure <= 100)
  }
}
for (const s of stress) {
  const mode = full.results.find(m => m.mode === s.mode)
  assert.equal(s.normal.gain, mode.gain)
  assert(s.worst >= -14.27 && s.worst <= s.p05 && s.p05 <= 0)
  if (s.mode === 'hold') assert.deepEqual(s.costly, s.normal)
}
console.log('Verified training cutoffs, locked multipliers, consecutive test windows and stress bounds')

const recovery = study.validation.recovery
assert.equal(recovery.full.start, study.full.start)
assert.equal(recovery.full.end, study.full.end)
assert.equal(recovery.folds.length, Math.floor((study.observations - 1) / 60))
for (const period of [recovery.full, recovery.stress, ...recovery.folds]) {
  for (const item of [period.prior, period.staged]) {
    assert(item.positive <= item.refills && item.refills <= item.cuts)
    assert(item.fees >= 0 && item.turnover >= 0 && item.exposure >= 0 && item.exposure <= 100)
    assert(Number.isFinite(item.gain) && item.drawdown <= 0 && item.drawdown >= -100)
  }
}
console.log('Verified isolated staged recovery and delayed settlement stress')

const dca = study.dca
assert(dca.start >= study.full.start && dca.end === study.full.end)
assert.equal(dca.blocks.length, Math.floor(dca.sessions / 60))
for (const period of [dca, ...dca.blocks]) {
  assert.deepEqual(period.results.map(r => r.mode), ['fixedDca', 'indexDca', 'multiDca', 'base', 'blendDca', 'multiBlend'])
  assert(period.results.slice(0, 3).every(r => !r.sells))
  for (const row of period.results) {
    assert(row.spent >= 0 && row.spent <= 10000.1 && Math.abs(row.value / 500 - 100 - row.gain) < 0.006)
    assert(row.drawdown <= 0 && row.drawdown >= -100 && row.exposure >= 0 && row.exposure <= 100)
  }
}
console.log('Verified six MA500 comparisons and equal starting capital')

const loss = study.lossStudy
assert.equal(loss.full.start, '2023-07-03')
assert.equal(loss.full.end, full.end)
assert.equal(loss.joins.filter(r => r.day === loss.full.start).length, 3)
assert.deepEqual(loss.joins.map(r => r.code), codes)
assert.equal(loss.blocks.length, Math.floor(loss.full.sessions / 120))
loss.blocks.forEach((b, i) => {
  assert.equal(b.start, i ? loss.blocks[i-1].end : loss.full.start)
  assert.equal(b.sessions, 120)
})
for (const p of [loss.full, loss.underwater, loss.stress, ...loss.blocks]) {
  assert(p.start < p.end && p.end <= full.end)
  assert.equal(p.base.cuts, 0)
  assert(p.trim.rebound <= p.trim.mature && p.trim.mature <= p.trim.cuts)
  for (const r of [p.base, p.trim, p.hold]) {
    assert(Number.isFinite(r.gain) && r.drawdown <= 0 && r.drawdown >= -100)
    assert(r.longest <= p.sessions && r.exposure >= 0 && r.exposure <= 100 && r.fees >= 0)
  }
  if (!p.trim.cuts) assert.deepEqual(p.trim, p.base)
}
for (const p of [dca, ...dca.blocks]) {
  assert.equal(p.commonSpend, Math.min(p.results[1].spent, p.results[2].spent))
  assert(p.commonSpend ? Number.isFinite(p.equalSpend) : p.equalSpend === null)
  for (const [a, i] of [[p.attribution.dca, 1], [p.attribution.strategy, 4]]) {
    assert(Math.abs(p.results[i+1].value - p.results[i].value - a.delta) < 0.001)
    assert(Math.abs(a.delta - a.size - a.mix - a.other) < 0.001)
    assert(a.unmatched <= p.sessions)
    if (i === 1) assert(Math.abs(a.other) < 2)
  }
}
console.log('Verified extended NAV-only loss controls, independent periods and matched-capital decomposition')

const deposits = study.deposits
assert.equal(deposits.full.start, dca.start)
assert.equal(deposits.full.end, dca.end)
assert.equal(deposits.blocks.length, dca.blocks.length)
for (const test of [deposits.full, deposits.stress, ...deposits.blocks]) {
  assert.equal(test.paths, 24)
  assert(test.wins + test.ties <= test.paths && test.shallower <= test.paths)
  assert(Number.isFinite(test.vsHalf) && Number.isFinite(test.medianDelta))
  assert.deepEqual(test.results.map(r => r.label), ['hold', 'depositDca', 'base', 'limited', 'half'])
  assert.equal(test.results[0].spent, 0)
  assert.equal(test.results[1].spent, 10000)
  for (const r of test.results) {
    assert(r.spent >= 0 && r.spent <= 10000.1 && Number.isFinite(r.gain))
    assert(r.worst >= -100 && r.worst <= r.drawdown && r.drawdown <= 0)
  }
}
console.log('Verified paired irregular deposits, single-group limits and half-size comparator')

assert(study.governance?.activeTradingVersion === 'trade-v1.0' && study.governance.drills.length === 4)
assert(study.overfit?.trialsExecuted >= 40 && study.overfit.experiments.length >= 6)
assert(study.overfit.pboTwoYears.splits === 70 && study.overfit.pboCommonWindow.splits === 70)
assert(study.allocators?.methods.length === 5 && study.opportunityCost?.plans.length === 6)
assert(study.extremeStress?.scenarios.length === 6 && study.extremeStress.varTable.length === 4)
assert(study.regimeStudy?.states.length === 5 && study.analogueStudy?.latest?.horizons.length === 3)
assert(study.sentimentAblation?.factors.length === 9 && study.sentimentAblation.factors.every(f => !f.admittedToFormalScore))
console.log('Verified governance, DSR/PBO overfit checks, 5 allocators, 6-plan opportunity cost, 5-state regimes & 9-factor ablation')
