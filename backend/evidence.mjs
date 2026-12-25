import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { classify, defenseReview } from '../frontend/src/defense.ts'
import { PROMOTION_POLICY, STRATEGY_REGISTRY, evaluatePromotion } from './registry.mjs'
import rules from '../frontend/src/params.json' with { type: 'json' }

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const paramHash = digest(rules)
export function traceOf(report, version) {
  const config = STRATEGY_REGISTRY.find(v=>v.id===version)?.params
  const defense = defenseReview(report.funds)
  const bytes = readFileSync(new URL('holdings.json', import.meta.url))
  return {
    parameters: config ? digest(config) : null, commit: process.env.GITHUB_SHA ?? null,
    book: createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex'),
    input: digest({funds:report.funds,pulse:report.pulse,portfolio:report.portfolio}),
    regime: defense ? classify(defense.now) : null,
  }
}

// Only first, versioned cloud observations count. A missing session
// reduces coverage, even if another model produced a complete set that day.
export function scoreForward(records, calendar, version, hash) {
  const sessions = calendar.filter(day => day >= PROMOTION_POLICY.prospectiveAnchor).slice(-500)
  const valid = records.filter(r => r.version === version && r.trace?.parameters === hash &&
    sessions.includes(r.day) && r.move !== null && r.verdict !== 'pending' &&
    r.at <= '14:50:00' && r.quoteTime?.startsWith(r.day+'T') && r.quoteTime.slice(11,16) >= '14:45')
  const full = sessions.filter(day => new Set(valid.filter(r => r.day === day).map(r=>r.code)).size === 5)
  const sampled = valid.filter(r=>full.includes(r.day))
  const outcomes = [5,10,20].map((days,index)=>{
    const rows = sampled.filter(r=>Number.isFinite(r.forward?.[index+1]))
    const actions = rows.filter(r=>['buy','sell'].includes(r.verdict))
    const move = r=>r.forward[index+1]
    return {days, actions:actions.length, wrongBuy:actions.filter(r=>r.verdict==='buy' && move(r)<0).length,
      wrongSell:actions.filter(r=>r.verdict==='sell' && move(r)>0).length,
      missedRise:rows.filter(r=>r.verdict==='hold' && move(r)>=5).length,
      missedDrop:rows.filter(r=>r.verdict==='hold' && move(r)<=-5).length}
  })
  return {version,expected:sessions.length, forwardSessions:full.length, maturedSignals:outcomes[2].actions,
    distinctRegimes:new Set(sampled.map(r=>r.trace.regime).filter(Boolean)).size,
    tailCoverageRate:sessions.length ? full.length/sessions.length : null, outcomes,
    checkpoints:PROMOTION_POLICY.checkpointsDays.map(days=>({days,day:full[days-1]??null}))}
}

export function assessment(report, study) {
  const {funds, review} = report
  const last = funds.map(f=>f.latest).sort()[0]
  const calendar = funds[0].series.map(r=>r[0]).filter(d=>d<=last && funds.every(f=>f.series.some(r=>r[0]===d)))
  const score = (version, hash)=>scoreForward(review.records,calendar,version,hash)
  const base = score(PROMOTION_POLICY.approvedTradingVersion,paramHash)
  const results = study.twoYears.full.results
  const ref = results.find(r=>r.mode==='base')
  const candidates = STRATEGY_REGISTRY.filter(v=>v.status==='candidate_simulation' &&
    results.some(r=>r.mode===v.baseMode)).map(v=>{
    const m = results.find(r=>r.mode===v.baseMode)
    const evidence = score(v.id,digest(v.params))
    const dsr = study.overfit.dsrByMode[v.baseMode]
    const pbo = study.overfit.pboTwoYears
    return evaluatePromotion(v.id,{...evidence, equalDcaGain:study.governance.equalDcaGain,
      gain:m.gain, sharpe:m.sharpe, baselineSharpe:ref.sharpe, drawdown:m.drawdown,
      baselineDrawdown:ref.drawdown, pbo:pbo.pbo, pboReliable:pbo.reliable, dsr:dsr?.dsr,dsrReliable:dsr?.reliable})
  })
  const minute = JSON.parse(readFileSync(new URL('../frontend/src/minute-study.json',import.meta.url)))
  return {...base,candidates,parameters:paramHash,equalDca:study.governance.equalDcaGain,
    dailyEnd:study.full.end,minuteEnd:minute.end, pairedEnd:minute.pairedEnd ?? null, minuteHash:minute.inputSha256, sourceDates:minute.sourceDates}
}
