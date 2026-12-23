import { last, type Fund, type Pulse } from './report'

const shortNames: Record<string, string> = {
  '024481': '财通品质甄选 C',
  '020900': '天弘通信设备 C',
  '017470': '嘉实科创芯片 C',
  '007491': '南方信息创新 C',
  '016874': '广发远见智选 C',
}

// The holding checklist only uses confirmed NAVs, independent of simulated lots.
export function conditions(fund: Fund) {
  const [, nav, fast, slow] = last(fund)
  const previous = fund.series.at(-2)!
  let streak = 0
  for (const [, n, m20, m60] of fund.series.slice(-5).reverse()) {
    if (!(n > m20 && m20 > m60)) break
    streak++
  }
  const risk = fast > slow ? 'clear' : previous[2] > previous[3] ? 'new' : 'ongoing'
  const sell = { clear: '未触发', new: '新触发', ongoing: '持续偏弱' }[risk]
  const addNote = fast <= slow ? '先等 20 日线高于 60 日线。'
    : nav <= fast ? '趋势已达标，还需净值站上 20 日线。'
    : streak === 5 ? '已连续达标至少 5 天。只有模拟一档才会触发加仓。'
    : '还需连续达标 ' + (5 - streak) + ' 个净值日，中断则重新计数。'
  const lastStrong = risk === 'ongoing' ? fund.series.findLastIndex(([, , m20, m60])=>m20>m60) : -1
  const since = lastStrong >= 0 ? fund.series[lastStrong + 1][0] + ' 起' : '连续多日'
  const sellNote = risk === 'new' ? '20 日线刚降至 60 日线或以下，首次满足卖出条件。'
    : risk === 'ongoing' ? since + '满足卖出条件，本期没有再次触发。'
    : '20 日线仍高于 60 日线。降至 60 日线或以下时触发。'
  return {fund, nav, fast, slow, risk, sell, streak, addNote, sellNote, name:shortNames[fund.code] ?? fund.name}
}

export type Holding = ReturnType<typeof conditions>
export const positions = ['空仓', '一档', '两档']

export function market(pulse: Pulse | undefined, now: number, failed: boolean) {
  const cn = new Date(now + 28800000).toISOString()
  const day = cn.slice(0, 10)
  const clock = cn.slice(11, 16)
  const isCurrent = pulse?.day === day
  const status = failed ? '读取失败'
    : isCurrent && pulse.session === '休市' ? '休市'
    : clock >= '15:00' ? '已收盘'
    : clock < '09:30' ? '盘前'
    : clock >= '11:30' && clock < '13:00' ? '午休'
    : !isCurrent ? '等待更新'
    : clock >= '14:45' ? '尾盘' : '盘中'
  const generated = Date.parse(pulse?.generated ?? '')
  const sessionStart = Date.parse(day + 'T' + (status === '尾盘' ? '14:45' : clock >= '13:00' ? '13:00' : '09:30') + ':00+08:00')
  const current = pulse?.session === status && ['尾盘','盘中'].includes(status)
    && generated >= sessionStart && generated <= now
  const rows = pulse?.funds.map(row => {
    const stamp = Date.parse(row.asOf ?? '')
    const end = Date.parse(row.expires ?? '')
    const timely = current && stamp <= generated && generated - stamp <= 180000 &&
      now < end && end - stamp <= 600000
    const live = timely && row.signal !== '暂停' && row.quality !== '低'
    return { ...row, live, reason:!current ? status : !timely && row.expires ? '快照已过期' : row.reason }
  }) ?? []
  const live = rows.filter(r => r.live)
  const changes = live.filter(r => ['买入观察','加仓观察','卖出预警'].includes(r.signal))
  const focus = changes.find(r => r.signal === '卖出预警') ?? changes[0]
  const message = live.length ? (focus ? shortNames[focus.code] + ' · ' + focus.signal +
    (changes.length > 1 ? ' 等 ' + changes.length + ' 只' : '') : '暂无新买卖信号')
    : failed ? '刷新失败，盘中信号暂停'
    : status === '尾盘' ? (current ? '尾盘信号暂停' : '等待尾盘报告')
    : status === '盘中' ? '暂无有效盘中信号'
    : '持仓条件复盘'
  return {status, rows, live, message, day, current, hasActive:live.length>0}
}
export type Market = ReturnType<typeof market>
