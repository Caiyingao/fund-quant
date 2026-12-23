import { computed, ref, shallowRef } from 'vue'
import { last, type Fund, type HoldingData } from './report'

const REPO = 'Caiyingao/fund-quant'
const FILE_PATH = 'backend/holdings.json'
const BRANCH = 'main'
const API_URL = `https://api.github.com/repos/${REPO}/contents/${FILE_PATH}`
const TOKEN_KEY = 'fundquant-gh-token'

export const GITHUB_TOKEN_CREATE_URL = 'https://github.com/settings/personal-access-tokens/new'
export const GITHUB_ACTIONS_URL = `https://github.com/${REPO}/actions/workflows/publish.yml`
export const GITHUB_EDIT_URL = `https://github.com/${REPO}/edit/${BRANCH}/${FILE_PATH}`

export interface HoldingsFileEntry {
  amount: number
  returnPct: number
  extraCash: number
}

export interface HoldingsFile {
  asOf: string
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
    // Clean up legacy local holdings caches so GitHub holdings.json is the single source of truth.
    localStorage.removeItem('fundquant-holdings-v1')
    localStorage.removeItem('fundquant-holding-logs-v1')
    return localStorage.getItem(TOKEN_KEY)?.trim() ?? ''
  } catch {
    return ''
  }
}

export function resolveUserHolding(fund: Fund, remote: HoldingsFile | null): HoldingData {
  if (!remote) return fund.holding
  const entry = remote.funds?.[fund.code]
  if (!entry) return fund.holding
  const latestNav = last(fund)[1]
  const refRow = fund.series.find(r => r[0] === remote.asOf)
  const refNav = refRow ? refRow[1] : latestNav
  const baseAmount = Math.max(0, Number(entry.amount) || 0)
  const extraCash = Math.max(0, round2(Number(entry.extraCash) || 0))
  if (baseAmount <= 0) {
    return {
      asOf: remote.asOf || fund.latest,
      shares: 0,
      cost: 0,
      amount: 0,
      profit: 0,
      returnPct: null,
      breakevenPct: 0,
      peakNav: latestNav,
      extraCash,
    }
  }
  const baseRet = Number(entry.returnPct)
  const denom = Number.isFinite(baseRet) && 1 + baseRet / 100 > 0.01 ? 1 + baseRet / 100 : 1
  const shares = round2(baseAmount / refNav)
  const cost = round2(baseAmount / denom)
  const amount = round2(shares * latestNav)
  const profit = round2(amount - cost)
  const returnPct = cost > 0 ? Math.round((amount / cost - 1) * 10000) / 100 : null
  const breakevenPct = amount > 0 && cost > amount ? Math.round((cost / amount - 1) * 10000) / 100 : 0
  const peakNav = Math.max(fund.holding.peakNav || latestNav, latestNav)
  return {
    asOf: remote.asOf || fund.latest,
    shares,
    cost,
    amount,
    profit,
    returnPct,
    breakevenPct,
    peakNav,
    extraCash,
  }
}

export function buildHoldingsPayload(
  funds: Fund[],
  entries: Record<string, HoldingsFileEntry>,
  note?: string,
): HoldingsFile {
  const latestDay = funds[0]?.latest ?? new Date().toISOString().slice(0, 10)
  const ordered: Record<string, HoldingsFileEntry> = {}
  for (const f of funds) {
    const e = entries[f.code] ?? { amount: 0, returnPct: 0, extraCash: 0 }
    ordered[f.code] = {
      amount: Math.max(0, round2(e.amount)),
      returnPct: e.amount > 0 && Number.isFinite(e.returnPct) ? round2(e.returnPct) : 0,
      extraCash: Math.max(0, round2(e.extraCash)),
    }
  }
  return {
    asOf: latestDay,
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

export function usePortfolio() {
  const token = ref(loadToken())
  const remoteHoldings = shallowRef<HoldingsFile | null>(null)
  const remoteSha = ref('')
  const syncing = ref(false)
  const syncError = ref('')
  const lastCommit = shallowRef<CommitResult | null>(null)
  const hasToken = computed(() => token.value.length > 0)

  function setToken(next: string) {
    const cleaned = next.trim()
    token.value = cleaned
    syncError.value = ''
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
    syncError.value = ''
    try {
      const res = await fetch(`${API_URL}?ref=${BRANCH}&t=${Date.now()}`, {
        cache: 'no-store',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token.value}`,
        },
      })
      if (!res.ok) throw new Error(parseGitHubError(res.status))
      const body = await res.json()
      const parsed = JSON.parse(base64ToUtf8(body.content)) as HoldingsFile
      remoteSha.value = body.sha
      remoteHoldings.value = parsed
      return { sha: body.sha, data: parsed }
    } catch (err) {
      syncError.value = err instanceof Error ? err.message : '读取 GitHub holdings.json 失败'
      return null
    } finally {
      syncing.value = false
    }
  }

  async function commitHoldings(payload: HoldingsFile, message: string): Promise<CommitResult | null> {
    if (!token.value) {
      syncError.value = '请先在上方配置 GitHub Token 后再直接提交'
      return null
    }
    syncing.value = true
    syncError.value = ''
    try {
      // Always pull latest sha right before PUT to avoid 409 conflicts.
      const headRes = await fetch(`${API_URL}?ref=${BRANCH}&t=${Date.now()}`, {
        cache: 'no-store',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token.value}`,
        },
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
      return result
    } catch (err) {
      syncError.value = err instanceof Error ? err.message : '提交 GitHub holdings.json 失败'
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
    syncError,
    lastCommit,
    setToken,
    fetchRemote,
    commitHoldings,
  }
}
