import type { Fund, Snapshot } from './report'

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
  return { day, short, long, risks, regime: short.score === null ? '缺少宽基数据'
    : ['普遍偏弱', '偏弱', '分化', '偏强', '普遍偏强'][short.score] }
}
