import { syncFixture } from './nav-window.mjs'
// Stage E comprehensive verification:
// 1. Task 13: Daily/Weekly/Monthly automated review, 4D attribution (data/valuation/timing/sizing + residual),
//    traceability, pending-order exclusion from personal PnL, and zero extra push channels.
// 2. Section 5 Rule 9: Independent future-data leakage audit (tampering same-day close / post-14:50 quotes
//    leaves 14:45 output unchanged) & 3-way cross-path parity (Browser instantPulse vs Python local_tail vs Reminder evaluate)
//    for both display valuation and trading verdict (including HK holiday cross-market missing quotes).
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { evaluate, reconcile } from './audit.mjs'
import { market, buildAllDecisions } from './engine.mjs'
import { instantPulse } from '../frontend/src/instant.ts'
import { buildAutomatedReview } from '../frontend/src/attribution.ts'

const report = JSON.parse(readFileSync(new URL('../frontend/public/report.json', import.meta.url), 'utf8'))

// 1. Task 13: Automated 4D attribution & pending transaction exclusion from personal PnL
{
  const rep = structuredClone(report)
  syncFixture(rep)
  const asOf = rep.funds[0].latest
  const mat10Day = rep.funds[0].series.at(-11)[0]
  rep.codeCommit = 'd567ad5'
  rep.strategyVersion = 'trade-v1.0'
  rep.pulse.funds[0].styleDrift = true
  rep.review = {
    count: 5,
    days: 2,
    mae: 0.45,
    outside: 1,
    horizons: [{ days: 10, count: 1, positive: 0, mean: -2.1 }],
    recent: [],
    records: [
      // Matured 10d buy that lost money -> timing attribution on fund 1 if asOf is normal
      { day: mat10Day, at: '14:46:10', code: rep.funds[1].code, move: 0.3, band: 0.5, verdict: 'buy', actual: 0.2 },
      // On `asOf`: fund 0 outside band -> valuation; fund 1 within band + matured10 < 0 -> timing;
      // fund 2 missing quote -> data; fund 3 above MA20 but cashPool=0 -> sizing; fund 4 normal -> normal
      { day: asOf, at: '14:46:20', code: rep.funds[0].code, move: rep.funds[0].change - 1.8, band: 0.6, verdict: 'hold', actual: rep.funds[0].change },
      { day: asOf, at: '14:46:20', code: rep.funds[1].code, move: rep.funds[1].change, band: 0.6, verdict: 'hold', actual: rep.funds[1].change },
      { day: asOf, at: '14:46:20', code: rep.funds[2].code, move: null, band: null, verdict: 'pending', pauseReason: '重仓股行情缺失', actual: rep.funds[2].change },
      { day: asOf, at: '14:46:20', code: rep.funds[3].code, move: rep.funds[3].change, band: 0.6, verdict: 'hold', actual: rep.funds[3].change },
      { day: asOf, at: '14:46:20', code: rep.funds[4].code, move: rep.funds[4].change, band: 0.6, verdict: 'hold', actual: rep.funds[4].change },
    ],
  }
  // Force fund 1's 10d return from mat10Day to be negative, fund 3 above MA20, fund 4 below MA20
  const mIdx = rep.funds[1].series.findIndex(x => x[0] === mat10Day)
  rep.funds[1].series[mIdx][1] = rep.funds[1].series.at(-1)[1] * 1.05
  rep.funds[3].series.at(-1)[2] = rep.funds[3].series.at(-1)[1] * 0.95
  rep.funds[4].series.at(-1)[2] = rep.funds[4].series.at(-1)[1] * 1.05

  const bookClean = structuredClone(rep.portfolio)
  bookClean.cashPool = 0
  const bookWithPending = structuredClone(bookClean)
  bookWithPending.funds['024481'].pending = { side: 'buy', amount: 8888.88, day: asOf, tier: 'strong' }

  const revClean = buildAutomatedReview(rep, bookClean, [
    { id: 'trade-v1.0', label: '现行正式策略', gain: 49.07, drawdown: -19.37, decision: 'approved' },
    { id: 'cand-mix-v1', label: '综合策略候选', gain: 56.41, drawdown: -19.65, decision: 'continue_observation' },
  ])
  const revPending = buildAutomatedReview(rep, bookWithPending)
  assert(revClean && revPending)
  const partial = structuredClone(rep)
  const advanced = partial.funds[0]
  advanced.latest = advanced.forDay
  advanced.series.push([advanced.latest, 99, 99, 99, null, null])
  advanced.change = 999
  const aligned = buildAutomatedReview(partial, bookClean)
  assert.equal(aligned.daily.confirmedEquityYuan, revClean.daily.confirmedEquityYuan)
  assert.equal(aligned.monthly.windowEnd, asOf)
  assert.equal(aligned.monthly.equalWeightBenchmarkRet20dPct, revClean.monthly.equalWeightBenchmarkRet20dPct)
  // Unconfirmed pending order MUST NOT change personal confirmed equity or daily PnL!
  assert.equal(revPending.daily.pendingOrdersExcludedCount, 1)
  assert.equal(revPending.daily.confirmedEquityYuan, revClean.daily.confirmedEquityYuan)
  assert.equal(revPending.daily.confirmedDayPnlYuan, revClean.daily.confirmedDayPnlYuan)
  assert.equal(revClean.daily.traceability.codeCommit, 'd567ad5')
  assert.equal(revClean.daily.traceability.tradingVersion, 'trade-v1.0')

  const cats = revClean.daily.funds.map(f => f.primaryCategory)
  assert.deepEqual(cats, ['valuation', 'timing', 'data', 'sizing', 'normal'])
  assert(revClean.daily.funds.every(f => Number.isFinite(f.unexplainedResidualPctPt)))
  assert(revClean.weekly.sessions >= 1 && revClean.monthly.sessions === 20)
  assert(revClean.pushPolicy.includes('不新增任何推送渠道'))
}
console.log('Verified Task 13: Daily/Weekly/Monthly review, 4D attribution + residual & pending-order PnL isolation')

// 2. Section 5 Rule 9: Cross-path parity (Browser instantPulse vs Python local_tail vs Reminder evaluate)
//    AND Future-quote tampering invariance (14:53 quote & HK holiday missing quote)
{
  const day = '2026-12-25' // Friday A-share open, HK closed for Christmas!
  const prev = '2026-12-24'
  const basketEtfs = ['sh515880', 'sh588200', 'sz159995', 'sh515260', 'sz159915', 'sh510300', 'sh512100']
  const baseRep = structuredClone(report)
  baseRep.generated = `${day}T08:20:00+08:00`
  baseRep.pulse.base = baseRep.generated
  baseRep.pulse.day = day
  baseRep.pulse.session = '盘中'
  baseRep.pulse.generated = `${day}T13:50:00+08:00`
  baseRep.portfolio.cashPool = 2000

  for (const [idx, f] of baseRep.funds.entries()) {
    f.series = f.series.filter(r => r[0] < prev)
    const lastRow = f.series.at(-1)
    f.series.push([prev, lastRow[1], lastRow[2], lastRow[3], lastRow[4] ?? null, lastRow[5] ?? null])
    f.latest = prev
    f.forDay = day
    const snap = baseRep.pulse.funds[idx]
    snap.latest = prev
    snap.quality = '中'
    snap.band = 0.55
    snap.history = []
    snap.tailMAE = null
    const syms = f.code === '020900' ? ['sh515880'] : f.code === '017470' ? ['sh588200'] : basketEtfs
    const closes = Object.fromEntries(syms.map(s => [s, 1.500]))
    const isHybrid = f.code === '016874' // GF with A-share + HK top10 (HK closed today!)
    snap.quoteModel = {
      symbols: syms,
      closes,
      useHybrid: isHybrid,
      top10: isHybrid ? [['sz300308', 24], ['hk06869', 12]] : [],
      top10WeightSum: isHybrid ? 36 : 0,
      beta: isHybrid ? [0.40, ...syms.map((_, k) => (k === 0 ? 0.50 : 0.0))] : syms.map((_, k) => (k === 0 ? 0.92 : 0.0)),
      diagnostics: { quality: '中', band: 0.55 },
    }
    if (f.code === '024481' || f.code === '016874') {
      snap.valuationModel = {
        ...structuredClone(snap.quoteModel),
        beta: isHybrid ? [0.65, ...syms.map((_, k) => (k === 0 ? 0.25 : 0.0))] : syms.map((_, k) => (k === 0 ? 0.80 : 0.0)),
        diagnostics: { quality: '较高' },
      }
    } else {
      delete snap.valuationModel
    }
  }

  function makeTencentLine(sym, hhmmss, price, prevClose) {
    const arr = Array(32).fill('')
    arr[2] = sym.slice(2)
    arr[3] = String(price)
    arr[4] = String(prevClose)
    arr[30] = `20261225${hhmmss}`
    return `v_${sym}="${arr.join('~')}";`
  }

  // Raw quote at 14:46:30 (note: hk06869 has stale yesterday timestamp 20261224160000 due to HK Christmas holiday!)
  const raw1446 =
    basketEtfs.map(s => makeTencentLine(s, '144630', 1.530, 1.500)).join('') + // +2.00%
    makeTencentLine('sz300308', '144625', 103.00, 100.00) + // +3.00%
    'v_hk06869="100~长飞~06869~12.50~12.00~0~~~~~~~~~~~~~~~~~~~~~~~~~2026/12/24 16:00:00~";'

  const now1447 = Date.parse(`${day}T14:47:00+08:00`)
  const browserPulse = instantPulse(baseRep, raw1446, now1447)
  assert(browserPulse && browserPulse.session === '尾盘')

  // Inject an illegal future post-14:50 quote (14:53:00) while clock is 14:47:00 -> MUST NOT leak into 14:47 result!
  const rawWithFutureLeak = raw1446 + makeTencentLine('sz300308', '145300', 119.00, 100.00)
  const browserPulseTampered = instantPulse(baseRep, rawWithFutureLeak, now1447)
  assert.deepEqual(browserPulseTampered, browserPulse, 'Future 14:53 quote leaked into 14:47 instantPulse!')

  // Run Python local_tail via inline python harness feeding exact same 14:46 ticks (including stale Dec-24 HK quote)
  const pyScript = `
import json, sys
from datetime import datetime
from zoneinfo import ZoneInfo
sys.path.insert(0, 'backend')
from intraday import BASKET, local_tail
TZ = ZoneInfo('Asia/Shanghai')
rep = json.load(sys.stdin)
now = datetime.fromisoformat('2026-12-25T14:47:00+08:00')
ticks = {s: (datetime.fromisoformat('2026-12-25T14:46:30+08:00'), 2.0, 1.5) for s in BASKET}
ticks['sz300308'] = (datetime.fromisoformat('2026-12-25T14:46:25+08:00'), 3.0, 100.0)
ticks['hk06869'] = (datetime.fromisoformat('2026-12-24T16:00:00+08:00'), 4.1667, 12.0)
out = local_tail(rep, clock=lambda: now, fetch=lambda syms: ticks)
print(json.dumps(out))
`
  const localPy = '/Users/caiyingao/Documents/Codex/2026-12-22/a/work/xa-env/bin/python'
  const pyBin = process.env.FUND_PYTHON || (existsSync(localPy) ? localPy : 'python3')
  const pyPulse = JSON.parse(execFileSync(pyBin, ['-c', pyScript], {
    cwd: join(dirname(fileURLToPath(import.meta.url)), '..'),
    input: JSON.stringify(baseRep),
    encoding: 'utf8',
  }))

  // Compare Browser vs Python vs Reminder decision rows on BOTH display valuation & trading values!
  const repBrowser = { ...structuredClone(baseRep), pulse: browserPulse }
  const repPython = { ...structuredClone(baseRep), pulse: pyPulse }
  const evalBrowser = evaluate(repBrowser, baseRep.portfolio, now1447)
  const evalPython = evaluate(repPython, baseRep.portfolio, now1447)
  const uiRows = buildAllDecisions(baseRep.funds, market(browserPulse, now1447, false), baseRep.portfolio)

  for (let i = 0; i < 5; i++) {
    assert.equal(browserPulse.funds[i].estMove, pyPulse.funds[i].estMove, `Trading estMove mismatch on fund ${i}`)
    assert.equal(browserPulse.funds[i].valuation?.move, pyPulse.funds[i].valuation?.move, `Display valuation mismatch on fund ${i}`)
    assert.equal(evalBrowser.rows[i].verdict, evalPython.rows[i].verdict)
    assert.equal(evalBrowser.rows[i].verdict, uiRows[i].verdict)
    assert.equal(evalBrowser.rows[i].allocation.suggestedAmount, evalPython.rows[i].allocation.suggestedAmount)
    assert.equal(evalBrowser.rows[i].sellSharesNow, evalPython.rows[i].sellSharesNow)
  }
  // Specifically check 016874 (index 4): trading move = 0.40*3.0 + 0.50*2.0 = 2.20%; display valuation = 0.65*3.0 + 0.25*2.0 = 2.45%
  // Stale Dec-24 HK quote was cleanly ignored on HK Christmas holiday!
  assert.equal(browserPulse.funds[4].estMove, 2.2)
  assert.equal(browserPulse.funds[4].valuation?.move, 2.45)
}
console.log('Verified Section 5 Rule 9: Future-quote non-leakage, HK holiday isolation & 3-path Browser/Python/Reminder parity')
