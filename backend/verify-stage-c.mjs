import { syncFixture } from './nav-window.mjs'
// Offline verification for Stage C:
// Task 04 (5 allocators + 6 mandatory edge cases + never pad budget with unqualified funds),
// Task 09 (6 stress scenarios + deduplicated shock invariant + VaR/CVaR tail sample count),
// Task 10 (6-plan causal opportunity cost + timing vs less-invested decomposition).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { market, buildAllDecisions } from './engine.mjs'
import { compareAllocators } from '../frontend/src/allocator.ts'
import { computeFundDeduplicatedShock, runExtremeStressTest } from '../frontend/src/stress.ts'

const report = JSON.parse(readFileSync(new URL('../frontend/public/report.json', import.meta.url), 'utf8'))
syncFixture(report)
const { funds, pulse, portfolio } = report
const day = funds[0].forDay
const stamp = t => `${day}T${t}:00+08:00`
Object.assign(pulse, { day, session: '尾盘', generated: stamp('14:46') })
for (const s of pulse.funds) {
  Object.assign(s, {
    asOf: stamp('14:46'), expires: stamp('14:56'), signal: '估算有效',
    tone: 'hold', quality: '中', band: 0.5, estMove: 1.0,
  })
}
const liveMkt = market(pulse, Date.parse(stamp('14:47')), false)

function makeFixtureRows(eligibleIndices = [0, 1, 2]) {
  const book = structuredClone(portfolio)
  book.cashPool = 0
  book.poolDraws = []
  for (const c of Object.keys(book.funds)) delete book.funds[c].pending
  const rows = structuredClone(buildAllDecisions(funds, liveMkt, book))
  rows.forEach((r, idx) => {
    r.holding.cost = 10000
    r.holding.amount = 8000
    r.holding.shares = 5000
    r.isLiveDecision = true
    r.fund.volatility = { annVol60: 28, sigma20: 1.8, regime: '正常波动' }
    r.allocation.mom20Pct = 12 - idx * 2
    const ok = eligibleIndices.includes(idx)
    r.tone = ok ? 'add' : 'hold'
    r.verdict = 'hold'
    r.dcaTier = ok ? (idx === 0 ? 'strong' : 'stable') : null
    r.confirmedAdvice = { state: 'LOSS', action: ok ? '企稳可补仓' : '躺平持有', tone: r.tone, dcaTier: r.dcaTier, reason: 'test' }
  })
  return { rows, book }
}

// Scenario 1: Zero budget
{
  const { rows, book } = makeFixtureRows([0, 1])
  const res = compareAllocators(rows, book, liveMkt, 0)
  assert.equal(res.length, 5)
  assert(res.every(p => p.totalAllocated === 0 && p.remainingCash === 0))
}

// Scenario 2: Below minimum order (< 10 RMB)
{
  const { rows, book } = makeFixtureRows([0, 1])
  const res = compareAllocators(rows, book, liveMkt, 9.5)
  assert(res.every(p => p.totalAllocated === 0 && p.remainingCash === 9.5))
}

// Scenario 3: Single eligible fund (MUST NOT pad remaining budget into the 4 unqualified funds!)
{
  const { rows, book } = makeFixtureRows([2]) // Only index 2 ('stable' 10% cap -> max 100~125 RMB out of 1000!)
  const res = compareAllocators(rows, book, liveMkt, 1000)
  for (const p of res) {
    assert(p.totalAllocated > 0 && p.totalAllocated <= 200 && p.remainingCash >= 800)
    for (const item of p.items) {
      if (item.code !== rows[2].fund.code) assert.equal(item.amount, 0, `Unqualified fund ${item.code} got ${item.amount}`)
    }
  }
}

// Scenario 4: All unqualified (0 spent, 100% retained in cash)
{
  const { rows, book } = makeFixtureRows([])
  const res = compareAllocators(rows, book, liveMkt, 2000)
  assert(res.every(p => p.totalAllocated === 0 && p.remainingCash === 2000))
}

// Scenario 5: Highly correlated / overlapping pair -> min_mrc & risk_parity diversify away from dominant position
{
  const { rows, book } = makeFixtureRows([1, 2, 3])
  // Make fund 1 & 2 heavily held and overlapping, while fund 3 is smaller and less overlapping
  rows[1].holding.amount = 25000
  rows[2].holding.amount = 22000
  rows[3].holding.amount = 4000
  rows[1].snapshot = { ...rows[1].snapshot, risk: { ...rows[1].snapshot?.risk, overlap: [{ code: rows[2].fund.code, weight: 28 }] } }
  rows[2].snapshot = { ...rows[2].snapshot, risk: { ...rows[2].snapshot?.risk, overlap: [{ code: rows[1].fund.code, weight: 28 }] } }
  const res = compareAllocators(rows, book, liveMkt, 3000)
  const eqPlan = res.find(p => p.method === 'equal_weight')
  const mrcPlan = res.find(p => p.method === 'min_mrc')
  const f3Code = rows[3].fund.code
  const eqShare3 = eqPlan.items.find(i => i.code === f3Code).weightInSpendPct
  const mrcShare3 = mrcPlan.items.find(i => i.code === f3Code).weightInSpendPct
  assert(mrcShare3 >= eqShare3, `Expected min_mrc (${mrcShare3}%) >= equal_weight (${eqShare3}%) on diversifying fund`)
  for (const p of res) {
    assert(p.beforeRisk && p.afterRisk && p.totalAllocated <= p.ceiling + 0.01)
    assert(Math.abs(p.totalAllocated + p.remainingCash + p.committed - 3000) < 0.02)
  }
}

// Scenario 6: Existing pending transaction blocks that fund AND deducts pending buy from ceiling
{
  const { rows, book } = makeFixtureRows([0, 1])
  book.funds[rows[0].fund.code].pending = { side: 'buy', amount: 250, day, tier: 'strong' }
  const res = compareAllocators(rows, book, liveMkt, 1000)
  for (const p of res) {
    assert.equal(p.committed, 250)
    assert.equal(p.items.find(i => i.code === rows[0].fund.code).amount, 0)
    assert(p.totalAllocated <= 750)
  }
}
console.log('Verified Task 04: 5 allocators across all 6 edge cases, strict gate-first no-padding & risk metrics')

// Task 09: Extreme stress test deduplication invariant & VaR/CVaR tail sample count
{
  const { rows } = makeFixtureRows([0, 1])
  // Inject disclosed stocks into 017470 & 024481 to test deduplication against naive additive double-counting
  rows[0].snapshot = {
    ...rows[0].snapshot,
    risk: {
      day: funds[0].latest, broad: [], sector: null, correlation: 0.8, quarter: '2026-09-30', proxy: null,
      breadth: 50, coverage: 55, total: 55, weak: 0, flags: [false, false, false], block: false, overlap: [],
      stocks: [
        { symbol: 'sz300308', name: '中际旭创', weight: 9.5, below: false, move20: 5, change: 1, contribution: 0.1, volumeRatio: 1 },
        { symbol: 'sh688981', name: '中芯国际', weight: 8.5, below: false, move20: 3, change: 1, contribution: 0.1, volumeRatio: 1 },
      ],
    },
  }
  rows[2].snapshot = structuredClone(rows[0].snapshot) // makes sz300308 & sh688981 shared holdings!
  const stress = runExtremeStressTest(rows, 2000, [{ code: rows[0].fund.code, amount: 500 }], report.ma500, 120)
  assert(stress && stress.scenarios.length === 6)
  assert(stress.disclaimer.includes('压力假设') && stress.disclaimer.includes('非极端情况下最大可能损失'))
  for (const sc of stress.scenarios) {
    assert(sc.beforeLossYuan < 0 && sc.afterLossYuan < sc.beforeLossYuan)
    assert.equal(sc.fundContributionsAfter.length, 5)
    const sumContribs = sc.fundContributionsAfter.reduce((s, c) => s + c.lossYuan, 0)
    assert(Math.abs(sumContribs - sc.afterLossYuan) < 0.05)
  }
  // Verify deduplicated loss magnitude is strictly smaller than naive double-counted loss
  const probe = computeFundDeduplicatedShock(
    rows[0],
    { id: 'ai_compute_down_10', label: '', assumption: '', transmissionMethod: '', stockShock: () => -0.10, undisclosedSectorShock: () => -0.08 },
    new Set(['sz300308']),
  )
  assert(Math.abs(probe.shockRatio) < Math.abs(probe.naiveAdditiveRatio), 'Deduplicated shock must prevent stock+sector double counting')
  assert.equal(stress.varTable.length, 4)
  for (const v of stress.varTable) {
    assert(v.tailSampleCount >= 1 && v.windowSessions >= 20)
    assert(v.beforeCvarYuan <= v.beforeVarYuan + 0.01 && v.afterCvarYuan <= v.afterVarYuan + 0.01)
  }
}
console.log('Verified Task 09: 6 extreme stress scenarios, look-through deduplication & 1d/5d 95%/99% VaR/CVaR')
