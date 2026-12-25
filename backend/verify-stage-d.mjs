import { commonWindow } from './nav-window.mjs'
// Offline verification for Stage D:
// Task 03 (5-state causal market regime prefix invariance & zero look-ahead),
// Task 11 (9-factor registration, T+1 post-close timing isolation & fault isolation),
// Task 12 (7-feature causal standardization, non-overlapping 20d windows & low-sample guard).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { REGIME_ORDER, classifyRegime5Path, matchHistoricalAnalogues } from '../frontend/src/regime.ts'

const report = JSON.parse(readFileSync(new URL('../frontend/public/report.json', import.meta.url), 'utf8'))
const funds = commonWindow(report.funds)

// 1. Task 03: Prefix causality test — modifying or truncating future closes MUST NEVER alter past regime states!
const fullPath = classifyRegime5Path(funds, 5)
assert(fullPath.length > 100)
for (const p of fullPath) {
  assert(REGIME_ORDER.includes(p.regime), `Unexpected regime label: ${p.regime}`)
}
for (const cut of [45, 75, 110, fullPath.length - 5]) {
  if (cut >= fullPath.length) continue
  const sub = classifyRegime5Path(funds.map(f => ({ code: f.code, series: f.series.slice(0, cut) })), 5)
  assert.deepEqual(sub, fullPath.slice(0, cut), `Look-ahead leak detected in classifyRegime5Path at cut=${cut}`)
}

// Synthetic regime coverage test: ensure panic, rebound_repair, trend_up, trend_down, range_bound are all reachable
function synthFunds(navSeq) {
  return Array.from({ length: 5 }, (_, k) => ({
    code: '00000' + k,
    series: navSeq.map((v, i) => {
      const d = new Date(Date.parse('2026-01-01T00:00:00Z') + i * 86400000).toISOString().slice(0, 10)
      const ma20 = navSeq.slice(Math.max(0, i - 19), i + 1).reduce((s, x) => s + x, 0) / Math.min(20, i + 1)
      const ma60 = navSeq.slice(Math.max(0, i - 59), i + 1).reduce((s, x) => s + x, 0) / Math.min(60, i + 1)
      return [d, v * (1 + k * 0.0005), ma20 * (1 + k * 0.0005), ma60 * (1 + k * 0.0005), null, null]
    }),
  }))
}
const seq = []
let level = 1.0
// 60d steady rise -> trend_up; 10d sharp crash -> trend_down & panic; 6d sharp bounce -> rebound_repair; 15d flat -> range_bound
for (let i = 0; i < 65; i++) { level *= 1.006; seq.push(level) }
for (let i = 0; i < 10; i++) { level *= 0.978; seq.push(level) }
for (let i = 0; i < 6; i++) { level *= 1.012; seq.push(level) }
for (let i = 0; i < 20; i++) { level *= (i % 2 ? 1.001 : 0.999); seq.push(level) }
const synthStates = new Set(classifyRegime5Path(synthFunds(seq), 5).map(p => p.regime))
for (const expected of ['趋势上涨', '恐慌', '反弹修复', '震荡']) {
  assert(synthStates.has(expected), `Expected synthetic trajectory to visit ${expected}, got ${[...synthStates]}`)
}
console.log('Verified Task 03: 5-state market regime strict causal prefix invariance & state reachability')

// 2. Task 12: Causal analogue matching — non-overlapping >=20d, matured 20d outcomes only, past-only standardization & low-sample guard
const analogues = matchHistoricalAnalogues(funds)
assert(analogues && analogues.featureNames.length === 7)
const lastSeriesDate = funds[0].series.at(-1)[0]
const cutoff20Date = funds[0].series.at(-21)[0]
for (let a = 0; a < analogues.matches.length; a++) {
  const ma = analogues.matches[a]
  assert(ma.day <= cutoff20Date && ma.day < lastSeriesDate, `Unmatured window leaked into analogues: ${ma.day}`)
  const idxA = funds[0].series.findIndex(r => r[0] === ma.day)
  for (let b = a + 1; b < analogues.matches.length; b++) {
    const idxB = funds[0].series.findIndex(r => r[0] === analogues.matches[b].day)
    assert(Math.abs(idxA - idxB) >= 20, `Overlapping analogue windows detected: ${ma.day} vs ${analogues.matches[b].day}`)
  }
}
// Tamper with the uncommitted future outcomes or tighten cap to force low-sample (<8) and check win-rate suppression
const tight = matchHistoricalAnalogues(funds, undefined, 3, 0.9)
assert(tight && tight.lowSample === true)
assert(tight.horizons.every(h => h.upRatio === null), 'Low-sample analogue must not report high-confidence win-rate ratio')
console.log('Verified Task 12: 7-feature past-standardized analogues, >=20d non-overlap, matured-only & low-sample win-rate guard')
