import { shallowRef } from 'vue'

type Endpoint = 'Pages 报告' | '腾讯即时行情' | 'GitHub 持仓读取' | 'GitHub 持仓保存'
type Entry = { name: Endpoint; success: string | null; failures: number; alert: boolean }
const key = 'fundquant.source-health.v1'
function restore(): Entry[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(rows) ? rows.filter(r => typeof r?.name === 'string' &&
      Number.isSafeInteger(r.failures) && r.failures >= 0 && (r.success === null || typeof r.success === 'string')) : []
  } catch { return [] }
}
export const browserHealth = shallowRef<Entry[]>(restore())
export function recordBrowser(name: Endpoint, ok: boolean) {
  const previous = browserHealth.value.find(r => r.name === name)
  const failures = ok ? 0 : (previous?.failures ?? 0) + 1
  const success = ok ? new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) : previous?.success ?? null
  browserHealth.value = [...browserHealth.value.filter(r => r.name !== name),
    { name, success, failures, alert: failures >= 3 }]
  try { localStorage.setItem(key, JSON.stringify(browserHealth.value)) } catch { /* 内存中继续统计 */ }
}
