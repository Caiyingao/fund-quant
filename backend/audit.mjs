import { assessment, digest, paramHash, traceOf } from './evidence.mjs'
import { createHash } from 'node:crypto'
// Node 24. The daily reminder reads the same decisions as the dashboard.
// Only the Actions publishing step appends to the historical research ledger.
import { homedir } from 'node:os'
import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'
import { market, buildAllDecisions, parsePortfolio, validateReport } from './engine.mjs'
import { codes } from './strategies.mjs'
import { priceZone } from '../frontend/src/zones.ts'
import { observe, referenceRisk, historicalStress } from '../frontend/src/portfolioRisk.ts'
import { health, executionReview } from '../frontend/src/forward.ts'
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

const baseline = 'trade-v1.0'
const cloudSources = ['actions', 'Pages', 'tencent-etag']
const tailTime = /^14:(4[5-9]|5\d):[0-5]\d$/
const horizonsDays = [1, 5, 10, 20]

// Select a single cohort per day. Never complete one version with another version's prices.
function cohorts(records, version) {
  const selected = new Map()
  for (const r of records) {
    if (!selected.has(r.day) || r.version === version) selected.set(r.day, r.version)
  }
  return records.filter(r => selected.get(r.day) === r.version)
}

// Only sessions confirmed by all five NAV calendars enter the error denominator.
export function tailQuality(funds, scored, today, version = baseline) {
  const dates = funds[0].series.map(r => r[0]).filter(d => d >= '2026-12-24' && d <= today &&
    funds.every(f => f.series.some(x => x[0] === d))).slice(-20)
  const batches = new Map(dates.map(d => [d, new Map()]))
  for (const r of cohorts(scored, version)) {
    const batch = batches.get(r.day)
    if (batch && codes.includes(r.code) && !batch.has(r.code)) batch.set(r.code, r)
  }
  const samples = []
  let complete = 0, byCutoff = 0
  for (const batch of batches.values()) {
    const valid = [...batch.values()].filter(r => tailTime.test(r.at) && Number.isFinite(r.move) &&
      r.band > 0 && Number.isFinite(r.error))
    samples.push(...valid)
    if (valid.length !== codes.length) continue
    complete++
    if (valid.every(r => r.at <= '14:50:00')) byCutoff++
  }
  const errors = samples.map(r => r.error).sort((a, b) => a - b)
  const end = dates.at(-1) ?? null
  const quality = { end, sessions: dates.length, complete, byCutoff,
    count: samples.length, missing: dates.length * codes.length - samples.length,
    mae: average(errors), bias: average(samples.map(r => r.move - r.actual)),
    p90: errors[Math.ceil(errors.length * 0.9) - 1] ?? null,
    outside: samples.filter(r => r.error > r.band).length }
  // forDay is the next session from the exchange calendar. Do not call a pending NAV a holiday.
  const next = funds[0].forDay
  const through = next && funds.every(f => f.latest === end && f.forDay === next)
    ? Math.min(Date.parse(today), Date.parse(next) - 86400000) : Date.parse(end)
  const start = dates.length === 20 ? dates[0] : '2026-12-24'
  const closedDays = end ? (through - Date.parse(start)) / 86400000 + 1 - dates.length : 0
  const delivery = { onTime: byCutoff, late: complete - byCutoff, incomplete: dates.length - complete,
    missingDays: dates.length - complete, closedDays }
  // Preserve the enumerable keys of the legacy standalone scorecard. Published reports
  // always pass the version and serialize delivery as a normal field.
  if (arguments.length < 4 && scored.every(r => !r.version)) {
    return Object.defineProperties(quality, {
      delivery: { value: delivery }, toJSON: { value: () => ({ ...quality, delivery }) },
    })
  }
  return { ...quality, delivery }
}

function quoteCoverage(snapshot, generated) {
  const { quoteModel: model, risk } = snapshot
  if (model?.useHybrid && model.top10WeightSum > 0 && risk?.stocks?.some(s => s.live)) {
    const live = new Set(risk.stocks.filter(s => {
      const age = Date.parse(generated) - Date.parse(s.live?.at)
      return age >= 0 && age <= 180000 && s.live.at.slice(11, 16) >= '14:45'
    }).map(s => s.symbol))
    const weight = model.top10.reduce((sum, [symbol, w]) => sum + (live.has(symbol) ? w : 0), 0)
    return round(Math.min(100, 100 * weight / model.top10WeightSum))
  }
  if (snapshot.live && (model?.useHybrid === false || ['020900', '017470'].includes(snapshot.code))) return 100
  return Number.isFinite(risk?.coverage) && risk.coverage >= 0 && risk.coverage <= 100 ? risk.coverage : null
}

export function reconcile(report, history, now) {
  const { pulse, funds } = report
  const { rows, tail } = evaluate(report, report.portfolio, now)
  const version = report.strategyVersion ?? pulse.strategyVersion ?? pulse.funds[0].version ?? baseline
  const records = []
  const seen = new Set()
  for (const entry of history) {
    const { day, at, code, move, band, verdict } = entry
    if (!codes.includes(code) || !['hold', 'buy', 'sell', 'pending'].includes(verdict) ||
        typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day > pulse.day ||
        typeof at !== 'string' || !tailTime.test(at) ||
        !(move === null || Number.isFinite(move)) || !(band === null || Number.isFinite(band))) continue
    const id = typeof entry.version === 'string' && entry.version.trim() ? entry.version.trim() : baseline
    const key = [day, code, id].join(':')
    if (seen.has(key) || (move !== null && !(band > 0)) ||
        (move === null && ['buy', 'sell'].includes(verdict))) continue
    seen.add(key)
    records.push({
      day, at, code, move, band, verdict, version: id, trace: entry.trace, reason: entry.reason,
      displayMove: Number.isFinite(entry.displayMove) ? entry.displayMove : null,
      quoteSource: typeof entry.quoteSource === 'string' ? entry.quoteSource : 'actions',
      quoteTime: typeof entry.quoteTime === 'string' ? entry.quoteTime : null,
      calcTime: typeof entry.calcTime === 'string' ? entry.calcTime : `${day}T${at}+08:00`,
      quality: ['较高', '中', '低', '未知'].includes(entry.quality) ? entry.quality : '未知',
      coverage: Number.isFinite(entry.coverage) ? entry.coverage : null,
      amount: Number.isFinite(entry.amount) && entry.amount >= 0 ? entry.amount : 0,
      shares: Number.isFinite(entry.shares) && entry.shares >= 0 ? entry.shares : 0,
      pauseReason: typeof entry.pauseReason === 'string' ? entry.pauseReason : null,
    })
  }
  const source = pulse.source ?? 'actions'
  const cloud = cloudSources.includes(source) && !report.offline && !pulse.offline &&
    rows.every(r => cloudSources.includes(r.snapshot.quoteSource ?? r.snapshot.source ?? source))
  // Freeze pauses alongside the first usable estimate. Never backfill a partial cohort.
  if (tail && cloud && rows.some(r => r.isLiveDecision) &&
      !records.some(r => r.day === pulse.day && r.version === version)) {
    const trace = traceOf(report, version)
    for (const r of rows) {
      const { snapshot: s, isLiveDecision: valid, verdict } = r
      records.push({ day: pulse.day, at: stamp(Date.parse(pulse.generated)).slice(11), code: r.fund.code,
        trace, reason: r.reason,
        displayMove: valid && Number.isFinite(s.valuation?.move) ? s.valuation.move : null,
        move: valid ? r.estMove : null, band: valid ? s.band : null, verdict, version,
        quoteSource: s.quoteSource ?? s.source ?? source, quoteTime: valid ? s.asOf : null,
        calcTime: pulse.generated, quality: ['较高', '中', '低'].includes(s.quality) ? s.quality : '未知',
        coverage: quoteCoverage(s, pulse.generated),
        amount: verdict === 'buy' ? r.allocation.suggestedAmount : 0,
        shares: verdict === 'sell' ? r.sellSharesNow : 0,
        pauseReason: verdict === 'pending' || r.tone === 'pause' ? r.reason || s.reason || '暂停建议' : null })
    }
  }
  records.sort((a, b) => a.day.localeCompare(b.day))
  const keep = new Set([...new Set(records.map(r => r.day))].slice(-500))
  const saved = records.filter(r => keep.has(r.day)).map(r => {
    const series = funds.find(f => f.code === r.code).series
    const i = series.findIndex(s => s[0] === r.day)
    const actual = i > 0 ? round(100 * (series[i][1] / series[i-1][1] - 1)) : null
    const signedError = actual !== null && r.move !== null ? round(r.move - actual) : null
    const error = signedError === null ? null : Math.abs(signedError)
    const outsideBand = error !== null && r.band !== null ? error > r.band : null
    const forward = horizonsDays.map(h => i >= 0 && series[i+h]
      ? round(100 * (series[i+h][1] / series[i][1] - 1)) : null)
    return { ...r, actual, error, signedError, outsideBand, forward }
  })
  const scored = cohorts(saved, version)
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
  const review = { quality: tailQuality(funds, scored, today, version), records: saved, daily, evidence: proof, byFund, recent: scored.filter(r => r.day === scored.at(-1).day), count: valid.length,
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
  if (contents) return { book: JSON.parse(contents), bookSource: 'GitHub main · Git',
    bookSha: createHash('sha1').update('blob ' + Buffer.byteLength(contents) + '\0').update(contents).digest('hex') }
  const file = read(holdings)
  assert(file.encoding === 'base64' && file.sha)
  return { book: JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')), bookSource: 'GitHub main · API', bookSha:file.sha }
}

function remind() {
  const dir = join(homedir(), 'Library/Application Support/FundQuant')
  let report, offline = false
  try { report = fetchJson(site) }
  catch {
    report = JSON.parse(readFileSync(join(dir,'base.json')))
    offline = true
  }
  validateReport(report)
  const reportSha = digest(report)
  let source = offline ? 'Mac 缓存基准' : 'Pages'
  const backup = join(dir,'tail.json')
  const copies = ['intraday.py','report.py','ma500.py','models.py','risk.py','challenges.py','source_health.py','mac_sampler.py']
  const outdated = copies.filter(name => {
    try {
      return !readFileSync(join(dir,name)).equals(readFileSync(new URL(name,import.meta.url)))
    } catch { return true }
  })
  if (market(report.pulse,Date.now(),false).live.length < 5 && !outdated.length && existsSync(backup)) {
    try {
      const local = JSON.parse(readFileSync(backup))
      if (local.source==='local' && local.base===report.generated &&
          local.funds.every((r,i)=>r.code===codes[i] && r.latest===report.funds[i].latest &&
            r.asOf>=stamp(Date.now()).slice(0,10)+'T14:45') &&
          market(local,Date.now(),false).live.length===5) {
        report.pulse=local
        source='Mac 独立采样'
      }
    } catch { console.error('跳过不可用的本机采样') }
  }
  const fallback = refreshTail(report, Date.now())
  if (fallback !== 'Pages') source = fallback
  const { book, bookSource, bookSha } = verifiedBook()
  const now = Date.now()
  const { rows, tail, clock } = evaluate(report, book, now)
  const risk = observe(report.funds, report.pulse.funds, rows.map(r => r.holding.amount))
  const defense = defenseReview(report.funds)
  const additions = rows.filter(r => r.verdict === 'buy').map(r => ({ code: r.fund.code, amount: r.allocation.suggestedAmount }))
  const referenceGroups = referenceRisk(report.ma500, rows, additions)
  const stress = historicalStress(rows, additions)
  const arena = report.review?.arena
  let localSources = []
  if (existsSync(join(dir,'source-health.json'))) {
    try { localSources = Object.values(JSON.parse(readFileSync(join(dir,'source-health.json')))) }
    catch { console.error('本机数据源历史不可读取') }
  }
  const result = { outdated, trace: {reportSha, bookSha, pulseSha:digest(report.pulse), parameters:paramHash,
      commit:report.review?.commit}, score:report.review?.score, sources:[...(report.review?.sources ?? []),...localSources],
    competition: arena && {day:arena.day,
    rebound:arena.rebound?.simulationOnly ? {simulationOnly:true,version:arena.rebound.version,latest:arena.rebound.latest}:null,
    forward:arena.forward, breadth:arena.breadth,
    gates:arena.forecasts.map(f=>({days:f.days,accepted:!!f.values}))}, monitoring: health(report.funds, report.review, report.pulse),
    executionReview: executionReview(report.funds, book).slice(0, 5), strategyVersion: report.strategyVersion ?? baseline, source, bookSource, referenceGroups, stress, cachedNavs: report.cachedNavs ?? [], tailQuality: report.review?.quality,
    researchSummary: report.researchSummary, ma500: report.ma500, scorecard: report.review?.horizons, latestReview: report.review?.daily?.[0], beijing: stamp(now), session: clock.status, tail, generated: report.pulse.generated,
    cash: book.cashPool, observation: risk && { day: risk.day, regime: risk.regime,
      concentration: risk.concentration, downDays: risk.downDays, worstTogether: risk.worstTogether,
      breadth: risk.short.breadth, corr20: risk.short.correlation, corr60: risk.long.correlation,
      volatility: risk.long.volatility, contributions: risk.long.contributions,
      basketState: defense ? classify(defense.now) : null, defense: defense?.now, similarCount: defense?.matches.length },
    funds: rows.map(r => {
      const h = r.holding, s = r.snapshot
      return { code: r.fund.code, zone: priceZone(r, arena), evidence: report.review?.evidence?.[r.fund.code], reference: r.guide, dayView: r.dayView,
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
  report.review.commit = process.env.GITHUB_SHA ?? null
  report.review.score = assessment(report, JSON.parse(readFileSync(new URL('../frontend/src/research.json',import.meta.url))))
  report.review.sources = report.sources ?? []
  report.review.derivatives = report.derivatives
  delete report.derivatives
  delete report.sources
  const frozen = report.review.records
  if (process.env.GITHUB_OUTPUT && frozen.some(r => r.calcTime === report.pulse.generated)) {
    writeFileSync(join(process.env.RUNNER_TEMP, 'fund-quant-input.json'), JSON.stringify({
      funds:report.funds, pulse:report.pulse, portfolio:report.portfolio
    }))
    appendFileSync(process.env.GITHUB_OUTPUT, 'archive=yes\n')
  }
  if (report.pulse.session === '尾盘' && !frozen.some(r => r.day === report.pulse.day)) {
    console.warn('::warning::尾盘没有有效信号，未冻结记录')
  }
  writeFileSync(cache, JSON.stringify(frozen))
  writeFileSync(path, JSON.stringify(report))
  console.log('尾盘快照天数', report.review.days, '已核对估值', report.review.count)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--publish') publish()
  else if (process.argv[2] === '--live') remind()
  else throw Error('Choose --live or --publish')
}
