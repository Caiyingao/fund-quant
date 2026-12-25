// Node 24. The daily reminder reads the same decisions as the dashboard.
// Only the Actions publishing step appends to the historical research ledger.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'
import { market, buildAllDecisions, parsePortfolio, validateReport } from './engine.mjs'
import { codes } from './strategies.mjs'
import { observe, referenceRisk, historicalStress } from '../frontend/src/portfolioRisk.ts'
import { classify, defenseReview } from '../frontend/src/defense.ts'

const site = 'https://caiyingao.github.io/fund-quant/report.json'
const holdings = 'https://api.github.com/repos/Caiyingao/fund-quant/contents/backend/holdings.json?ref=main'
const stamp = ms => new Date(ms + 28800000).toISOString().slice(0, 19)
const round = x => Math.round(x * 1000) / 1000
const average = xs => xs.length ? round(xs.reduce((s, n) => s + n, 0) / xs.length) : null

function fetchJson(url) {
  const fresh = url + (url.includes('?') ? '&' : '?') + 't=' + Date.now()
  return JSON.parse(execFileSync('curl', ['-q', '-fsS', '--max-time', '12', fresh],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }))
}

export function evaluate(report, book, now) {
  const { pulse, funds } = report
  assert(report.scope === 'portfolio' && pulse.base === report.generated)
  for (const list of [funds, pulse.funds]) assert.deepEqual(list.map(f => f.code), codes)
  const portfolio = parsePortfolio(book)
  const clock = market(pulse, now, false)
  const tail = clock.current && clock.status === '尾盘' && stamp(Date.parse(pulse.generated)).startsWith(clock.day)
  for (const r of clock.rows) {
    if (!tail || r.latest >= clock.day || !(r.band > 0) ||
        (r.live && !stamp(Date.parse(r.asOf)).startsWith(clock.day))) {
      r.live = false
      r.reason = tail ? '时点或误差带异常' : '未取得当前有效尾盘数据'
    }
  }
  const rows = buildAllDecisions(funds, clock, portfolio, report.review)
  return { tail, rows, clock }
}

// Similar confirmed closes, separated by at least ten trading days. Outcome is never a feature.
export function evidence(fund, checked) {
  const series = fund.series
  const end = series.length - 1
  const feature = i => {
    const [, nav, fast, slow] = series[i]
    return [100 * (nav / fast - 1), 100 * (fast / slow - 1), 100 * (nav / series[i - 5][1] - 1)]
  }
  const target = feature(end)
  const returns = []
  for (let i = end - 10; i >= 5; i--) {
    const x = feature(i)
    if (!x.every((v, j) => Number.isFinite(v) && Math.abs(v - target[j]) <= [4, 5, 5][j])) continue
    returns.push(100 * (series[i + 10][1] / series[i][1] - 1))
    i -= 9
  }
  returns.sort((a, b) => a - b)
  const count = returns.length
  const median = count ? round((returns[Math.floor((count - 1) / 2)] + returns[Math.floor(count / 2)]) / 2) : null
  const level = checked.count < 10 || count < 5 ? '样本不足'
    : checked.outside > checked.count * 0.2 || checked.mae > 1 ? '误差偏大' : '可供参考'
  return { count, median, positive: returns.filter(x => x > 0).length,
    errorCount: checked.count, mae: checked.mae, outside: checked.outside, level }
}

// Count dates, not five correlated observations as five independent days.
// Only use sessions with official NAVs for all five funds; a missing batch stays in the denominator.
export function tailQuality(funds, scored, today) {
  const dates = funds[0].series.map(r => r[0]).filter(d => d >= '2026-12-24' && d <= today &&
    funds.every(f => f.series.some(x => x[0] === d))).slice(-20)
  const samples = scored.filter(r => dates.includes(r.day) && r.error !== null)
  const errors = samples.map(r => r.error).sort((a, b) => a - b)
  const full = dates.filter(day => samples.filter(r => r.day === day).length === codes.length)
  const byCutoff = full.filter(day => samples.filter(r => r.day === day).every(r => r.at <= '14:50:00'))
  return { end: dates.at(-1) ?? null, sessions: dates.length, complete: full.length, byCutoff: byCutoff.length,
    count: samples.length, missing: dates.length * codes.length - samples.length,
    mae: average(errors), bias: average(samples.map(r => r.move - r.actual)),
    p90: errors[Math.ceil(errors.length * 0.9) - 1] ?? null,
    outside: samples.filter(r => r.error > r.band).length }
}

const horizonsDays = [1, 5, 10, 20]
export function reconcile(report, history, now) {
  const { pulse, funds } = report
  const { rows, tail } = evaluate(report, report.portfolio, now)
  const records = []
  const seen = new Set()
  for (const entry of history) {
    const { day, at, code, move, band, verdict } = entry
    if (!codes.includes(code) || !['hold', 'buy', 'sell', 'pending'].includes(verdict) ||
        typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day > pulse.day ||
        typeof at !== 'string' || !/^14:(4[5-9]|5\d):\d{2}$/.test(at) ||
        !(move === null || Number.isFinite(move)) || !(band === null || Number.isFinite(band))) continue
    const key = day + code
    if (seen.has(key) || (move !== null && !(band > 0)) ||
        (move === null && ['buy', 'sell'].includes(verdict))) continue
    seen.add(key)
    records.push({ day, at, code, move, band, verdict })
  }
  // One immutable cohort per trading day, including pauses. Never pick a later, better estimate.
  if (tail && !records.some(r => r.day === pulse.day)) {
    for (const r of rows) {
      records.push({ day: pulse.day, at: stamp(Date.parse(pulse.generated)).slice(11), code: r.fund.code,
        move: r.isLiveDecision ? r.estMove : null, band: r.isLiveDecision ? r.snapshot.band : null,
        verdict: r.verdict })
    }
  }
  records.sort((a, b) => a.day.localeCompare(b.day))
  const saved = records.slice(-120 * codes.length)
  const scored = saved.map(r => {
    const series = funds.find(f => f.code === r.code).series
    const i = series.findIndex(s => s[0] === r.day)
    const actual = i > 0 ? round(100 * (series[i][1] / series[i-1][1] - 1)) : null
    const error = actual !== null && r.move !== null ? round(Math.abs(actual - r.move)) : null
    const forward = horizonsDays.map(h => i >= 0 && series[i+h]
      ? round(100 * (series[i+h][1] / series[i][1] - 1)) : null)
    return { ...r, actual, error, forward }
  })
  const valid = scored.filter(r => r.error !== null)
  const signals = scored.filter(r => ['buy', 'sell'].includes(r.verdict))
  const horizons = horizonsDays.map((days, i) => {
    const outcomes = signals.filter(r => r.forward[i] !== null)
      .map(r => r.forward[i] * (r.verdict === 'sell' ? -1 : 1))
    return { days, count: outcomes.length, positive: outcomes.filter(v => v > 0).length, mean: average(outcomes) }
  })
  const byFund = codes.map(code => {
    const checked = valid.filter(r => r.code === code).slice(-20)
    const actions = signals.filter(r => r.code === code && r.forward[2] !== null)
    return { code, count: checked.length, mae: average(checked.map(r => r.error)),
      outside: checked.filter(r => r.error > r.band).length, actions: actions.length,
      correct: actions.filter(r => r.forward[2] * (r.verdict === 'sell' ? -1 : 1) > 0).length }
  })
  const today = stamp(now).slice(0, 10)
  const expected = new Set(funds[0].series.map(x => x[0]).filter(d => d >= '2026-12-24' && d <= today))
  if (pulse.session === '已收盘' && pulse.day === today) expected.add(pulse.day)
  for (const r of saved) expected.add(r.day)
  const daily = [...expected].sort().reverse().slice(0, 20).map(day => {
    const batch = scored.filter(r => r.day === day)
    return { day, at: batch[0]?.at ?? null, valid: batch.filter(r => r.verdict !== 'pending').length,
      rows: batch.map(({ code, verdict, forward }) => ({ code, verdict, forward })) }
  })
  const proof = Object.fromEntries(funds.map((f, i) => [f.code, evidence(f, byFund[i])]))
  const review = { quality: tailQuality(funds, scored, today), records: saved, daily, evidence: proof, byFund, recent: scored.filter(r => r.day === scored.at(-1).day), count: valid.length,
    days: new Set(saved.map(r => r.day)).size, mae: average(valid.map(r => r.error)),
    outside: valid.filter(r => r.error > r.band).length, horizons }
  return review
}

export function refreshTail(report, now, run = execFileSync, currentTime = Date.now) {
  const clock = market(report.pulse, now, false)
  const time = stamp(now).slice(11, 16)
  if (time < '14:45' || time >= '15:00' || clock.live.length === codes.length) return 'Pages'
  const script = join(dirname(fileURLToPath(import.meta.url)), 'intraday.py')
  try {
    const result = JSON.parse(run(process.env.FUND_PYTHON || 'python3', ['-B', script, '--local-tail'], {
      input: JSON.stringify(report), encoding: 'utf8', timeout: 25000, maxBuffer: 2 * 1024 * 1024,
    }))
    assert(result.base === report.generated && result.source === 'local')
    assert.deepEqual(result.funds.map(r => r.code), codes)
    const local = market(result, currentTime(), false)
    if (!local.hasActive || local.status !== '尾盘') return '本机补算无有效行情'
    // Use one timestamp per report. Keep a partially available Pages report if local coverage is worse.
    const published = market(report.pulse, currentTime(), false)
    if (published.live.some(q => !local.live.some(r => r.code === q.code))) return 'Pages'
    report.pulse = result
    return '本机补算'
  } catch {
    return '本机补算不可用，沿用 Pages 检查'
  }
}

// A public remote commit pins the book even when the Contents API is rate limited.
// Never use uncommitted edits, a stale local branch or the deployment's older copy.
export function verifiedBook(run = execFileSync, read = fetchJson) {
  const options = { cwd: dirname(fileURLToPath(import.meta.url)), timeout: 6500, encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }, stdio: ['ignore', 'pipe', 'pipe'] }
  let contents
  try {
    const ref = run('git', ['-c', 'credential.helper=', 'ls-remote', '--exit-code',
      'https://github.com/Caiyingao/fund-quant.git', 'refs/heads/main'], options).trim()
    const match = /^([0-9a-f]{40})\s+refs\/heads\/main$/.exec(ref)
    if (match) contents = run('git', ['--no-replace-objects', 'show', match[1] + ':backend/holdings.json'], options)
  } catch {
    // A recent edit on another device may not exist in the local repository yet.
  }
  if (contents) return { book: JSON.parse(contents), bookSource: 'GitHub main · Git' }
  const file = read(holdings)
  assert(file.encoding === 'base64' && file.sha)
  return { book: JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')), bookSource: 'GitHub main · API' }
}

function remind() {
  const report = fetchJson(site)
  validateReport(report)
  const source = refreshTail(report, Date.now())
  const { book, bookSource } = verifiedBook()
  const now = Date.now()
  const { rows, tail, clock } = evaluate(report, book, now)
  const risk = observe(report.funds, report.pulse.funds, rows.map(r => r.holding.amount))
  const defense = defenseReview(report.funds)
  const additions = rows.filter(r => r.verdict === 'buy').map(r => ({ code: r.fund.code, amount: r.allocation.suggestedAmount }))
  const referenceGroups = referenceRisk(report.ma500, rows, additions)
  const stress = historicalStress(rows, additions)
  const result = { source, bookSource, referenceGroups, stress, cachedNavs: report.cachedNavs ?? [], tailQuality: report.review?.quality,
    researchSummary: report.researchSummary, ma500: report.ma500, scorecard: report.review?.horizons, latestReview: report.review?.daily?.[0], beijing: stamp(now), session: clock.status, tail, generated: report.pulse.generated,
    cash: book.cashPool, observation: risk && { day: risk.day, regime: risk.regime,
      concentration: risk.concentration, downDays: risk.downDays, worstTogether: risk.worstTogether,
      breadth: risk.short.breadth, corr20: risk.short.correlation, corr60: risk.long.correlation,
      volatility: risk.long.volatility, contributions: risk.long.contributions,
      basketState: defense ? classify(defense.now) : null, defense: defense?.now, similarCount: defense?.matches.length },
    funds: rows.map(r => {
      const h = r.holding, s = r.snapshot
      return { code: r.fund.code, evidence: report.review?.evidence?.[r.fund.code], reference: r.guide, dayView: r.dayView,
        latest: r.fund.latest, forDay: r.fund.forDay, verdict: r.verdict,
        label: r.verdictLabel, reason: r.reason, hint: r.plainHint, state: r.state, amount: h.amount,
        netReturnPct: h.netReturnPct, breakevenPct: h.breakevenPct, buy: r.allocation.suggestedAmount,
        priority: r.allocation.priority, sellShares: r.sellSharesNow, lots: [h.freeShares, h.fee05Shares, h.fee15Shares],
        asOf: s.asOf, expires: s.expires, quality: s.quality, valuation: s.valuation, move: r.estMove, band: s.band,
        k: s.bandMultiplier, tailMAE: s.tailMAE, samples: s.history.length,
        hot: s.risk?.sector?.crowding?.hot, risk: s.risk?.flags, drift: s.driftNote }
    }) }
  console.log(JSON.stringify(result))
}

// Keep a dated verdict separately from the intraday price. Neither can authorize a trade.
export function rememberEstimates(report, previous, now = Date.parse(report.pulse.generated)) {
  const { pulse, funds } = report
  const clock = market(pulse, now, false)
  const decisions = clock.hasActive ? buildAllDecisions(funds, clock, parsePortfolio(report.portfolio)) : []
  const saved = {}
  for (const fund of funds) {
    const row = pulse.funds.find(r => r.code === fund.code)
    if (!row) continue
    delete row.lastAdvice
    delete row.lastEstimate
    const old = previous?.[fund.code]
    const decision = decisions.find(r => r.fund.code === fund.code && r.isLiveDecision)
    const prior = old?.advice
    if (decision && decision.verdict !== 'pending') {
      row.lastAdvice = { at: pulse.generated, verdict: decision.verdict }
    } else if (typeof prior?.at === 'string' && prior.at.startsWith(pulse.day) &&
        Date.parse(prior.at) <= now && ['hold', 'buy', 'sell'].includes(prior.verdict)) {
      row.lastAdvice = prior
    }
    if (fund.forDay === pulse.day && row.latest === fund.latest) {
      if (decision?.snapshot.valuation) {
        const { asOf, move } = decision.snapshot.valuation
        row.lastEstimate = { asOf, move, latest: fund.latest }
      } else if (decision) row.lastEstimate = { asOf: row.asOf, move: row.estMove, latest: fund.latest }
      else if (old?.latest === fund.latest && typeof old.asOf === 'string' &&
          old.asOf.startsWith(pulse.day) && Date.parse(old.asOf) <= now && Number.isFinite(old.move)) {
        row.lastEstimate = { asOf: old.asOf, move: old.move, latest: fund.latest }
      }
    }
    if (pulse.session === '已收盘' && fund.forDay === pulse.day && row.latest === fund.latest &&
        !row.closeEstimate && old?.close?.day === pulse.day && old.latest === fund.latest &&
        Number.isFinite(old.close.move) && Math.abs(old.close.move) <= 20) {
      row.closeEstimate = old.close
    }
    if (row.lastEstimate || row.lastAdvice || row.closeEstimate) {
      saved[fund.code] = { ...row.lastEstimate, latest: fund.latest, advice: row.lastAdvice, close: row.closeEstimate }
    }
  }
  return saved
}

function publish() {
  const path = new URL('../frontend/public/report.json', import.meta.url)
  const report = JSON.parse(readFileSync(path, 'utf8'))
  validateReport(report)
  const cache = join(process.env.RUNNER_TEMP, 'fund-quant-review.json')
  const estimates = join(process.env.RUNNER_TEMP, 'fund-quant-estimates.json')
  let older
  if (!existsSync(cache) || !existsSync(estimates)) {
    try { older = fetchJson(site) }
    catch { console.warn('::warning::Cannot recover previous records from Pages') }
  }
  const history = existsSync(cache) ? JSON.parse(readFileSync(cache, 'utf8')) : older?.review?.records ?? []
  const previous = existsSync(estimates) ? JSON.parse(readFileSync(estimates, 'utf8'))
    : Object.fromEntries((older?.pulse?.funds ?? []).map(f => [f.code, { ...f.lastEstimate, latest: f.latest, advice: f.lastAdvice, close: f.closeEstimate }]))
  writeFileSync(estimates, JSON.stringify(rememberEstimates(report, previous, Date.now())))
  report.review = reconcile(report, history, Date.now())
  writeFileSync(cache, JSON.stringify(report.review.records))
  writeFileSync(path, JSON.stringify(report))
  console.log('尾盘快照天数', report.review.days, '已核对估值', report.review.count)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--publish') publish()
  else if (process.argv[2] === '--live') remind()
  else throw Error('Choose --live or --publish')
}
