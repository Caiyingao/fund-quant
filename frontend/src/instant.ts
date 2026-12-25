import type { Pulse, Report, Snapshot } from './report'

export interface QuoteModel {
  symbols: string[]
  closes: Record<string, number>
  useHybrid: boolean
  top10: [string, number][]
  top10WeightSum: number
  beta: number[]
}

type Tick = { time: number; move: number; prev: number }
const cn = (ms: number) => new Date(ms + 28800000).toISOString().slice(0, 19)
const stamp = (ms: number) => cn(ms) + '+08:00'

function valid(model?: QuoteModel): model is QuoteModel {
  return !!model && Array.isArray(model.symbols) && model.symbols.length >= 1 && model.symbols.length <= 7 &&
    model.symbols.every(s => /^(sh|sz)\d{6}$/.test(s) && model.closes?.[s] > 0) &&
    Array.isArray(model.top10) && model.top10.length <= 10 && !!model.top10.length === model.useHybrid &&
    model.top10.every(([s, w]) => /^((sh|sz|bj)\d{6}|hk\d{5})$/.test(s) && w > 0 && w <= 100) &&
    (!model.useHybrid || Math.abs(model.top10.reduce((sum, [, w]) => sum + w, 0) - model.top10WeightSum) < 0.06) &&
    Array.isArray(model.beta) && model.beta.length === model.symbols.length + Number(model.useHybrid) &&
    model.beta.every(Number.isFinite)
}

function quotes(raw: string, start: number, end: number) {
  const ticks = new Map<string, Tick>()
  for (const [, symbol, line] of raw.matchAll(/v_([a-z]{2}\d{5,6})="([^"]+)"/g)) {
    const f = line.split('~')
    const ratio = Number(f[3]) / Number(f[4])
    const digits = f[30]?.replace(/\D/g, '')
    if (digits?.length !== 14 || symbol.slice(2) !== f[2] || !(Number(f[4]) > 0)) continue
    const time = Date.parse(digits.replace(/^(.{4})(..)(..)(..)(..)(..)$/, '$1-$2-$3T$4:$5:$6+08:00'))
    const [low, high] = symbol.startsWith('hk') ? [0.4, 2] : [0.79, 1.21]
    if (time >= start && time <= end && ratio >= low && ratio <= high)
      ticks.set(symbol, { time, move: (ratio - 1) * 100, prev: Number(f[4]) })
  }
  return ticks
}

function price(model: QuoteModel | undefined, ticks: Map<string, Tick>, cutoff: number) {
  if (!valid(model)) return null
  const factors: number[] = []
  const times: number[] = []
  for (const symbol of model.symbols) {
    const tick = ticks.get(symbol)
    if (!tick || Math.abs(model.closes[symbol] / tick.prev - 1) > 0.005) return null
    factors.push(tick.move)
    times.push(tick.time)
  }
  if (model.useHybrid) {
    let total = 0, weight = 0
    for (const [s, w] of model.top10) {
      const tick = ticks.get(s)
      if (!tick) continue
      weight += w
      total += w * tick.move
      times.push(tick.time)
    }
    if (weight < 0.45 * model.top10WeightSum) return null
    factors.unshift(total / weight)
  }
  const move = model.beta.reduce((acc, b, i) => acc + b * factors[i], 0)
  if (!Number.isFinite(move) || Math.abs(move) > 20) return null
  const oldest = Math.min(...times)
  return { move: Number(move.toFixed(2)), asOf: stamp(oldest), expires: stamp(Math.min(cutoff, oldest + 600000)) }
}

function estimate(row: Snapshot, ticks: Map<string, Tick>, cutoff: number): Snapshot | null {
  const base = price(row.quoteModel, ticks, cutoff)
  if (!base || !(row.band && row.band > 0)) return null
  const candidate = row.valuationModel
  const valuation = candidate && ['中', '较高'].includes(candidate.diagnostics?.quality)
    ? price(candidate, ticks, cutoff) ?? undefined : undefined
  const active = ['中', '较高'].includes(row.quality) && !(row.history.length >= 5 && (row.tailMAE ?? 0) > 1.5)
  const risk = row.risk && { ...row.risk, stocks: row.risk.stocks.map(stock => {
    const tick = ticks.get(stock.symbol)
    return { ...stock, live: tick ? { at: stamp(tick.time), move: tick.move } : undefined }
  }) }
  return { ...row, risk, valuation, estMove: base.move, asOf: base.asOf,
    expires: base.expires, signal: active ? '估算有效' : '暂停',
    tone: active ? 'hold' : 'pause', reason: active ? '浏览器按最新行情重算' : '估算质量低，暂停建议' }
}

export function instantPulse(report: Report, raw: string, now: number): Pulse | null {
  const day = cn(now).slice(0, 10), at = cn(now).slice(11, 16)
  const base = report.pulse
  if (!base || base.base !== report.generated || (base.day === day && base.session === '休市') ||
      at < '09:30') return null
  const lunch = at >= '11:30' && at < '13:00'
  const when = (t: string) => Date.parse(day + 'T' + t + ':00+08:00')
  const closed = at >= '15:00'
  const tail = at >= '14:45' && !closed
  const cutoff = when(tail ? '15:00' : at < '13:00' ? '11:30' : '14:45')
  const start = when(tail ? '14:45' : at >= '13:00' ? '13:00' : '09:30')
  // During breaks accept only marks near the relevant session close. Never enable actions.
  const ticks = closed ? quotes(raw, when('15:00'), now)
    : lunch ? quotes(raw, when('11:30'), now)
    : quotes(raw, Math.max(start, now - 180000), now)
  if (lunch) for (const [sym, tick] of ticks) {
    if (sym.startsWith('hk') && tick.time > when('11:31')) ticks.delete(sym)
  }
  if (closed) for (const [sym, tick] of ticks) {
    const close = when(sym.startsWith('hk') ? '16:00' : '15:00')
    if (tick.time < close || tick.time > close + 900000) ticks.delete(sym)
  }
  let count = 0
  const funds = base.funds.map((old, i): Snapshot => {
    const f = report.funds[i]
    const next = f.forDay === day && f.latest === old.latest && f.latest < day ? estimate(old, ticks, cutoff) : null
    if (next && (!old.asOf || next.asOf! >= old.asOf)) {
      count++
      if (lunch || closed) {
        const mark = next.valuation ? { day, move: next.valuation.move, adaptive: true } : { day, move: next.estMove! }
        return { ...next, valuation: undefined, ...(closed ? { closeEstimate: mark } : { noonEstimate: mark }),
          asOf: undefined, expires: undefined, estMove: null, tone: 'pause', signal: '暂停',
          reason: closed ? '收盘估算仅供参考' : '午间估算仅供参考' }
      }
      return next
    }
    // Retain the last mark for display only. Never mix older quotes into a fresh decision.
    const risk = old.risk && { ...old.risk, stocks: old.risk.stocks.map(s => ({ ...s, live: undefined })) }
    return { ...old, risk, valuation: undefined, asOf: undefined, expires: undefined, estMove: null, signal: '暂停', tone: 'pause',
      reason: '当前行情不足，保留上次估算', lastEstimate: old.asOf && old.estMove != null
        ? { asOf: old.valuation?.asOf ?? old.asOf, move: old.valuation?.move ?? old.estMove, latest: old.latest } : old.lastEstimate }
  })
  return count ? { day, base: report.generated, generated: stamp(now),
    session: closed ? '已收盘' : lunch ? '午休' : tail ? '尾盘' : '盘中',
    source: 'browser', funds } : null
}

let nextRequest = 0
export async function refreshPrices(report: Report): Promise<{ pulse?: Pulse; message: string; attempted?: boolean }> {
  const now = Date.now(), at = cn(now).slice(11, 16), today = cn(now).slice(0, 10)
  if (at < '09:30' || !report.funds.some(f => f.forDay === today))
    return { message: '当前无可刷新盘中行情' }
  if (now < nextRequest) return { message: '稍后再试，保留上次估算' }
  const symbols = new Set<string>()
  for (const row of report.pulse?.funds ?? []) {
    for (const m of [row.quoteModel, row.valuationModel]) {
      if (!valid(m)) continue
      m.symbols.forEach(s => symbols.add(s))
      m.top10.forEach(([s]) => symbols.add(s))
    }
  }
  if (!symbols.size) return { message: '模型尚未就绪' }
  nextRequest = now + 10000
  try {
    const res = await fetch('https://qt.gtimg.cn/q=' + [...symbols].join(','), {
      signal: AbortSignal.timeout(7000), credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
    })
    if (res.status === 403 || res.status === 429) nextRequest = Date.now() + 60000
    if (!res.ok) throw new Error(String(res.status))
    const raw = new TextDecoder('gb18030').decode(await res.arrayBuffer())
    const pulse = instantPulse(report, raw, Date.now())
    if (pulse) return { attempted: true, pulse, message: pulse.session === '已收盘' ? '已按收盘行情重算，仅供参考'
      : pulse.session === '午休' ? '午休，上午收盘行情仅供参考'
      : '已重算 ' + pulse.funds.filter(r => r.asOf).length + '/5 只 · ' + pulse.generated.slice(11, 19) }
    return { attempted: true, message: '未取得更新行情，保留上次估算' }
  } catch {
    return { attempted: true, message: '行情请求失败，保留上次估算' }
  }
}
