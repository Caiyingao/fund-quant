<script setup lang="ts">
import { computed } from 'vue'
import { distance, zones, type Zone } from './zones'
import type { DecisionRow } from './conditions'
import p from './params.json' with { type: 'json' }

const props = defineProps<{ row: DecisionRow; zone: Zone; compact?: boolean }>()
const z = computed(() => props.zone)
const protect = computed(() => z.value?.protect)
const caption = computed(() => {
  const v = z.value
  if (!v) return ''
  if (!v.protect) return v.next
  if (v.protect.armed) return '利润保护中'
  if (props.row.confirmedAdvice.state === 'PENDING') return '开启保护 · ' + distance(v.protect.arm)
  if (v.signal.dip) return v.signal.turn ? '模拟 · 止跌已确认' :
    v.turn ? '模拟止跌 · ' + distance(v.turn) : '模拟止跌 · 等窗口更新'
  if (v.index <= 2) return v.ma.change > 0 ? '站上均线 · ' + distance(v.ma) : '等待收盘站稳均线'
  return v.next
})
const point = (t: {value:number; change:number}) => t.value.toFixed(4) + ' · ' + distance(t)
</script>

<template>
  <div v-if="z" class="band" :class="{ compact }">
    <div class="band-title">
      <b>{{ z.label }}</b>
      <span>{{ compact ? caption : z.date.slice(5) + ' 净值 ' + row.nav.toFixed(4) }}</span>
    </div>
    <div class="segments" aria-hidden="true">
      <span v-for="(label, i) in zones" :key="label" :class="{ here: i === z.index }">
        <i />{{ compact ? '' : label }}
      </span>
    </div>
    <template v-if="!compact">
      <p>正式净值 · 超跌命中 {{ z.signal.hits }}/4 · 距 {{ p.maFast }} 日线 {{ z.signal.dev }}%</p>
      <div class="targets">
        <div><small>下一日超跌上界</small><b>{{ z.low.value.toFixed(4) }}</b>{{ z.low.change >= 0 ? '现价已在界内' : distance(z.low) }}</div>
        <div><small>下一日站上 {{ p.maFast }} 日线</small><b>＞{{ z.ma.value.toFixed(4) }}</b>{{ z.ma.change < 0 ? '现价已在线上' : distance(z.ma) }}</div>
      </div>
      <h4>阶梯加仓</h4>
      <ol>
        <li><b>超跌止跌 · 模拟</b><em>{{ z.signal.turn ? '已止跌' : z.signal.dip ? '等止跌' : '等超跌' }}</em>
          <p v-if="z.signal.dip && !z.signal.turn">{{ z.turn ? '下次净值需高于 ' + point(z.turn) + '，且仍在超跌区' : '下次无法同时满足超跌和止跌，等窗口更新' }}</p>
        </li>
        <li><b>联动确认 · 模拟</b><em>{{ z.signal.breadthTurn ? '已确认' : z.signal.linked === null ? '数据不足' : z.signal.turn ? '等联动' : '等止跌' }}</em>
          <p>止跌后还要板块上涨、至少一半有效重仓权重上涨。两档共用一次模拟试探，不计入正式金额。</p>
        </li>
        <li><b>企稳加仓 · {{ p.stableAllocPct }}%</b><em>{{ z.stableUsed ? '本轮已用' : z.cooldown ? '冷却剩余 ' + z.cooldown + ' 日' : z.stable ? '趋势满足' : '等待企稳' }}</em>
          <p>连续站上 {{ p.maFast }} 日线 {{ Math.min(row.ma20Streak,p.stableDays) }}/{{ p.stableDays }} 日，均线需不低于 5 日前。</p>
        </li>
        <li><b>转强加仓 · {{ p.strongAllocPct }}%</b><em>{{ z.strongUsed ? '本轮已用' : z.strong ? '趋势满足' : '等待转强' }}</em>
          <p>站上 {{ p.maFast }} 日线且该线高于 {{ p.maSlow }} 日线 {{ Math.min(row.fullStreak,p.strongDays) }}/{{ p.strongDays }} 日。</p>
        </li>
      </ol>
      <p>比例为现金池基础额度。亏损期偏离上限 {{ z.maxDev }}%，还需核对冷却期、预算及持仓上限。以顶部正式决策为准。</p>
      <h4>卖出与利润保护</h4>
      <template v-if="protect">
        <p v-if="!protect.armed">扣费盈利达 {{ p.armReturnPct }}% 才开启保护，达到这条线不会自动卖出。</p>
        <strong v-if="!protect.armed">{{ point(protect.arm) }}</strong>
        <template v-else>
          <p>保护已开启 · 可赎回 {{ protect.sellable }} 份。净利至少 {{ p.safeFloorPct }}% 且短均线连续不高于长均线 {{ z.downDays }}/{{ p.downConfirmDays }} 日，或回到下方保护带且未站上短均线，才考虑清仓。</p>
          <strong>保护带 {{ protect.floor.value.toFixed(4) }} – {{ protect.upper.value.toFixed(4) }}</strong>
          <p>距{{ row.nav > protect.upper.value ? '上沿' : '下沿' }} · {{ distance(row.nav > protect.upper.value ? protect.upper : protect.floor) }}</p>
          <p v-if="protect.halfDone">本轮已减半</p>
          <p v-else-if="protect.half">利润回落减半线 {{ point(protect.half) }}，仍需满足最低盈利及份额要求。</p>
          <p v-else>开启减半观察需盈利 {{ p.halfPeakPct }}% · {{ point(protect.peakGate) }}</p>
        </template>
      </template>
      <p v-else>缺少有效持仓或成本，暂不计算卖出线。</p>
      <p class="note">距离从最新正式净值算起，按下一净值日滚动窗口和当前份额估算，显示值四舍五入。位置条表示阶段，长度不代表价差。</p>
    </template>
  </div>
</template>

<style scoped>
.band { padding: 15px; border: 1px solid var(--line); border-radius: 18px; margin: 12px 0; background: var(--surface); color:var(--ink); font-size:13px; font-variant-numeric:tabular-nums }
.band.compact { padding:0; margin:0 0 10px; border:0; background:none; font-size:12px }
.band-title,li { display:flex; justify-content:space-between; align-items:baseline; flex-wrap:wrap; gap:3px 8px }
.band-title b,strong,em { color:var(--brand); font-style:normal; font-weight:650 }
.band-title span,p,small,.segments { color:var(--soft) }
.segments { display:grid; grid-template-columns:repeat(5,1fr); gap:3px; margin:10px 0 5px; text-align:center; font-size:11px }
.segments i { position:relative; display:block; height:6px; border-radius:5px; background:#93bbeb; margin-bottom:6px }
.compact i { margin-bottom:0; height:5px }
.segments span:nth-child(2) i { background:#7fc9cf }
.segments span:nth-child(3) i { background:#c6d9d7 }
.segments span:nth-child(4) i { background:#62c49d }
.segments span:nth-child(5) i { background:#edbc77 }
.here { color:var(--ink); font-weight:700 }
.here i:after { content:""; position:absolute; top:50%; left:50%; transform:translate(-50%,-50%); border:2px solid white; background:var(--brand-dark); border-radius:50%; width:10px; height:10px; box-shadow:0 1px 4px #103f3533 }
.targets { display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-top:12px }
.targets div { padding:10px; background:var(--surface-subtle); border-radius:12px; font-size:12px }
.targets b { display:block; margin:4px 0; font-size:18px }
small { font-size:11px }
h4 { font-size:15px; margin:18px 0 6px }
ol { padding:0; margin:0; counter-reset:step }
li { padding:10px 0; border-bottom:1px solid var(--line); counter-increment:step }
li b:before { content:counter(step); display:inline-block; width:19px; line-height:19px; text-align:center; margin-right:6px; border-radius:50%; color:var(--brand); background:var(--brand-soft) }
p { font-size:12px; line-height:1.6; margin:5px 0; width:100% }
.note { border-top:1px solid var(--line); margin-top:12px; padding-top:10px }
</style>
