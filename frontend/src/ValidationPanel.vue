<script setup lang="ts">
import { computed } from 'vue'
import type study from './research.json'
import { pct } from './report'

const props = defineProps<{ validation: typeof study.validation }>()
const recovery = computed(() => props.validation.recovery)
const deeper = computed(() => recovery.value.folds.filter(f => f.staged.drawdown < f.prior.drawdown).length)
const variants = ['prior', 'staged'] as const
const test = computed(() => props.validation.continuous)
const folds = computed(() => props.validation.folds)
const summary = computed(() => [
  { label: '原规则', ...test.value.base },
  { label: '持有不动', ...test.value.hold },
  { label: '固定参数', ...test.value.fixed },
  { label: '滚动调参', ...test.value.selected },
])
const wins = computed(() => folds.value.filter(f => f.test.gain > f.base.gain).length)
const safer = computed(() => folds.value.filter(f => f.test.drawdown > f.base.drawdown).length)
const names: Record<string, string> = { base: '原规则', hold: '持有不动', mix: '综合策略', adaptive: '动态风控' }
</script>

<template>
  <section class="r-box val-box">
    <h4 class="val-title">亏损减仓与再入场 · 仅模拟</h4>
    <p class="r-note">{{ recovery.full.start }} 至 {{ recovery.full.end }}，五只初始浮亏均为 25%。分批方案在 {{ recovery.folds.length }} 个独立建账的 60 日区间中有 {{ deeper }} 段回撤更深。未启用实盘。</p>
    <div class="r-tbl-row r-tbl-head r-cols-4">
      <span>模拟方案</span>
      <span>收益</span>
      <span>最大回撤</span>
      <span>平均仓位</span>
    </div>
    <div v-for="k in variants" :key="k" class="r-tbl-row r-cols-4">
      <b>{{ k === 'prior' ? '动态风控' : '分批恢复' }}</b>
      <span :class="recovery.full[k].gain > 0 ? 'up' : recovery.full[k].gain < 0 ? 'down' : ''">{{ pct(recovery.full[k].gain) }}</span>
      <span>{{ pct(recovery.full[k].drawdown) }}</span>
      <span>{{ recovery.full[k].exposure }}%</span>
    </div>

    <details class="r-fold">
      <summary class="r-fold-sum">看减仓次数、再入场和压力测试</summary>
      <div class="r-fold-body">
        <p class="r-note">平时亏损减仓需连续两日低于 20 日线，单次最多减组合市值的 2%。紧急防守沿用原规则。减仓后至少等 5 个交易日，连站 3 日且组合解除防守后，首次回补最多 2%。</p>
        <p v-for="k in variants" :key="k" class="r-note">
          {{ k === 'prior' ? '动态风控' : '分批恢复' }}亏损减仓 {{ recovery.full[k].cuts }} 次，之后首次回补已满 10 日的 {{ recovery.full[k].refills }} 次中有 {{ recovery.full[k].positive }} 次上涨。每笔额外扣费 0.2%、赎回款 5 日后可用时，区间收益 {{ pct(recovery.stress[k].gain) }}，最大回撤 {{ pct(recovery.stress[k].drawdown) }}。
        </p>
        <div class="r-tbl-row r-tbl-head r-cols-4">
          <span>60日起点</span>
          <span>原回撤</span>
          <span>新回撤</span>
          <span>新收益</span>
        </div>
        <div v-for="f in recovery.folds" :key="f.start" class="r-tbl-row r-cols-4">
          <span>{{ f.start.slice(2) }}</span>
          <span>{{ pct(f.prior.drawdown) }}</span>
          <span>{{ pct(f.staged.drawdown) }}</span>
          <span :class="f.staged.gain > 0 ? 'up' : f.staged.gain < 0 ? 'down' : ''">{{ pct(f.staged.gain) }}</span>
        </div>
      </div>
    </details>

    <h4 class="val-title spaced">动态风控经得住换时间测试吗？</h4>
    <p class="r-note">{{ folds.length }} 段历史检验中，滚动调参有 <b>{{ safer }} 段</b>回撤更小，<b>{{ wins }} 段</b>收益超过原规则。仅模拟。</p>

    <details class="r-fold">
      <summary class="r-fold-sum">看滚动验证与连续持有结果</summary>
      <div class="r-fold-body">
        <p class="r-note">每次用过去 120 个交易日选风险倍数，隔一个交易日开始测试，未来 40 日不再调整倍数。只用完整区间。历史已用于设计规则，仍需未来数据验证。</p>
        <h4 class="val-sub">连续账户 · {{ test.start }} 至 {{ test.end }}</h4>
        <p class="r-note">连续保留持仓、现金、在途款和风控状态。固定参数始终使用 1 倍，滚动调参按每段开始前选出的倍数执行。</p>
        <div class="r-tbl-row r-tbl-head r-cols-4">
          <span>方案</span>
          <span>收益</span>
          <span>最大回撤</span>
          <span>平均仓位</span>
        </div>
        <div v-for="r in summary" :key="r.label" class="r-tbl-row r-cols-4">
          <b>{{ r.label }}</b>
          <span :class="r.gain > 0 ? 'up' : r.gain < 0 ? 'down' : ''">{{ pct(r.gain) }}</span>
          <span>{{ pct(r.drawdown) }}</span>
          <span>{{ r.exposure.toFixed(1) }}%</span>
        </div>
        <p v-if="test.selected.gain < test.fixed.gain && test.selected.drawdown < test.fixed.drawdown" class="r-disclaimer">
          滚动调参收益更低，回撤也更深。本次调参没有改善结果。
        </p>
        <h4 class="val-sub">分段测试 · 每段重新建账</h4>
        <p class="r-note">按训练期收益减去最大回撤绝对值，在 0.75、1、1.25 倍中选择。下表比较后续收益，分段收益不能相加。</p>
        <div class="r-tbl-row r-tbl-head r-cols-4">
          <span>测试起点</span>
          <span>倍数</span>
          <span>调参后</span>
          <span>原规则</span>
        </div>
        <div v-for="f in folds" :key="f.start" class="r-tbl-row r-cols-4">
          <span>{{ f.start.slice(2) }}</span>
          <span>{{ f.scale }}×</span>
          <span :class="f.test.gain > 0 ? 'up' : f.test.gain < 0 ? 'down' : ''">{{ pct(f.test.gain) }}</span>
          <span :class="f.base.gain > 0 ? 'up' : f.base.gain < 0 ? 'down' : ''">{{ pct(f.base.gain) }}</span>
        </div>
        <p class="r-note">末尾 {{ test.remaining }} 个交易日未满一段，暂不计入。</p>
      </div>
    </details>

    <details class="r-fold">
      <summary class="r-fold-sum">若连续三天下跌且无法卖出</summary>
      <div class="r-fold-body">
        <p class="r-note">用两年内每天收盘后的持仓做假设，全部基金每天跌 5%，连续三天无法交易。最差损失取所有起点中最严重的一次，不代表发生概率。</p>
        <div v-for="r in validation.stress" :key="r.mode" class="shock-row">
          <span>{{ names[r.mode] }}</span>
          <div class="r-bar-track"><div class="r-bar-fill warn" :style="{ width: Math.min(100, (-r.worst / 15) * 100) + '%' }" /></div>
          <b class="down num">{{ pct(r.worst) }}</b>
        </div>
        <h4 class="val-sub">额外费用与到账延迟</h4>
        <p class="r-note">另以两年完整样本重算。每笔调仓多付 0.2%，允许复投的策略需等 5 个交易日才能复用赎回款。下表为累计收益。</p>
        <div v-for="r in validation.stress" :key="r.mode" class="shock-row">
          <span>{{ names[r.mode] }}</span>
          <span class="num">{{ pct(r.normal.gain) }} →</span>
          <b class="num" :class="r.costly.gain > 0 ? 'up' : r.costly.gain < 0 ? 'down' : ''">{{ pct(r.costly.gain) }}</b>
        </div>
      </div>
    </details>
  </section>
</template>

<style scoped>
.val-box {
  margin-top: 12px;
}

.val-title {
  font-size: 13.5px;
  font-weight: 680;
  color: var(--ink);
  margin: 0 0 4px;
}

.val-title.spaced {
  margin-top: 12px;
}

.val-sub {
  font-size: 12.5px;
  font-weight: 660;
  color: var(--ink);
  margin: 10px 0 4px;
}

.shock-row {
  display: grid;
  grid-template-columns: 74px minmax(0, 1fr) 68px;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  font-size: 12px;
  border-top: 1px solid var(--line);
  text-align: right;
}

.shock-row > :first-child {
  text-align: left;
  color: var(--ink-secondary);
}
</style>
