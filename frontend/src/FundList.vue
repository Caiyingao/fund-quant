<script setup lang="ts">
import { ChevronRight } from '@lucide/vue'
import { money, pct } from './report'
import type { DecisionRow } from './conditions'

defineProps<{ rows: DecisionRow[]; code: string }>()
defineEmits<{ select: [code: string] }>()
</script>

<template>
  <section class="list" aria-label="五只基金今日操作列表">
    <div class="line head">
      <span>基金 / 你的持仓</span>
      <span>今日建议</span>
    </div>
    <button
      v-for="row in rows"
      :key="row.fund.code"
      class="line fund"
      :aria-pressed="row.fund.code === code"
      aria-controls="fund-detail"
      @click="$emit('select', row.fund.code)"
    >
      <span class="identity">
        <span class="title-row">
          <strong>{{ row.name }}</strong>
          <em v-if="row.estMove !== null" class="est-chip" :class="row.estMove >= 0 ? 'up' : 'down'">
            估 {{ pct(row.estMove, 2) }}
          </em>
        </span>
        <span class="holding-line">
          <template v-if="row.holding.shares > 0">
            {{ money(row.holding.amount) }}
            <b v-if="row.holding.returnPct !== null" :class="row.holding.returnPct >= 0 ? 'up' : 'down'">
              {{ pct(row.holding.returnPct, 1) }}
            </b>
            <span v-if="row.holding.breakevenPct > 0" class="be-tag">回本需+{{ row.holding.breakevenPct.toFixed(0) }}%</span>
          </template>
          <template v-else>空仓</template>
          <span class="dot">·</span>
          <span class="hint">{{ row.triggerSummary }}</span>
        </span>
      </span>

      <span class="action-col">
        <span class="badge" :class="'tone-' + row.tone">{{ row.shortAction }}</span>
        <small class="src">{{ row.sourceTag }}</small>
      </span>
      <ChevronRight :size="15" class="arrow" />
    </button>

    <div class="tip">
      <p><strong>亏损不割肉</strong>净值未站上 20 日线时躺平禁补，随机定投先攒着；站稳 20 日线再提示补仓拉低成本。</p>
      <p><strong>回本后保护</strong>转盈后自动开启「高点回撤 15% 止盈一半」与「20/60 死叉落袋」，锁住利润。</p>
    </div>
  </section>
</template>

<style scoped>
.line {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 14px;
  align-items: center;
  gap: 10px;
  padding: 0 16px;
}
.head {
  min-height: 38px;
  font-size: 12px;
  color: var(--soft);
}
.head > :nth-child(2) { text-align: right; }
.fund {
  border-top: 1px solid #eaf0ec;
  min-height: 78px;
  padding-top: 11px;
  padding-bottom: 11px;
  text-align: left;
  position: relative;
}
.fund[aria-pressed='true'] {
  background: #f2f8f5;
  box-shadow: inset 3px 0 var(--teal);
}
.fund:active { background: #ebf4ee; }
.identity { min-width: 0; }
.title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.identity strong {
  font-size: 15px;
  font-weight: 640;
  letter-spacing: -.3px;
}
.est-chip {
  font-size: 11px;
  font-style: normal;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 5px;
  background: #f1f5f3;
}
.holding-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
  font-size: 12px;
  color: #4f645c;
}
.holding-line b { font-weight: 620; }
.be-tag {
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 4px;
  background: #f2f4f3;
  color: #5b7068;
}
.dot { color: #a7b8b1; }
.hint { color: #677d74; }
.action-col {
  display: grid;
  justify-items: end;
  gap: 4px;
}
.badge {
  display: inline-flex;
  align-items: center;
  font-size: 12.5px;
  font-weight: 650;
  padding: 5px 10px;
  border-radius: 8px;
  white-space: nowrap;
}
.src {
  font-size: 11px;
  color: #778c84;
}
.arrow { color: #95a7a0; }
.tip {
  border-top: 1px solid var(--line);
  margin: 0 16px;
  padding: 12px 0 15px;
  font-size: 12px;
  color: var(--soft);
  line-height: 1.6;
}
.tip p { display: flex; gap: 8px; }
.tip p + p { margin-top: 4px; }
.tip strong { color: var(--ink); white-space: nowrap; }
@media (hover: hover) { .fund:hover { background: #f4faf6; } }
@media (max-width: 480px) {
  .line { padding: 0 12px; gap: 7px; }
  .identity strong { font-size: 14px; }
  .badge { font-size: 12px; padding: 4px 8px; }
  .tip { margin: 0 12px; }
}
</style>
