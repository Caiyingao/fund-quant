<script setup lang="ts">
import { computed, ref } from 'vue'
import { money, pct, signedMoney, type Arena, type Fund } from './report'
import { shortNames } from './conditions'

const props = defineProps<{ arena: Arena; funds: Fund[] }>()
const live = ref(false)
const rows = computed(() => live.value ? props.arena.forward.rows : props.arena.rows)
const breadth = computed(() => props.arena.breadth)
const current = computed(() => rows.value.find(x => x.name === '现行收盘规则'))
const controls: Record<string,string> = {
  armReturnPct:'盈利启动', safeFloorPct:'安全底线', floorBandHighPct:'保护区上限', halfPeakPct:'减半门槛',
  maxSigma:'偏离倍数', stableAllocPct:'企稳额度', strongAllocPct:'转强额度', dailyCapPct:'单日上限', fundConcCapPct:'单基上限',
}
const labels = ['5 日上涨', '20 日上涨', '20 日跌超 5%']
</script>

<template>
  <section class="panel arena">
    <h3>五基策略赛 <small>模拟 · 不接管交易</small></h3>
    <div class="switcher">
      <button v-for="(label,i) in ['历史回放','上线后跟踪']" :key="label" :aria-pressed="live === !!i" @click="live = !!i">{{ label }}</button>
    </div>
    <p>{{ live ? arena.forward.start : arena.start }} 至 {{ arena.day }}
      <template v-if="live"> · {{ arena.forward.days }} 个净值日，{{ arena.forward.missed }} 日未生成计划</template>
    </p>
    <div v-if="live && arena.forward.days < 2" class="callout">已建立模拟账户，等待下一份正式净值。尚无跨日成绩。</div>
    <div v-else-if="current" class="callout">
      现行收盘规则相对原仓不动
      <strong>{{ signedMoney(current.value - rows[0]!.value) }}</strong>
      区间收益 {{ pct(current.gain) }} · 最大回撤 {{ current.dd }}%
    </div>
    <p>{{ live ? '按首次上线时的份额和成本起步' : '按当前份额和成本起步' }}，另设 1 万元分七次解锁。等值现金仅作参照。点方案看费用和压力测试。</p>
    <div class="rank head"><span>方案</span><span>收益</span><span>回撤</span><span>比原仓 / 元</span></div>
    <details v-for="r in rows" :key="r.name + live">
      <summary class="rank"><b>{{ r.name }}</b><span>{{ pct(r.gain,1) }}</span><span>{{ r.dd.toFixed(1) }}%</span>
        <span :class="r.value > rows[0]!.value ? 'up' : 'down'">{{ Math.round(r.value - rows[0]!.value).toLocaleString() }}</span>
      </summary>
      <p v-if="r.matched != null">同平均仓位被动收益 {{ pct(r.matched) }} · 超额 {{ r.excess }} 个百分点</p>
      <p v-if="r.timing != null">相对原仓的收益差（百分点） · 平均仓位与基准组合 {{ r.exposureEffect }} · 择时 {{ r.timing }} · 基金选择及费用 {{ r.selectionNet }}</p>
      <p>期末 {{ money(r.value) }} · 最大本金缺口 {{ money(r.loss) }} · 首次达到成本 {{ r.breakEven ?? '未达到' }}</p>
      <p>累计买入 {{ money(r.buys) }}（含回款再投） · 成交 {{ r.trades }} 笔 · 费用 {{ money(r.fees) }} · 双边换手 {{ r.turn }}% · 平均仓位 {{ r.usage }}%</p>
      <p v-if="r.stress">相比原仓，T+1 到账、T+3 加双边各千一成本、晚 20 日及晚 40 日起步分别为 {{ r.stress.map(v => signedMoney(v)).join('、') }}。</p>
    </details>
    <details>
      <summary>计价与资金口径</summary>
      <p>回放将当前持仓投射到起点，原份额假设已满 30 天。收益从期初市值计算，本金缺口按成本计算。预留预算全程计入权益，未解锁前不可用。收盘后定金额或份额，下个共同净值日成交，再下一日确认，按批次先进先出，赎回款默认 T+2 可用。现金不计息。</p>
      <p>放量防守用科技 ETF 成交量辅助判断，覆盖 {{ arena.coverage }} 个信号日，缺量日沿用动态防守。</p>
      <p>现行规则只回放收盘条件，不含真实尾盘行情。上线后跟踪独立记账，不追补错过的信号。亏损减仓、分批再入场只做模拟。</p>
    </details>
    <details v-if="arena.sensitivity?.length">
      <summary>阈值敏感性 · {{ arena.sensitivity.length }} 次单参数回放</summary>
      <p>其他参数固定，分别调整 ±25% 和 ±50%。排名按收益计算，包含现金。按相同平均仓位及逐日仓位分别持有五基等权组合，两个对照均忽略调仓费用。</p>
      <div class="rank head"><span>参数调整</span><span>收益</span><span>回撤</span><span>排名</span></div>
      <div class="rank" v-for="v in arena.sensitivity" :key="v.key+v.factor">
        <span>{{ controls[v.key] }} ×{{ v.factor }}</span><span>{{ pct(v.gain,1) }}</span><span>{{ v.dd }}%</span><span>{{ v.rank }}</span>
      </div>
    </details>
    <h4>概率预测 · 滚动检验</h4>
    <div v-for="(f,i) in arena.forecasts" :key="i">
      <b>{{ labels[i] }} · {{ f.values ? '通过' : '暂不展示' }}</b>
      <p>{{ f.days }} 个检验日 · Brier 误差 {{ f.brier ?? '—' }} / 历史频率 {{ f.baseline ?? '—' }}，越低越好。{{ f.days < (i ? 160 : 60) ? '样本不足。' : !f.values ? '未优于基准。' : '' }}</p>
      <p v-for="(v,j) in f.values ?? []" :key="j">{{ shortNames[funds[j]!.code] }} {{ v }}% <template v-if="i < 2">· 历史收益中位数 {{ f.median?.[j] }}%</template></p>
    </div>
    <h4>披露重仓股 · {{ arena.day }}</h4>
    <template v-if="breadth">
      <p>{{ breadth.n }} 只沪深样本，上涨 {{ breadth.rising }}%，站上 20 日线 {{ breadth.above }}%，创新低 {{ breadth.lows }} 只，接近跌停 {{ breadth.limit }} 只。</p>
      <p>涨跌幅标准差 {{ breadth.dispersion }}%，成交量相对前 20 日 {{ breadth.volume ?? '—' }} 倍。</p>
    </template>
    <p v-else>同日有效样本不足，暂不评价。缺失数据不按零处理。</p>
  </section>
</template>

<style scoped>
.arena { font-size: 13px; font-variant-numeric: tabular-nums; line-height: 1.6 }
.arena small { font-size: 11px; color: #557369; font-weight: 500 }
.switcher { display: flex; padding: 4px; background: #eef3f2; border-radius: 13px }
.switcher button { flex: 1; background: transparent; border: none; color: #4e635f; border-radius: 10px; min-height: 40px }
.switcher [aria-pressed=true] { background: #07594c; color: white; font-weight: 650 }
.arena p,.head { color: #536962; margin: 8px 0 12px }
.callout { background: #ebf7f3; color: #155447; padding: 14px; border-radius: 14px }
.callout strong { display: block; font-size: 23px }
.rank { display: grid; grid-template-columns: 1.4fr 1fr .9fr 1.12fr; align-items: center; text-align: right; font-size: clamp(11px,3.15vw,14px); gap: 3px }
.rank :first-child { text-align: left }
.arena details { border-bottom: 1px solid #e6efec; padding: 0; margin: 0 }
.arena summary { min-height: 44px; cursor: pointer; padding: 10px 0; list-style: none }
.rank::after,.rank::-webkit-details-marker { display: none }
.arena h4 { margin: 20px 0 10px; font-size: 16px }
.up { color: #b83432 }
.down { color: #037056 }
</style>
