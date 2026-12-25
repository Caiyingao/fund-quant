<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { money, pct, signedMoney, type Arena, type Fund } from './report'
import { shortNames } from './conditions'

const props = defineProps<{ arena: Arena; funds: Fund[] }>()
const live = shallowRef(false)
const rows = computed(() => live.value ? props.arena.forward.rows : props.arena.rows)
const breadth = computed(() => props.arena.breadth)
const current = computed(() => rows.value.find(x => x.name === '现行收盘规则'))
const controls: Record<string, string> = {
  armReturnPct: '盈利启动',
  safeFloorPct: '安全底线',
  floorBandHighPct: '保护区上限',
  halfPeakPct: '减半门槛',
  maxSigma: '偏离倍数',
  stableAllocPct: '企稳额度',
  strongAllocPct: '转强额度',
  dailyCapPct: '单日上限',
  fundConcCapPct: '单基上限',
}
const labels = ['5 日上涨', '20 日上涨', '20 日跌超 5%']

function diffClass(val: number, base: number) {
  return val > base ? 'up' : val < base ? 'down' : ''
}
</script>

<template>
  <section class="panel r-card arena">
    <div class="r-head">
      <div>
        <span class="r-kicker">同资金起点 · 隔离对照赛</span>
        <h3 class="r-title">五基策略赛</h3>
      </div>
      <span class="r-badge neutral">模拟 · 不接管交易</span>
    </div>

    <div class="r-seg solid" role="group" aria-label="切换策略赛模式">
      <button
        v-for="(label, i) in ['历史回放', '上线后跟踪']"
        :key="label"
        type="button"
        class="r-seg-btn"
        :aria-pressed="live === !!i"
        @click="live = !!i"
      >
        {{ label }}
      </button>
    </div>

    <p class="r-note">
      {{ live ? arena.forward.start : arena.start }} 至 {{ arena.day }}
      <template v-if="live"> · {{ arena.forward.days }} 个净值日，{{ arena.forward.missed }} 日未生成计划</template>
    </p>

    <div v-if="live && arena.forward.days < 2" class="r-callout">
      已建立模拟账户，等待下一份正式净值。尚无跨日成绩。
    </div>
    <div v-else-if="current" class="r-callout">
      现行收盘规则相对原仓不动
      <strong :class="diffClass(current.value, rows[0]!.value)">{{ signedMoney(current.value - rows[0]!.value) }}</strong>
      <span>区间收益 {{ pct(current.gain) }} · 最大回撤 {{ current.dd }}%</span>
    </div>

    <p class="r-note">{{ live ? '按首次上线时的份额和成本起步' : '按当前份额和成本起步' }}，另设 1 万元分七次解锁。点方案可展开费用和压力测试。</p>

    <div class="r-tbl-row r-tbl-head arena-cols arena-head">
      <span>方案</span>
      <span>收益</span>
      <span>回撤</span>
      <span>比原仓(元)</span>
    </div>
    <details v-for="r in rows" :key="r.name + live" class="r-fold arena-fold">
      <summary class="r-fold-sum arena-sum">
        <span class="r-tbl-row arena-cols sum-grid">
          <b>{{ r.name }}</b>
          <span :class="diffClass(r.gain, 0)">{{ pct(r.gain, 1) }}</span>
          <span>{{ r.dd.toFixed(1) }}%</span>
          <span :class="diffClass(r.value, rows[0]!.value)">{{ Math.round(r.value - rows[0]!.value).toLocaleString() }}</span>
        </span>
      </summary>
      <div class="r-fold-body fold-box">
        <p v-if="r.matched != null" class="r-note">同平均仓位被动收益 {{ pct(r.matched) }} · 超额 {{ r.excess }} 个百分点</p>
        <p v-if="r.timing != null" class="r-note">相对原仓的收益差（百分点）：平均仓位与基准组合 {{ r.exposureEffect }} · 择时 {{ r.timing }} · 基金选择及费用 {{ r.selectionNet }}</p>
        <p class="r-note">期末 {{ money(r.value) }} · 最大本金缺口 {{ money(r.loss) }} · 首次达到成本 {{ r.breakEven ?? '未达到' }}</p>
        <p class="r-note">累计买入 {{ money(r.buys) }}（含回款再投） · 成交 {{ r.trades }} 笔 · 费用 {{ money(r.fees) }} · 双边换手 {{ r.turn }}% · 平均仓位 {{ r.usage }}%</p>
        <p v-if="r.stress" class="r-note">相比原仓，T+1 到账、T+3 加双边各千一成本、晚 20 日及晚 40 日起步分别为 {{ r.stress.map(v => signedMoney(v)).join('、') }}。</p>
      </div>
    </details>

    <details class="r-fold">
      <summary class="r-fold-sum">计价与资金口径</summary>
      <div class="r-fold-body">
        <p class="r-note">回放将当前持仓投射到起点，原份额假设已满 30 天。收益从期初市值计算，本金缺口按成本计算。预留预算全程计入权益，未解锁前不可用。收盘后定金额或份额，下个共同净值日成交，再下一日确认，按批次先进先出，赎回款默认 T+2 可用。现金不计息。</p>
        <p class="r-note">放量防守用科技 ETF 成交量辅助判断，覆盖 {{ arena.coverage }} 个信号日，缺量日沿用动态防守。</p>
        <p class="r-note">现行规则只回放收盘条件，不含真实尾盘行情。上线后跟踪独立记账，不追补错过的信号。亏损减仓、分批再入场只做模拟。</p>
      </div>
    </details>

    <details v-if="arena.sensitivity?.length" class="r-fold">
      <summary class="r-fold-sum">阈值敏感性 · {{ arena.sensitivity.length }} 次单参数回放</summary>
      <div class="r-fold-body">
        <p class="r-note">其他参数固定，分别调整 ±25% 和 ±50%。排名按收益计算，包含现金。按相同平均仓位及逐日仓位分别持有五基等权组合，两个对照均忽略调仓费用。</p>
        <div class="r-tbl-row r-tbl-head r-cols-4">
          <span>参数调整</span>
          <span>收益</span>
          <span>回撤</span>
          <span>排名</span>
        </div>
        <div v-for="v in arena.sensitivity" :key="v.key + v.factor" class="r-tbl-row r-cols-4">
          <span>{{ controls[v.key] }} ×{{ v.factor }}</span>
          <span :class="diffClass(v.gain, 0)">{{ pct(v.gain, 1) }}</span>
          <span>{{ v.dd }}%</span>
          <span>#{{ v.rank }}</span>
        </div>
      </div>
    </details>

    <h4 class="r-subtitle">概率预测 · 滚动检验</h4>
    <div v-for="(f, i) in arena.forecasts" :key="i" class="r-box forecast-card">
      <div class="r-head">
        <b>{{ labels[i] }}</b>
        <span class="r-badge" :class="f.values ? '' : 'neutral'">{{ f.values ? '通过' : '暂不展示' }}</span>
      </div>
      <p class="r-note">{{ f.days }} 个检验日 · Brier 误差 {{ f.brier ?? '—' }} / 历史频率 {{ f.baseline ?? '—' }}，越低越好。{{ f.days < (i ? 160 : 60) ? '样本不足。' : !f.values ? '未优于基准。' : '' }}</p>
      <p v-for="(v, j) in f.values ?? []" :key="j" class="r-note">
        {{ shortNames[funds[j]!.code] }} {{ v }}% <template v-if="i < 2">· 历史收益中位数 {{ f.median?.[j] }}%</template>
      </p>
    </div>

    <h4 class="r-subtitle">披露重仓股 · {{ arena.day }}</h4>
    <div v-if="breadth" class="r-metric-strip">
      <div class="r-metric-tile">
        <span>上涨占比</span>
        <b>{{ breadth.rising }}%</b>
      </div>
      <div class="r-metric-tile">
        <span>站上 20 日线</span>
        <b>{{ breadth.above }}%</b>
      </div>
      <div class="r-metric-tile">
        <span>量比前 20 日</span>
        <b>{{ breadth.volume ?? '—' }}×</b>
      </div>
    </div>
    <p v-if="breadth" class="r-note">{{ breadth.n }} 只沪深样本 · 创新低 {{ breadth.lows }} 只 · 接近跌停 {{ breadth.limit }} 只 · 涨跌幅标准差 {{ breadth.dispersion }}%。</p>
    <p v-else class="r-note">同日有效样本不足，暂不评价。缺失数据不按零处理。</p>
  </section>
</template>

<style scoped>
.arena-cols {
  grid-template-columns: minmax(0, 1.45fr) minmax(0, 0.9fr) minmax(0, 0.85fr) minmax(0, 1fr);
}

.arena-head {
  padding-right: 23px;
}

.arena-fold {
  margin-top: 0;
}

.arena-sum {
  color: var(--ink);
  padding: 6px 0;
}

.sum-grid {
  border-top: 0;
  padding: 4px 2px;
  font-weight: 600;
}

.sum-grid b {
  color: var(--ink);
  font-weight: 650;
}

.fold-box {
  background: var(--surface-subtle);
  border-radius: var(--radius-sm);
  padding: 6px 11px 8px;
  margin-bottom: 8px;
}

.forecast-card {
  margin-top: 8px;
}
</style>
