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
  <section class="validation">
    <h4>亏损减仓与再入场 · 仅模拟</h4>
    <p>{{ recovery.full.start }} 至 {{ recovery.full.end }}，五只初始浮亏均为 25%。分批方案在 {{ recovery.folds.length }} 个独立建账的 60 日区间中有 {{ deeper }} 段回撤更深。未启用实盘。</p>
    <div class="line"><span>模拟方案</span><span>收益</span><span>最大回撤</span><span>平均仓位</span></div>
    <div v-for="k in variants" :key="k" class="line">
      <b>{{ k === 'prior' ? '动态风控' : '分批恢复' }}</b><span>{{ pct(recovery.full[k].gain) }}</span><span>{{ pct(recovery.full[k].drawdown) }}</span><span>{{ recovery.full[k].exposure }}%</span>
    </div>
    <details>
      <summary>看减仓次数、再入场和压力测试</summary>
      <p>平时亏损减仓需连续两日低于 20 日线，单次最多减组合市值的 2%。紧急防守沿用原规则。减仓后至少等 5 个交易日，连站 3 日且组合解除防守后，首次回补最多 2%。</p>
      <p v-for="k in variants" :key="k">{{ k === 'prior' ? '动态风控' : '分批恢复' }}亏损减仓 {{ recovery.full[k].cuts }} 次，之后首次回补已满 10 日的 {{ recovery.full[k].refills }} 次中有 {{ recovery.full[k].positive }} 次上涨。每笔额外扣费 0.2%、赎回款 5 日后可用时，区间收益 {{ pct(recovery.stress[k].gain) }}，最大回撤 {{ pct(recovery.stress[k].drawdown) }}。</p>
      <div class="line"><span>60 日起点</span><span>原回撤</span><span>新回撤</span><span>新收益</span></div>
      <div v-for="f in recovery.folds" :key="f.start" class="line"><span>{{ f.start.slice(2) }}</span><span>{{ pct(f.prior.drawdown) }}</span><span>{{ pct(f.staged.drawdown) }}</span><span>{{ pct(f.staged.gain) }}</span></div>
    </details>
    <h4>动态风控经得住换时间测试吗？</h4>
    <p>{{ folds.length }} 段历史检验中，滚动调参有 <b>{{ safer }} 段</b>回撤更小，<b>{{ wins }} 段</b>收益超过原规则。仅模拟。</p>
    <details>
      <summary>看滚动验证与连续持有结果</summary>
      <p>每次用过去 120 个交易日选风险倍数，隔一个交易日开始测试，未来 40 日不再调整倍数。只用完整区间。历史已用于设计规则，仍需未来数据验证。</p>
      <h4>连续账户 · {{ test.start }} 至 {{ test.end }}</h4>
      <p>连续保留持仓、现金、在途款和风控状态。固定参数始终使用 1 倍，滚动调参按每段开始前选出的倍数执行。</p>
      <div class="line"><span>方案</span><span>收益</span><span>最大回撤</span><span>平均仓位</span></div>
      <div v-for="r in summary" :key="r.label" class="line">
        <b>{{ r.label }}</b><span>{{ pct(r.gain) }}</span><span>{{ pct(r.drawdown) }}</span><span>{{ r.exposure.toFixed(1) }}%</span>
      </div>
      <p v-if="test.selected.gain < test.fixed.gain && test.selected.drawdown < test.fixed.drawdown">滚动调参收益更低，回撤也更深。本次调参没有改善结果。</p>
      <h4>分段测试 · 每段重新建账</h4>
      <p>按训练期收益减去最大回撤绝对值，在 0.75、1、1.25 倍中选择。下表比较后续收益，分段收益不能相加。</p>
      <div class="line"><span>测试起点</span><span>倍数</span><span>调参后</span><span>原规则</span></div>
      <div v-for="f in folds" :key="f.start" class="line">
        <span>{{ f.start.slice(2) }}</span><span>{{ f.scale }}×</span><span>{{ pct(f.test.gain) }}</span><span>{{ pct(f.base.gain) }}</span>
      </div>
      <p>末尾 {{ test.remaining }} 个交易日未满一段，暂不计入。</p>
    </details>
    <details>
      <summary>若连续三天下跌且无法卖出</summary>
      <p>用两年内每天收盘后的持仓做假设，全部基金每天跌 5%，连续三天无法交易。最差损失取所有起点中最严重的一次，不代表发生概率。</p>
      <div v-for="r in validation.stress" :key="r.mode" class="shock">
        <span>{{ names[r.mode] }}</span>
        <div class="track"><div class="loss" :style="{ width: Math.min(100, -r.worst / 15 * 100) + '%' }" /></div>
        <b>{{ pct(r.worst) }}</b>
      </div>
      <h4>额外费用与到账延迟</h4>
      <p>另以两年完整样本重算。每笔调仓多付 0.2%，允许复投的策略需等 5 个交易日才能复用赎回款。下表为累计收益。</p>
      <div v-for="r in validation.stress" :key="r.mode" class="shock">
        <span>{{ names[r.mode] }}</span><span>{{ pct(r.normal.gain) }} →</span><b>{{ pct(r.costly.gain) }}</b>
      </div>
    </details>
  </section>
</template>

<style scoped>
.validation { background: var(--paper); border: 1px solid var(--line); padding: 12px; border-radius: 12px; margin-top: 12px; }
.validation h4 { font-size: 13px; margin: 8px 0 5px; }
.validation h4:first-child { margin-top: 0; }
.validation p { margin: 5px 0 8px; color: var(--soft); line-height: 1.65; font-size: 12px; }
.validation b { color: var(--ink); }
.validation summary { font-size: 13px; padding: 10px 0; color: var(--teal); }
.line, .shock { display: grid; align-items: center; gap: 3px; padding: 7px 0; text-align: right; font-size: 12px; border-top: 1px solid var(--line); }
.line { grid-template-columns: 1.1fr 1fr 1fr 1fr; }
.shock { grid-template-columns: 1fr 1.6fr 1fr; }
.line > :first-child, .shock > :first-child { text-align: left; }
.track, .loss { height: 6px; border-radius: 4px; background: var(--line); }
.loss { background: #b3763d; }
@media(max-width: 360px) { .validation { padding: 9px; } .line { font-size: 11px; } }
</style>
