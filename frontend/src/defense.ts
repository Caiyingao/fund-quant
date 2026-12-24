import type { Fund } from './report'

type History = Pick<Fund, 'series'>
type Stage = 20 | 50 | 80
const average = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length

// Close-only five-fund breadth. Daily equal weights here measure market stress, not simulated fills.
export function defensePath(funds: History[], expected: 4 | 5 = 5) {
  const dates = funds[0]?.series.map(r => r[0]) ?? []
  if (funds.length !== expected || funds.some(f => f.series.length !== dates.length ||
    f.series.some((r, i) => r[0] !== dates[i] || !(r[1] > 0)))) return []
  const index: number[] = [1]
  let stage: Stage = 50
  let shock = 0, fading = 0, rebound = 0, strong = 0, changed = 0
  return dates.map((day, i) => {
    const rows = funds.map(f => f.series[i])
    if (i) index.push(index[i - 1] * average(rows.map((r, j) => r[1] / funds[j].series[i - 1][1])))
    const breadth = rows.filter(r => r[1] >= r[2]).length
    const uptrend = rows.filter(r => r[2] > r[3]).length
    const dd = 100 * (index[i] / Math.max(...index.slice(Math.max(0, i - 20), i + 1)) - 1)
    const ret5 = i < 5 ? 0 : 100 * (index[i] / index[i - 5] - 1)
    shock = breadth <= 1 && dd <= -8 ? shock + 1 : 0
    fading = breadth <= 2 ? fading + 1 : 0
    rebound = breadth >= 3 && ret5 > 0 ? rebound + 1 : 0
    strong = breadth >= 4 && uptrend >= 3 && ret5 > 0 ? strong + 1 : 0
    const previous: Stage = stage
    if (shock >= 2) stage = 20
    else if (stage === 80 && fading >= 2) stage = 50
    else if (stage === 20 && rebound >= 3) stage = 50
    else if (stage === 50 && strong >= 5 && i - changed >= 5) stage = 80
    if (stage !== previous) changed = i
    return { day, stage, since: dates[changed], breadth, uptrend, dd, ret5, shock, rebound, strong, index: index[i] }
  })
}

// Keep outcomes completely outside the matching features. Do not use analogues for allocation.
export function defenseReview(funds: History[]) {
  const path = defensePath(funds)
  const now = path.at(-1)
  if (!now || path.length < 21) return null
  const matches: { day: string; offset: number; distance: number; returns: number[] }[] = []
  const candidates = path.slice(20, -20).map((x, j) => ({
    offset: j + 20,
    distance: Math.hypot((x.dd - now.dd) / 8, (x.ret5 - now.ret5) / 5,
      (x.breadth - now.breadth) / 2, (x.uptrend - now.uptrend) / 2),
  })).sort((a, b) => a.distance - b.distance)
  for (const { offset, distance } of candidates) {
    if (distance > 1.5 || matches.length >= 8) break
    if (matches.some(m => Math.abs(m.offset - offset) < 20)) continue
    const row = path[offset]
    matches.push({ day: row.day, offset, distance,
      returns: [5, 10, 20].map(h => 100 * (path[offset + h].index / row.index - 1)) })
  }
  return { now, matches }
}

// Experimental classification of the fund basket at the confirmed close.
type Phase = ReturnType<typeof defensePath>[number]
export function classify(phase: Phase) {
  if (phase.shock >= 2 || phase.ret5 <= -10) return '急跌'
  if (phase.breadth <= 2 && (phase.ret5 < 0 || phase.dd <= -5)) return '下行'
  if (phase.strong >= 3) return '上行'
  return '震荡'
}
