import type { Fund, Snapshot, Ma500 } from './report'

type Slice = Pick<Fund, 'code' | 'series'>
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const dot = (x: number[], y: number[]) => sum(x.map((v, i) => v * y[i]))

// Equal weights describe the five-fund opportunity set, independent of personal positions.
export function basket(funds: Slice[], broad: (boolean | null)[], window: number, amounts?: number[], expected: 4 | 5 = 5) {
  const dates = funds[0]?.series.slice(-window - 1).map(r => r[0])
  if (funds.length !== expected || dates.length !== window + 1) return null
  const centered: number[][] = []
  for (const fund of funds) {
    const series = fund.series.slice(-window - 1)
    if (series.length !== dates.length || series.some((r, i) => r[0] !== dates[i] || !(r[1] > 0))) return null
    const returns = series.slice(1).map((r, i) => r[1] / series[i][1] - 1)
    const mean = sum(returns) / window
    centered.push(returns.map(v => v - mean))
  }
  const capital = amounts ?? funds.map(() => 1)
  const total = sum(capital)
  const weights = capital.map(v => total > 0 ? v / total : 0)
  const portfolio = centered[0].map((_, i) => dot(weights, centered.map(row => row[i])))
  const variance = dot(portfolio, portfolio)
  const volatility = Math.sqrt(252 * variance / (window - 1))
  const contributions = centered.map((x, i) => variance ? weights[i] * dot(x, portfolio) / variance : null)
  const pairs: { a: string; b: string; corr: number }[] = []
  centered.forEach((x, i) => {
    for (let j = i + 1; j < centered.length; j++) {
      const y = centered[j]
      const scale = Math.sqrt(dot(x, x) * dot(y, y))
      if (scale > 0) pairs.push({ a: funds[i].code, b: funds[j].code, corr: dot(x, y) / scale })
    }
  })
  pairs.sort((a, b) => b.corr - a.corr)
  const breadth = funds.filter(f => {
    const r = f.series.at(-1)!
    return r[1] >= r[2]
  }).length
  const score = broad.length === 2 && !broad.includes(null)
    ? broad.filter(b => !b).length + Number(breadth >= 2) + Number(breadth >= 4) : null
  return { volatility, weights, contributions, pairs, breadth, score,
    correlation: pairs.length === expected * (expected - 1) / 2 ? sum(pairs.map(p => p.corr)) / pairs.length : null }
}

export function observe(funds: Fund[], snapshots: Snapshot[], amounts: number[]) {
  const day = funds[0]?.latest
  const risks = funds.map(f => snapshots.find(s => s.code === f.code && s.risk?.day === day)?.risk)
  const broad = risks[0]?.broad.map(b => b?.below ?? null) ?? []
  const short = basket(funds, broad, 20, amounts)
  const long = basket(funds, broad, 60, amounts)
  if (!short || !long) return null
  const together = funds[0].series.slice(-60).map((r, i) => {
    const moves = funds.map(f => f.series.at(i - 60)![1] / f.series.at(i - 61)![1] - 1)
    return { day: r[0], move: dot(long.weights, moves), allDown: moves.every(x => x < 0) }
  }).filter(x => x.allDown).sort((a, b) => a.move - b.move)
  return { day, short, long, risks, concentration: concentration(funds, risks, long.weights, amounts),
    downDays: together.length, worstTogether: together[0] ?? null, regime: short.score === null ? '缺少宽基数据'
    : ['普遍偏弱', '偏弱', '分化', '偏强', '普遍偏强'][short.score] }
}

// Current fund weights applied to published holdings. Do not infer the undisclosed portion.
function concentration(funds: Fund[], risks: (Snapshot['risk'])[], weights: number[], amounts: number[]) {
  const exposures = new Map<string, { symbol: string; name: string; weight: number; codes: string[] }>()
  const quarters = new Set<string>()
  let covered = 0
  risks.forEach((risk, i) => {
    if (!risk?.quarter || !weights[i]) return
    quarters.add(risk.quarter)
    for (const stock of risk.stocks) {
      const row = exposures.get(stock.symbol) ?? { symbol: stock.symbol, name: stock.name, weight: 0, codes: [] }
      row.weight += weights[i] * stock.weight
      covered += weights[i] * stock.weight
      row.codes.push(funds[i].code)
      exposures.set(stock.symbol, row)
    }
  })
  const shared = [...exposures.values()].filter(x => x.codes.length > 1).sort((a, b) => b.weight - a.weight)
  const sharedWeight = sum(shared.map(x => x.weight))
  return { covered, quarters: [...quarters], sharedWeight, top: shared.slice(0, 5),
    shockLoss: sum(amounts) * sharedWeight / 100 * 0.05 }
}


// Group entire fund positions by their current reference. This is not a look-through industry weight.
export function referenceRisk(reference: Ma500 | null | undefined,
  rows: { fund: Pick<Fund, 'code' | 'latest'>; holding: { amount: number } }[],
  additions: { code: string; amount: number }[] = []) {
  if (!reference || reference.missing?.length !== 0 || rows.length !== 5) return null
  const groups = new Map<string, { name: string; codes: string[]; amount: number; added: number }>()
  let total = 0, added = 0
  for (const { fund, holding } of rows) {
    const symbol = reference.matches[fund.code]?.symbol
    const name = reference.levels[symbol]?.name
    if (fund.latest !== reference.day || !name || !Number.isFinite(holding.amount) || holding.amount < 0) return null
    const extra = additions.find(a => a.code === fund.code)?.amount ?? 0
    if (!holding.amount && !extra) continue
    const g = groups.get(symbol) ?? { name, codes: [], amount: 0, added: 0 }
    g.codes.push(fund.code)
    g.amount += holding.amount
    g.added += extra
    groups.set(symbol, g)
    total += holding.amount
    added += extra
  }
  if (!total) return null
  const percent = (n: number) => Math.round(n * 1000) / 10
  return { day: reference.day, groups: [...groups.values()].map(g => ({
    name: g.name, codes: g.codes, current: percent(g.amount / total),
    after: percent((g.amount + g.added) / (total + added)),
    shockLoss: Math.round((g.amount + g.added) * 5) / 100,
  })).sort((a, b) => b.after - a.after) }
}

// Reprice today's confirmed positions on the same historical date for every fund.
// Never combine five independent worst days or turn a stress loss into a forecast.
export function historicalStress(rows: { fund: Pick<Fund, 'series' | 'code' | 'latest'>; holding: { amount: number } }[],
  additions: { code: string; amount: number }[] = []) {
  const n = 120
  const days = rows[0]?.fund.series.slice(-n - 1).map(r => r[0])
  if (rows.length !== 5 || days.length !== n + 1 || !rows.some(r => r.holding.amount > 0)) return null
  const observations = days.slice(1).map(day => ({ day, current: 0, after: 0 }))
  for (const { fund, holding } of rows) {
    const prices = fund.series.slice(-n - 1)
    const add = additions.find(a => a.code === fund.code)?.amount ?? 0
    if (fund.latest !== days[n] || prices.length !== n + 1 ||
        prices.some((r, i) => r[0] !== days[i] || !(r[1] > 0))) return null
    observations.forEach((sample, i) => {
      const change = prices[i + 1][1] / prices[i][1] - 1
      sample.current += change * holding.amount
      sample.after += change * (holding.amount + add)
    })
  }
  const cents = (x: number) => Math.round(x * 100) / 100
  const summarize = (key: 'current' | 'after') => {
    const worst = observations.slice().sort((a, b) => a[key] - b[key]).slice(0, 6)
    return { day: worst[0].day, worst: cents(worst[0][key]), mean: cents(sum(worst.map(r => r[key])) / 6) }
  }
  return { end: days[n], current: summarize('current'), after: summarize('after') }
}
