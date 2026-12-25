import { registerHooks } from 'node:module'
// Resolve Vite's extensionless local TS imports using Node 24, without a dev server.
const src = new URL('../frontend/src/', import.meta.url).href
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(src) && /^\.\/[a-z]+$/i.test(specifier)) specifier += '.ts'
    return next(specifier, context)
  },
})
export const { decisionInputs, allocateDecisions, market, buildAllDecisions } = await import(src + 'conditions.ts')
export const { calibrateLots, lotFeeRate, parsePortfolio } = await import(src + 'portfolio.ts')
export const { validateReport } = await import(src + 'report.ts')
hook.deregister()
