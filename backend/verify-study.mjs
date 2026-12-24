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
assert(basket(four, [true, true], 20, undefined, 4))
assert.equal(defensePath(four, 4).length, 21)
console.log('Verified two-year coverage, eight modes, interval boundaries and live five-fund checks')
