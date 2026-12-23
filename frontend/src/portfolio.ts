import { computed, ref, shallowRef } from 'vue'
import { last, type EpisodeState, type Fund, type HoldingData, type HoldingLot, type PoolDraw } from './report'

const REPO = 'Caiyingao/fund-quant'
const FILE_PATH = 'backend/holdings.json'
const BRANCH = 'main'
const API_URL = `https://api.github.com/repos/${REPO}/contents/${FILE_PATH}`
const TOKEN_KEY = 'fundquant-gh-token'
const FEE30_CODES = new Set(['024481', '007491', '016874'])
const ARM_RETURN_PCT = 10.0

export const GITHUB_TOKEN_CREATE_URL = 'https://github.com/settings/personal-access-tokens/new'
export const GITHUB_ACTIONS_URL = `https://github.com/${REPO}/actions/workflows/publish.yml`
export const GITHUB_EDIT_URL = `https://github.com/${REPO}/edit/${BRANCH}/${FILE_PATH}`

export interface HoldingsFileEntry {
  amount: number
  returnPct: number
  extraCash: number
  armed?: boolean
  peakProfit?: number
  halfDone?: boolean
  episode?: EpisodeState
  lots?: HoldingLot[]
}

export interface HoldingsFile {
  asOf: string
  cashPool?: number
  poolDraws?: PoolDraw[]
  note: string
  funds: Record<string, HoldingsFileEntry>
}

export interface CommitResult {
  sha: string
  url: string
  message: string
  at: string
}

const round2 = (n: number) => Math.round(n * 100) / 100

function daysBetween(startIso: string, endIso: string): number {
  const a = Date.parse(startIso.slice(0, 10) + 'T00:00:00Z')
  const b = Date.parse(endIso.slice(0, 10) + 'T00:00:00Z')
  return Math.floor((b - a) / 86400000)
}

function addDays(iso: string, days: number): string {
  const ms = Date.parse(iso.slice(0, 10) + 'T00:00:00Z') + days * 86400000
  return new Date(ms).toISOString().slice(0, 10)
}

export function lotFeeRate(code: string, confirmDate: string, evalDate: string): number {
  const days = daysBetween(confirmDate, evalDate)
  if (days < 7) return 0.015
  if (days < 30 && FEE30_CODES.has(code)) return 0.005
  return 0
}

export function analyzeLots(code: string, lots: HoldingLot[], nav: number, evalDate: string) {
  let freeSh = 0
  let fee05Sh = 0
  let fee15Sh = 0
  let totalSh = 0
  let totalCost = 0
  let netVal = 0
  let totalFee = 0
  let earliestUnlock: string | null = null

  for (const lot of lots) {
    const sh = Math.max(0, Number(lot.shares) || 0)
    const c = Math.max(0, Number(lot.cost) || 0)
    const cd = (lot.confirmDate || '2020-01-01').slice(0, 10)
    if (sh <= 0) continue
    const fr = lotFeeRate(code, cd, evalDate)
    const gross = sh * nav
    const fee = gross * fr
    totalSh += sh
    totalCost += c
    netVal += gross - fee
    totalFee += fee
    if (fr >= 0.014) {
      fee15Sh += sh
      const unlock = addDays(cd, 7)
      if (unlock > evalDate && (!earliestUnlock || unlock < earliestUnlock)) {
        earliestUnlock = unlock
      }
    } else if (fr > 0) {
      fee05Sh += sh
    } else {
      freeSh += sh
    }
  }

  const grossVal = round2(totalSh * nav)
  netVal = round2(netVal)
  totalCost = round2(totalCost)
  const netProfit = round2(netVal - totalCost)
  const profit = round2(grossVal - totalCost)
  const netReturnPct = totalSh > 0 && totalCost > 0 ? Math.round((netVal / totalCost - 1) * 10000) / 100 : null
  const returnPct = totalSh > 0 && totalCost > 0 ? Math.round((grossVal / totalCost - 1) * 10000) / 100 : null
  return {
    shares: round2(totalSh),
    cost: totalCost,
    amount: grossVal,
    netValue: netVal,
    estimatedFee: round2(totalFee),
    profit,
    netProfit,
    returnPct,
    netReturnPct,
    freeShares: round2(freeSh),
    fee05Shares: round2(fee05Sh),
    fee15Shares: round2(fee15Sh),
    fee15UnlockDate: earliestUnlock,
  }
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

function base64ToUtf8(base64: string): string {
  const binary = atob(base64.replace(/\s+/g, ''))
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

function loadToken(): string {
  try {
    localStorage.removeItem('fundquant-holdings-v1')
    localStorage.removeItem('fundquant-holding-logs-v1')
    return localStorage.getItem(TOKEN_KEY)?.trim() ?? ''
  } catch {
    return ''
  }
}

function replayArm(
  lots: HoldingLot[],
  series: Fund['series'],
  code: string,
  seedArmed: boolean,
  seedPeak: number,
  seedHalf: boolean,
) {
  if (!lots.length || !series.length) return { armed: false, peakProfit: 0, halfDone: false }
  const cost = lots.reduce((s, l) => s + Math.max(0, Number(l.cost) || 0), 0)
  if (cost <= 0) return { armed: false, peakProfit: 0, halfDone: false }
  const latestDay = series[series.length - 1][0]
  const maxConfirm = lots.reduce((m, l) => ((l.confirmDate || '2020-01-01') > m ? l.confirmDate : m), '2020-01-01')
  const since = maxConfirm > latestDay ? latestDay : maxConfirm
  let armed = Boolean(seedArmed)
  let peak = Number(seedPeak) || 0
  let halfDone = Boolean(seedHalf)
  for (const row of series) {
    const day = row[0]
    if (day < since) continue
    const nav = row[1]
    let netVal = 0
    for (const l of lots) {
      const sh = Math.max(0, Number(l.shares) || 0)
      if (sh <= 0) continue
      netVal += sh * nav * (1 - lotFeeRate(code, l.confirmDate || '2020-01-01', day))
    }
    const p = netVal - cost
    if (p < 0) {
      armed = false
      peak = 0
      halfDone = false
    } else if (p >= (ARM_RETURN_PCT / 100) * cost) {
      armed = true
    }
    if (armed) peak = Math.max(peak, p)
  }
  return { armed, peakProfit: round2(peak), halfDone }
}

export function resolveUserHolding(fund: Fund, remote: HoldingsFile | null): HoldingData {
  if (!remote) return fund.holding
  const entry = remote.funds?.[fund.code]
  if (!entry) return fund.holding
  const latestNav = last(fund)[1]
  let lots: HoldingLot[] = Array.isArray(entry.lots) && entry.lots.length
    ? entry.lots
    : []
  if (!lots.length && (Number(entry.amount) || 0) > 0) {
    const refRow = fund.series.find(r => r[0] === remote.asOf)
    const refNav = refRow ? refRow[1] : latestNav
    const baseAmount = Math.max(0, Number(entry.amount) || 0)
    const baseRet = Number(entry.returnPct)
    const denom = Number.isFinite(baseRet) && 1 + baseRet / 100 > 0.01 ? 1 + baseRet / 100 : 1
    lots = [{ confirmDate: '2026-11-01', shares: round2(baseAmount / refNav), cost: round2(baseAmount / denom) }]
  }
  const metrics = analyzeLots(fund.code, lots, latestNav, fund.forDay)
  const breakevenPct = metrics.netValue > 0 && metrics.cost > metrics.netValue
    ? Math.round((metrics.cost / metrics.netValue - 1) * 10000) / 100
    : 0
  const replayed = replayArm(
    lots,
    fund.series,
    fund.code,
    Boolean(entry.armed),
    Number(entry.peakProfit) || 0,
    Boolean(entry.halfDone),
  )
  return {
    asOf: remote.asOf || fund.latest,
    lots,
    armed: replayed.armed,
    peakProfit: replayed.peakProfit,
    halfDone: replayed.halfDone,
    episode: entry.episode ?? { id: 0, buys: 0, addDone: false, lastNav: 0, lastBuyDay: '' },
    breakevenPct,
    extraCash: Math.max(0, round2(Number(entry.extraCash) || 0)),
    ...metrics,
  }
}

export function calibrateLots(
  existingLots: HoldingLot[],
  conservativeConfirmDate: string,
  targetShares: number,
  targetCost: number,
): HoldingLot[] {
  if (targetShares <= 0.005) return []
  const cleaned = existingLots
    .filter(l => (Number(l.shares) || 0) > 0.005)
    .map(l => ({ confirmDate: l.confirmDate || '2026-11-01', shares: round2(l.shares), cost: round2(l.cost) }))
  const oldTotal = round2(cleaned.reduce((s, l) => s + l.shares, 0))
  let adjusted: { confirmDate: string; shares: number }[] = []

  if (!cleaned.length) {
    adjusted = [{ confirmDate: conservativeConfirmDate, shares: round2(targetShares) }]
  } else if (targetShares > oldTotal + 0.01) {
    // P1-3: any newly added shares discovered via calibration get a conservative confirmDate (1.5% tier)
    adjusted = [
      ...cleaned.map(l => ({ confirmDate: l.confirmDate, shares: l.shares })),
      { confirmDate: conservativeConfirmDate, shares: round2(targetShares - oldTotal) },
    ]
  } else if (targetShares < oldTotal - 0.01) {
    // P1-3: reduced shares consume oldest lots FIFO, preserving remaining recent lots' confirmDates
    let toRemove = round2(oldTotal - targetShares)
    for (const lot of cleaned) {
      if (toRemove <= 0.005) {
        adjusted.push({ confirmDate: lot.confirmDate, shares: lot.shares })
        continue
      }
      const take = Math.min(lot.shares, toRemove)
      toRemove = round2(toRemove - take)
      if (lot.shares - take > 0.005) {
        adjusted.push({ confirmDate: lot.confirmDate, shares: round2(lot.shares - take) })
      }
    }
  } else {
    adjusted = cleaned.map(l => ({ confirmDate: l.confirmDate, shares: l.shares }))
  }

  // P0-1: always distribute total cost across lots by weighted average cost (matching Alipay)
  const finalTotal = adjusted.reduce((s, l) => s + l.shares, 0)
  const avg = finalTotal > 0 ? Math.max(0, targetCost) / finalTotal : 0
  return adjusted.map(l => ({
    confirmDate: l.confirmDate,
    shares: round2(l.shares),
    cost: round2(l.shares * avg),
  }))
}

export function buildHoldingsPayload(
  funds: Fund[],
  entries: Record<string, HoldingsFileEntry>,
  cashPool: number,
  poolDraws: PoolDraw[],
  note?: string,
): HoldingsFile {
  const latestDay = funds[0]?.latest ?? new Date().toISOString().slice(0, 10)
  const ordered: Record<string, HoldingsFileEntry> = {}
  for (const f of funds) {
    const e = entries[f.code] ?? { amount: 0, returnPct: 0, extraCash: 0 }
    const hasPos = (Number(e.amount) || 0) > 0
    ordered[f.code] = {
      amount: Math.max(0, round2(e.amount)),
      returnPct: hasPos && Number.isFinite(e.returnPct) ? round2(e.returnPct) : 0,
      extraCash: Math.max(0, round2(e.extraCash)),
      armed: hasPos ? Boolean(e.armed) : false,
      peakProfit: hasPos ? round2(Number(e.peakProfit) || 0) : 0,
      halfDone: hasPos ? Boolean(e.halfDone) : false,
      episode: e.episode ?? { id: 0, buys: 0, addDone: false, lastNav: 0, lastBuyDay: '' },
      lots: hasPos ? (e.lots ?? []) : [],
    }
  }
  return {
    asOf: latestDay,
    cashPool: Math.max(0, round2(cashPool)),
    poolDraws: poolDraws.slice(-60),
    note: note ?? `更新于 ${new Date().toLocaleDateString('zh-CN')}（对应 ${latestDay} 确认净值），直连写入 backend/holdings.json`,
    funds: ordered,
  }
}

function parseGitHubError(status: number): string {
  if (status === 401) return 'GitHub Token 无效或已过期，请重新生成并填入'
  if (status === 403) return 'GitHub Token 权限不足，请确认勾选了本仓库的 Contents: Read and write'
  if (status === 404) return '无法访问仓库文件，请确认 Token 已授权 Caiyingao/fund-quant'
  if (status === 409) return '仓库文件刚刚被并发更新，请重试提交'
  return `GitHub API 请求失败（HTTP ${status}）`
}

export type SyncState = 'idle' | 'connecting' | 'connected' | 'error'

function formatNetworkError(err: unknown, fallback: string): string {
  if (err instanceof DOMException && err.name === 'TimeoutError') {
    return '连接 api.github.com 超时（12秒），请检查网络或代理后重试'
  }
  if (err instanceof TypeError) {
    return '无法连接 api.github.com（网络异常或被拦截），请检查网络/代理'
  }
  return err instanceof Error ? err.message : fallback
}

export function usePortfolio() {
  const token = ref(loadToken())
  const remoteHoldings = shallowRef<HoldingsFile | null>(null)
  const remoteSha = ref('')
  const syncing = ref(false)
  const syncState = ref<SyncState>('idle')
  const syncMessage = ref('')
  const syncError = ref('')
  const lastCommit = shallowRef<CommitResult | null>(null)
  const hasToken = computed(() => token.value.length > 0)

  function setToken(next: string) {
    const cleaned = next.trim()
    token.value = cleaned
    syncError.value = ''
    syncMessage.value = ''
    syncState.value = 'idle'
    if (cleaned) {
      localStorage.setItem(TOKEN_KEY, cleaned)
    } else {
      localStorage.removeItem(TOKEN_KEY)
      remoteHoldings.value = null
      remoteSha.value = ''
    }
  }

  async function fetchRemote(): Promise<{ sha: string; data: HoldingsFile } | null> {
    if (!token.value) return null
    syncing.value = true
    syncState.value = 'connecting'
    syncError.value = ''
    syncMessage.value = '正在连接 GitHub 验证权限并拉取 holdings.json…'
    try {
      const headers = {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token.value}`,
      }
      const [fileRes, repoRes] = await Promise.all([
        fetch(`${API_URL}?ref=${BRANCH}&t=${Date.now()}`, {
          cache: 'no-store',
          headers,
          signal: AbortSignal.timeout(12000),
        }),
        fetch(`https://api.github.com/repos/${REPO}?t=${Date.now()}`, {
          cache: 'no-store',
          headers,
          signal: AbortSignal.timeout(12000),
        }),
      ])
      if (!fileRes.ok) throw new Error(parseGitHubError(fileRes.status))
      const body = await fileRes.json()
      const parsed = JSON.parse(base64ToUtf8(body.content)) as HoldingsFile
      remoteSha.value = body.sha
      remoteHoldings.value = parsed

      let canPush = true
      if (repoRes.ok) {
        const repoBody = await repoRes.json()
        if (repoBody.permissions && repoBody.permissions.push === false) {
          canPush = false
        }
      }
      if (!canPush) {
        syncState.value = 'error'
        syncError.value = '已读到 holdings.json，但该 Token 缺少写入权限（请勾选本仓库的 Contents: Read and write）'
        syncMessage.value = ''
        return { sha: body.sha, data: parsed }
      }
      const nowTime = new Date().toLocaleTimeString('zh-CN', { hour12: false })
      syncState.value = 'connected'
      syncMessage.value = `连接成功（${nowTime}）· 读写权限正常，已同步 ${parsed.asOf} 持仓`
      return { sha: body.sha, data: parsed }
    } catch (err) {
      syncState.value = 'error'
      syncMessage.value = ''
      syncError.value = formatNetworkError(err, '读取 GitHub holdings.json 失败')
      return null
    } finally {
      syncing.value = false
    }
  }

  async function commitHoldings(payload: HoldingsFile, message: string): Promise<CommitResult | null> {
    if (!token.value) {
      syncState.value = 'error'
      syncError.value = '请先在上方配置 GitHub Token 后再直接提交'
      return null
    }
    syncing.value = true
    syncError.value = ''
    syncMessage.value = '正在提交更新到 GitHub backend/holdings.json…'
    try {
      const headRes = await fetch(`${API_URL}?ref=${BRANCH}&t=${Date.now()}`, {
        cache: 'no-store',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token.value}`,
        },
        signal: AbortSignal.timeout(12000),
      })
      if (!headRes.ok) throw new Error(parseGitHubError(headRes.status))
      const headBody = await headRes.json()
      const sha: string = headBody.sha

      const content = utf8ToBase64(JSON.stringify(payload, null, 2) + '\n')
      const putRes = await fetch(API_URL, {
        method: 'PUT',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token.value}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message,
          content,
          sha,
          branch: BRANCH,
        }),
        signal: AbortSignal.timeout(15000),
      })
      if (!putRes.ok) throw new Error(parseGitHubError(putRes.status))
      const putBody = await putRes.json()
      remoteSha.value = putBody.content?.sha ?? ''
      remoteHoldings.value = payload
      const result: CommitResult = {
        sha: String(putBody.commit?.sha ?? '').slice(0, 7),
        url: String(putBody.commit?.html_url ?? GITHUB_ACTIONS_URL),
        message,
        at: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      }
      lastCommit.value = result
      syncState.value = 'connected'
      syncMessage.value = `提交成功（${result.sha} · ${result.at}）· GitHub Actions 约 1 分钟后更新页面`
      return result
    } catch (err) {
      syncState.value = 'error'
      syncMessage.value = ''
      syncError.value = formatNetworkError(err, '提交 GitHub holdings.json 失败')
      return null
    } finally {
      syncing.value = false
    }
  }

  return {
    token,
    hasToken,
    remoteHoldings,
    syncing,
    syncState,
    syncMessage,
    syncError,
    lastCommit,
    setToken,
    fetchRemote,
    commitHoldings,
  }
}
