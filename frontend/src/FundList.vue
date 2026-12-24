<script setup lang="ts">
import { ChevronRight } from '@lucide/vue'
import { money, pct } from './report'
import type { DecisionRow } from './conditions'

defineProps<{ rows: DecisionRow[]; code: string; publicView: boolean }>()
defineEmits<{ select: [code: string] }>()
</script>

<template>
  <section class="list" aria-label="五只基金今日操作列表">
    <div class="line head">
      <span>{{ publicView ? '基金 / 行情' : '基金 / 持仓与原因' }}</span>
      <span>{{ publicView ? '基准市值 / 净值日' : '今日操作' }}</span>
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
          <em class="est-chip" :class="row.changePct > 0 ? 'up' : row.changePct < 0 ? 'down' : ''">
            {{ row.changeLabel }} {{ pct(row.changePct, 2) }}
          </em>
        </span>
        <span class="holding-line">
          <template v-if="row.publicOnly">正式净值 {{ row.nav.toFixed(4) }}</template>
          <template v-else-if="row.holding.shares > 0">
            {{ money(row.holding.amount) }}
            <b v-if="row.holding.returnPct !== null" :class="row.holding.returnPct >= 0 ? 'up' : 'down'">
              {{ pct(row.holding.returnPct, 1) }}
            </b>
            <span v-if="row.holding.breakevenPct > 0" class="be-tag">回本需+{{ row.holding.breakevenPct.toFixed(0) }}%</span>
          </template>
          <template v-else>{{ row.holdingLabel }}</template>
        </span>
        <span v-if="!row.publicOnly" class="plain-hint">{{ row.plainHint }}</span>
      </span>

      <span v-if="row.publicOnly" class="action-col">
        <strong>{{ money(row.fund.referenceValue) }}</strong>
        <small class="src">{{ publicView ? '' : '公开基准 · ' }}{{ row.fund.latest.slice(5) }}</small>
      </span>
      <span v-else class="action-col">
        <span class="badge" :class="'v-' + row.verdict">{{ row.verdictLabel }}</span>
        <small class="src">{{ row.sourceTag }}</small>
      </span>
      <ChevronRight :size="15" class="arrow" />
    </button>

    <div v-if="publicView" class="tip">导入本机持仓后，可按实际份额、成本和可用预算查看个人建议。公开基准不随本机交易改变。</div>
    <div v-else class="tip">
      <p><strong>加仓</strong>先看走势是否企稳，再看可用预算。现金池为零时不加仓。</p>
      <p><strong>减仓</strong>模型只在利润保护已开启、扣费后盈利至少 3% 时考虑减仓，未满 7 天的份额不计入。</p>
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
  min-height: 84px;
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
  gap: 5px;
  margin-top: 3px;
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
.plain-hint {
  display: block;
  margin-top: 3px;
  font-size: 12px;
  color: #6b7f77;
  line-height: 1.4;
}
.action-col {
  display: grid;
  justify-items: end;
  gap: 4px;
}
.action-col strong { font-size: 15px; font-variant-numeric: tabular-nums; }
.badge {
  display: inline-flex;
  align-items: center;
  font-size: 13px;
  font-weight: 680;
  padding: 5px 11px;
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
.tip p + p { margin-top: 5px; }
.tip strong { color: var(--ink); white-space: nowrap; }
@media (hover: hover) { .fund:hover { background: #f4faf6; } }
@media (max-width: 520px) {
  .line { padding: 0 11px; gap: 6px; }
  .head { min-height: 32px; font-size: 11.5px; }
  .fund { min-height: 64px; padding-top: 8px; padding-bottom: 8px; }
  .identity strong { font-size: 13.5px; }
  .est-chip { font-size: 10.5px; padding: 1px 5px; }
  .holding-line { font-size: 11.5px; margin-top: 2px; }
  .plain-hint { font-size: 11px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .badge { font-size: 11.5px; padding: 4px 8px; }
  .src { font-size: 10.5px; }
  .tip { margin: 0 11px; padding: 9px 0 11px; font-size: 11px; line-height: 1.5; }
}
</style>
