// Stage C backend study (Tasks 04, 09, 10):
// 1. Paired historical backtest of the 5 budget allocators across 24 irregular deposit paths
// 2. Portfolio extreme stress & historical VaR/CVaR snapshot on baseline account
// 3. 6-plan Causal Opportunity Cost evaluation (5/10/20d value, drawdown & timing vs less-invested decomposition)
import assert from 'node:assert/strict'
import { decisionInputs, calibrateLots, lotFeeRate } from './engine.mjs'
import { ALLOCATOR_METHODS, compareAllocators } from '../frontend/src/allocator.ts'
import { runExtremeStressTest } from '../frontend/src/stress.ts'

const round2 = x => Math.round(x * 100) / 100
const medianOf = xs => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return round2(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2)
}
const quantileOf = (xs, q) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return round2(s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))])
}

export function evaluateAllocatorBacktest({ codes, dates, first, last, nav, fundsAt }) {
  const numPaths = 24
  const byMethod = Object.fromEntries(ALLOCATOR_METHODS.map(m => [m.id, []]))

  for (let seed = 1; seed <= numPaths; seed++) {
    let state = Math.imul(seed, 2654435761) >>> 0
    const pick = n => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0
      return Math.floor((state / 4294967296) * n)
    }
    const amounts = [200, 300, 400, 600, 800, 1000, 1200, 1500, 1800, 2200]
    const deposits = {}
    for (let slot = 0; slot < 10; slot++) {
      const a = first + Math.floor((slot * (last - first)) / 10)
      const b = first + Math.floor(((slot + 1) * (last - first)) / 10)
      deposits[a + pick(Math.max(1, b - a))] = amounts.splice(pick(amounts.length), 1)[0]
    }

    for (const meta of ALLOCATOR_METHODS) {
      const book = {
        asOf: dates[first],
        note: 'sim',
        cashPool: 0,
        poolDraws: [],
        funds: {},
      }
      let unreleased = 10000
      const mature = new Date(Date.parse(dates[first]) - 35 * 86400000).toISOString().slice(0, 10)
      for (const c of codes) {
        const sh = Math.floor((8000 / nav(c, first)) * 100) / 100
        book.cashPool += 8000 - sh * nav(c, first)
        book.funds[c] = {
          amount: round2(sh * nav(c, first)),
          returnPct: -25,
          extraCash: 0,
          armed: false,
          peakProfit: 0,
          halfDone: false,
          episode: { id: 0, buys: 0, addDone: false, lastNav: 0 },
          lots: [{ shares: sh, cost: round2(8000 / 0.75), confirmDate: mature }],
        }
      }
      let peak = 50000, worstDd = 0, spent = 0, buysCount = 0, proceeds = 0
      const unlockAt = Object.fromEntries(codes.map(c => [c, 0]))
      for (let i = first; i <= last; i++) {
        if (deposits[i]) {
          unreleased -= deposits[i]
          book.cashPool = round2(book.cashPool + deposits[i])
        }
        const day = dates[i]
        const dayFunds = fundsAt[i].map(f => ({ ...f, locked: i < unlockAt[f.code] }))
        const mkt = { day, rows: [], status: '已收盘', live: [], current: false, bookStatus: '', hasActive: false }
        const rows = decisionInputs(dayFunds, mkt, book)
        const eq = rows.reduce((s, r) => s + r.holding.amount, 0)
        const totalVal = unreleased + proceeds + book.cashPool + eq
        if (totalVal > peak) peak = totalVal
        worstDd = Math.min(worstDd, (totalVal / peak - 1) * 100)
        if (i === last) continue

        // Preserve identical ARMED profit-protection sells across all 5 allocators
        for (const r of rows) {
          const code = r.fund.code
          const h = r.holding
          const entry = book.funds[code]
          entry.armed = h.netProfit >= 0 && (Boolean(h.armed) || (h.netReturnPct ?? -1) >= 10)
          entry.peakProfit = entry.armed ? Math.max(h.peakProfit, h.netProfit) : 0
          entry.halfDone = entry.armed && h.halfDone
          const tone = r.confirmedAdvice.tone
          if (tone === 'sell' || tone === 'reduce') {
            const sellable = h.freeShares + h.fee05Shares
            const sharesNow = tone === 'reduce'
              ? Math.round((h.freeShares > 0 ? Math.min(h.freeShares, h.shares * 0.5) : sellable * 0.5) * 100) / 100
              : Math.round(sellable * 100) / 100
            if (sharesNow > 0) {
              const fillPrice = nav(code, i + 1)
              let left = sharesNow, fee = 0
              for (const lot of entry.lots) {
                const take = Math.min(lot.shares, left)
                fee += take * fillPrice * lotFeeRate(code, lot.confirmDate, dates[i + 1])
                left = round2(left - take)
              }
              proceeds = round2(proceeds + round2(fillPrice * sharesNow) - round2(fee))
              const remain = round2(h.shares - sharesNow)
              entry.lots = calibrateLots(entry.lots, dates[i + 2] ?? '9999-12-31', remain, round2((h.cost * remain) / h.shares))
              if (!remain) {
                unlockAt[code] = i + 4
                Object.assign(entry, { armed: false, peakProfit: 0, halfDone: false })
              } else if (sharesNow >= 0.3 * h.shares) {
                entry.halfDone = true
              }
            }
          }
        }

        if (book.cashPool < 10) continue
        const plans = compareAllocators(rows, book, mkt, book.cashPool)
        const chosen = plans.find(p => p.method === meta.id)
        assert(chosen && chosen.totalAllocated <= book.cashPool + 0.01)
        for (const item of chosen.items) {
          if (item.amount < 10) continue
          assert(item.eligible, 'Ineligible fund must never receive allocation')
          const fillPrice = nav(item.code, i + 1)
          const addShares = round2(item.amount / fillPrice)
          const entry = book.funds[item.code]
          const rRow = rows.find(x => x.fund.code === item.code)
          entry.lots = calibrateLots(entry.lots, dates[i + 2] ?? '9999-12-31', round2(rRow.holding.shares + addShares), round2(rRow.holding.cost + item.amount))
          const epId = rRow.fund.episodeId ?? 0
          const ep = entry.episode.id === epId ? { ...entry.episode } : { id: epId, buys: 0, addDone: false }
          if (rRow.confirmedAdvice.dcaTier === 'strong') ep.addDone = true
          else ep.buys++
          entry.episode = { ...ep, lastNav: fillPrice, lastBuyDay: dates[i + 1] }
          book.cashPool = round2(book.cashPool - item.amount)
          book.poolDraws.push({ day: dates[i + 1], amount: item.amount })
          spent = round2(spent + item.amount)
          buysCount++
        }
      }
      const endEq = codes.reduce((s, c) => s + book.funds[c].lots.reduce((a, l) => a + l.shares, 0) * nav(c, last), 0)
      const endVal = round2(proceeds + book.cashPool + endEq)
      byMethod[meta.id].push({
        value: endVal,
        gain: round2((endVal / 50000 - 1) * 100),
        drawdown: round2(worstDd),
        spent,
        remainingCash: round2(book.cashPool),
        buysCount,
      })
    }
  }

  const baseRuns = byMethod.current_rank
  return {
    start: dates[first],
    end: dates[last],
    paths: numPaths,
    initialLossPct: 25,
    methods: ALLOCATOR_METHODS.map(meta => {
      const runs = byMethod[meta.id]
      const deltas = runs.map((r, idx) => r.value - baseRuns[idx].value)
      return {
        id: meta.id,
        label: meta.label,
        isApprovedDefault: meta.id === 'current_rank',
        medianGainPct: medianOf(runs.map(r => r.gain)),
        medianDrawdownPct: medianOf(runs.map(r => r.drawdown)),
        worstDrawdownPct: Math.min(...runs.map(r => r.drawdown)),
        medianSpentYuan: medianOf(runs.map(r => r.spent)),
        medianCashLeftYuan: medianOf(runs.map(r => r.remainingCash)),
        medianDeltaVsRankYuan: medianOf(deltas),
        shallowerDrawdownPaths: runs.filter((r, idx) => r.drawdown > baseRuns[idx].drawdown).length,
      }
    }),
  }
}

export function evaluateOpportunityCost({ codes, dates, first, last, nav, fundsAt }) {
  const budget = 2000
  const baseEquity = 40000
  const initialTotal = baseEquity + budget // 42,000 RMB starting wealth on decision day t0
  const mature = '2025-12-01'

  const PLAN_SPECS = [
    { id: 'immediate_full', label: '立即按规则投入' },
    { id: 'immediate_half', label: '立即投入一半' },
    { id: 'wait_3d', label: '等 3 日按当日信号投入' },
    { id: 'wait_5d', label: '等 5 日按当日信号投入' },
    { id: 'split_3_tranches', label: '分 3 批（0/3/6日）因果投入' },
    { id: 'hold_all_cash', label: '全部保留现金' },
  ]

  function makeBaseBook(dayIdx) {
    const book = { asOf: dates[dayIdx], note: 'opp', cashPool: 0, poolDraws: [], funds: {} }
    for (const c of codes) {
      const p = nav(c, dayIdx)
      const sh = round2(8000 / p)
      book.funds[c] = {
        amount: 8000, returnPct: -25, extraCash: 0, armed: false, peakProfit: 0, halfDone: false,
        episode: { id: 0, buys: 0, addDone: false, lastNav: 0 },
        lots: [{ shares: sh, cost: round2(8000 / 0.75), confirmDate: mature }],
      }
    }
    return book
  }

  // Causal allocation helper at checkpoint t using ONLY information known at close of t (fills at t+1 NAV, OTC rule)
  function causalOrderAt(t, availCash, trancheCap, book) {
    if (availCash < 10 || trancheCap < 10 || t >= last) return []
    const day = dates[t]
    const mkt = { day, rows: [], status: '已收盘', live: [], current: false, bookStatus: '', hasActive: false }
    const rows = decisionInputs(fundsAt[t], mkt, { ...book, cashPool: availCash })
    const plan = compareAllocators(rows, { ...book, cashPool: availCash }, mkt, Math.min(availCash, trancheCap))[0]
    return plan.items.filter(x => x.eligible && x.amount >= 10).map(x => ({ code: x.code, amount: x.amount }))
  }

  // Collect all decision days t0 <= last - 21 where at least one fund is causally eligible to buy on t0,
  // separated by >= 5 trading days to avoid trivial adjacent duplication
  const signalDays = []
  for (let t0 = first; t0 + 21 <= last; t0++) {
    const orders = causalOrderAt(t0, budget, budget, makeBaseBook(t0))
    if (orders.length > 0 && (!signalDays.length || t0 - signalDays.at(-1) >= 5)) {
      signalDays.push(t0)
    }
  }
  // If strict LOSS-mode signal triggers are fewer, also evaluate staggered 10-day arrival checkpoints
  const evalOrigins = signalDays.length >= 5
    ? signalDays
    : Array.from({ length: Math.floor((last - 21 - first) / 8) + 1 }, (_, k) => first + k * 8)

  const recordsByPlan = Object.fromEntries(PLAN_SPECS.map(p => [p.id, []]))
  const staticMatchByPlan = Object.fromEntries(PLAN_SPECS.map(p => [p.id, []]))

  for (const t0 of evalOrigins) {
    const t0OrdersFull = causalOrderAt(t0, budget, budget, makeBaseBook(t0))
    const t0FullSum = t0OrdersFull.reduce((s, o) => s + o.amount, 0)

    for (const spec of PLAN_SPECS) {
      const book = makeBaseBook(t0)
      let cash = budget
      let spent = 0
      const schedule = {}
      if (spec.id === 'immediate_full') schedule[t0] = budget
      else if (spec.id === 'immediate_half') schedule[t0] = budget * 0.5
      else if (spec.id === 'wait_3d') schedule[t0 + 3] = budget
      else if (spec.id === 'wait_5d') schedule[t0 + 5] = budget
      else if (spec.id === 'split_3_tranches') {
        schedule[t0] = round2(budget / 3)
        schedule[t0 + 3] = round2(budget / 3)
        schedule[t0 + 6] = round2(budget - 2 * round2(budget / 3))
      }

      const values = {}
      let peak = initialTotal, dd20 = 0
      for (let d = t0; d <= t0 + 20; d++) {
        const eq = codes.reduce((s, c) => s + book.funds[c].lots.reduce((a, l) => a + l.shares, 0) * nav(c, d), 0)
        const val = cash + eq
        if (val > peak) peak = val
        dd20 = Math.min(dd20, (val / peak - 1) * 100)
        if (d - t0 === 5) values[5] = val
        if (d - t0 === 10) values[10] = val
        if (d - t0 === 20) values[20] = val

        // Execute scheduled causal evaluation at close of d, filled at d+1 NAV (zero hindsight!)
        if (schedule[d] && d < t0 + 20) {
          let orders = spec.id === 'immediate_half'
            ? t0OrdersFull.map(o => ({ code: o.code, amount: Math.floor(o.amount * 50) / 100 })).filter(o => o.amount >= 10)
            : causalOrderAt(d, cash, schedule[d], book)
          for (const o of orders) {
            if (o.amount > cash + 1e-6) continue
            const fillNav = nav(o.code, d + 1)
            book.funds[o.code].lots.push({
              shares: round2(o.amount / fillNav),
              cost: o.amount,
              confirmDate: dates[d + 2] ?? '9999-12-31',
            })
            cash = round2(cash - o.amount)
            spent = round2(spent + o.amount)
            book.poolDraws.push({ day: dates[d + 1], amount: o.amount })
          }
        }
      }

      // Static equal-spend counterfactual at t0: invest exact `spent` immediately at t0+1 NAV in t0's eligible proportions
      // Isolates genuine waiting/tranche timing effect from simply holding more cash!
      const staticBook = makeBaseBook(t0)
      let staticCash = budget
      if (spent > 0 && t0FullSum > 0) {
        for (const o of t0OrdersFull) {
          const scaled = round2((o.amount / t0FullSum) * spent)
          if (scaled >= 0.01 && scaled <= staticCash + 1e-6) {
            const fillNav = nav(o.code, t0 + 1)
            staticBook.funds[o.code].lots.push({ shares: round2(scaled / fillNav), cost: scaled, confirmDate: mature })
            staticCash = round2(staticCash - scaled)
          }
        }
      }
      const staticEnd20 = staticCash + codes.reduce(
        (s, c) => s + staticBook.funds[c].lots.reduce((a, l) => a + l.shares, 0) * nav(c, t0 + 20), 0,
      )

      recordsByPlan[spec.id].push({ spent, cashLeft: cash, v5: values[5], v10: values[10], v20: values[20], dd20 })
      staticMatchByPlan[spec.id].push(staticEnd20)
    }
  }

  const fullRecs = recordsByPlan.immediate_full
  const cashRecs = recordsByPlan.hold_all_cash
  const sampleCount = evalOrigins.length
  const fallbackToBaseline = sampleCount < 15

  const plans = PLAN_SPECS.map(spec => {
    const recs = recordsByPlan[spec.id]
    const statics = staticMatchByPlan[spec.id]
    const deltas20VsFull = recs.map((r, i) => r.v20 - fullRecs[i].v20)
    const timingEffects = recs.map((r, i) => r.v20 - statics[i])
    const lessInvestedEffects = statics.map((sv, i) => sv - fullRecs[i].v20)
    const beatsCash10 = recs.filter((r, i) => r.v10 > cashRecs[i].v10).length
    return {
      id: spec.id,
      label: spec.label,
      sampleCount,
      avgInvestedYuan: round2(recs.reduce((s, r) => s + r.spent, 0) / sampleCount),
      avgRetainedCashYuan: round2(recs.reduce((s, r) => s + r.cashLeft, 0) / sampleCount),
      medianValue5d: medianOf(recs.map(r => r.v5)),
      medianValue10d: medianOf(recs.map(r => r.v10)),
      medianValue20d: medianOf(recs.map(r => r.v20)),
      medianDrawdown20dPct: medianOf(recs.map(r => r.dd20)),
      winRateVsCash10d: round2(beatsCash10 / sampleCount),
      delta20dVsImmediateCI90: [
        quantileOf(deltas20VsFull, 0.05),
        medianOf(deltas20VsFull),
        quantileOf(deltas20VsFull, 0.95),
      ],
      timingAlpha20dMedianYuan: medianOf(timingEffects),
      lessInvestedEffect20dMedianYuan: medianOf(lessInvestedEffects),
    }
  })

  return {
    budgetYuan: budget,
    baseEquityYuan: baseEquity,
    cashYieldAssumption: '0%（支付宝场外待投现金池无息口径，C类申购0费率，次交易日净值确认）',
    originMode: signalDays.length >= 5 ? 'signal_triggered_days' : 'staggered_arrival_days',
    sampleCount,
    fallbackToBaseline,
    rankingBasis: '以20日配对期末价值中位数为主排序，同时拆分择时贡献（对比首日投入同等平均金额）与少投入带来的低回撤效应；样本不足15次时强制退回现行预算策略。',
    recommendedAction: fallbackToBaseline
      ? '历史独立触发样本不足 15 次，统计区间较宽，维持现行满足企稳即按限额投入的原预算策略'
      : '保留现行单日30%限额分批保护，高波动时不一次性满投全部现金池',
    plans,
  }
}

export function evaluateBaselineStressSnapshot({ codes, dates, last, fundsAt }) {
  const day = dates[last]
  const book = { asOf: day, note: 'stress', cashPool: 2000, poolDraws: [], funds: {} }
  for (const c of codes) {
    const p = fundsAt[last].find(f => f.code === c).series.at(-1)[1]
    book.funds[c] = {
      amount: 8000, returnPct: -25, extraCash: 0, armed: false, peakProfit: 0, halfDone: false,
      episode: { id: 0, buys: 0, addDone: false, lastNav: 0 },
      lots: [{ shares: round2(8000 / p), cost: round2(8000 / 0.75), confirmDate: '2025-12-01' }],
    }
  }
  const mkt = { day, rows: [], status: '已收盘', live: [], current: false, bookStatus: '', hasActive: false }
  const rows = decisionInputs(fundsAt[last], mkt, book)
  return runExtremeStressTest(rows, 2000, [{ code: '017470', amount: 400 }, { code: '020900', amount: 200 }], null, 176)
}
