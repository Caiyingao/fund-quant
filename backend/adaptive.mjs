// Research only. No portfolio file or intraday estimate enters this module.
import { classify } from '../frontend/src/defense.ts'

const policy = {
  上行: { budget: 0.90, momentum: 0.60 },
  震荡: { budget: 0.60, momentum: 0.35 },
  下行: { budget: 0.35, momentum: 0.15 },
  急跌: { budget: 0.15, momentum: 0.05 },
}

export function allocation(funds, history, env, phase) {
  const state = classify(phase)
  const { budget, momentum } = policy[state]
  const limit = Math.min(budget, 0.25 / env.volatility)
  const market = env.score === null ? null : (env.score + 1) / 5
  const rank = (xs, x) => x == null ? 0 : xs.filter(v => v != null && v < x).length / (xs.length - 1)
  const moves = funds.map(f => f.mom20Pct)
  const safety = history.map(h => h.volatility.sigma20 == null ? null : -h.volatility.sigma20)
  return funds.map((f, i) => {
    const { flags, hot } = history[i]
    const complete = market !== null && !flags.includes(null) && hot !== null && safety[i] !== null
    const score = momentum * rank(moves, moves[i]) + (1 - momentum) * rank(safety, safety[i])
    const weight = (0.16 + 0.08 * score) * Math.min(limit, market ?? limit)
    const weak = flags[1] || flags[2] || hot
    const [, nav, ma] = f.series.at(-1)
    return { weight: weight * (weak ? 0.5 : 1),
      buy: complete && !weak && nav >= ma && phase.rebound >= 3 && state !== '下行' && state !== '急跌' }
  })
}

// Latch a drawdown stop, then require consecutive recovery closes before restoring risk.
// A rolling peak avoids permanent lockout after a deep fall, the latch outlives that peak.
export function brake(previous, drawdown, phase) {
  if (phase.shock >= 2 || drawdown <= -12) return 0.25
  if (drawdown <= -7 || classify(phase) === '急跌') return Math.min(previous, 0.5)
  if (previous === 0.25 && phase.rebound >= 3) return 0.5
  if (previous === 0.5 && phase.strong >= 5) return 1
  return previous
}

const round = x => Math.round(x * 100) / 100
const brief = ({ gain, drawdown, exposure }) => ({ gain, drawdown, exposure })

export function validation(simulate, dates, begin, last) {
  const folds = []
  // Freeze the exposure multiplier using only 120 earlier returns. Leave a session gap.
  for (let i = begin + 121; i + 40 <= last; i += 40) {
    const scores = [1, 0.75, 1.25].map(scale => {
      const train = simulate('adaptive', i - 121, i - 1, 0, { scale })
      return { scale, score: round(train.gain + train.drawdown) }
    })
    const best = scores.reduce((a, b) => b.score > a.score ? b : a)
    const run = (mode, options) => brief(simulate(mode, i, i + 40, 0, options))
    folds.push({ train: dates[i - 121], freeze: dates[i - 1], start: dates[i], end: dates[i + 40],
      scores, scale: best.scale, test: run('adaptive', { scale: best.scale }),
      fixed: run('adaptive'), base: run('base'), hold: run('hold') })
  }
  // The boundary close belongs to the new decision period. All holdings, budget,
  // cooldowns, unsettled redemptions and drawdown history persist across folds.
  const start = begin + 121
  const end = start + folds.length * 40
  const schedule = i => folds[Math.floor((i - start) / 40)].scale
  const continuous = {
    start: dates[start], end: dates[end], remaining: last - end,
    selected: brief(simulate('adaptive', start, end, 0, { schedule })),
    fixed: brief(simulate('adaptive', start, end)),
    base: brief(simulate('base', start, end)),
    hold: brief(simulate('hold', start, end)),
  }
  const stress = ['base', 'hold', 'mix', 'adaptive'].map(mode => {
    const exposures = []
    const normal = simulate(mode, begin, last, 0, { trace: exposures })
    const costly = simulate(mode, begin, last, 0, { delay: 5, friction: 0.002 })
    const shocks = exposures.map(x => 100 * x * (0.95 ** 3 - 1)).sort((a,b) => a - b)
    return { mode, normal: brief(normal), costly: brief(costly),
      worst: round(shocks[0]), p05: round(shocks[Math.floor(shocks.length * 0.05)]),
      blocked: normal.blocked, restored: normal.restored }
  })
  return { folds, continuous, stress }
}
