<script setup lang="ts">
import { ChevronRight, Shield } from '@lucide/vue'
import { money, pct, signedMoney } from './report'
import PriceBand from './PriceBand.vue'
import type { ZoneMap } from './zones'
import type { DecisionRow } from './conditions'

defineProps<{ rows: DecisionRow[]; code: string; bands: ZoneMap }>()
defineEmits<{ select: [code: string] }>()
</script>

<template>
  <section class="fund-feed" aria-label="五只基金今日操作卡片列表">
    <div class="feed-header">
      <div class="fh-left">
        <h2>我的基金</h2>
        <span class="fh-count">{{ rows.length }} 只</span>
      </div>
      <span class="fh-mode">{{ rows.every(r => r.guide) ? '正式净值参考' : '盘中决策信号' }}</span>
    </div>

    <div class="card-stack">
      <button
        v-for="row in rows"
        :key="row.fund.code"
        type="button"
        class="fund-card"
        :aria-pressed="row.fund.code === code"
        aria-controls="fund-detail"
        @click="$emit('select', row.fund.code)"
      >
        <!-- Top Row: Name + Code + Verdict Capsule -->
        <div class="fc-top">
          <div class="fc-identity">
            <div class="fc-name-row">
              <strong class="fc-name">{{ row.name }}</strong>
              <span class="fc-code">{{ row.fund.code }}</span>
            </div>
            <div class="fc-tags">
              <em class="move-pill" :class="row.changePct > 0 ? 'up-pill' : row.changePct < 0 ? 'down-pill' : ''">
                {{ row.changeLabel }} {{ pct(row.changePct, 2) }}
              </em>
              <span v-if="row.holding.breakevenPct > 0" class="be-tag">
                距回本 +{{ row.holding.breakevenPct.toFixed(0) }}%
              </span>
            </div>
          </div>

          <div class="fc-verdict">
            <span class="badge" :class="row.guide ? 'v-hold' : 'v-' + row.verdict">
              {{ row.guide?.label ?? row.verdictLabel }}
            </span>
            <small class="src">{{ row.guide && !row.isLiveDecision ? '净值参考' : row.sourceTag }}</small>
          </div>
        </div>

        <!-- Middle Row: 3-Column Bento Metrics -->
        <div class="fc-metrics">
          <div class="fcm-col">
            <span>持有市值</span>
            <b>{{ row.holding.shares > 0 ? money(row.holding.amount) : row.holdingLabel }}</b>
          </div>
          <div class="fcm-col">
            <span>持有收益率</span>
            <b v-if="row.holding.shares > 0 && row.holding.returnPct !== null" :class="row.holding.returnPct > 0 ? 'up' : row.holding.returnPct < 0 ? 'down' : ''">
              {{ pct(row.holding.returnPct, 1) }}
            </b>
            <b v-else>—</b>
          </div>
          <div class="fcm-col">
            <span>{{ row.dayView?.source === '正式净值' ? '今日变动' : '今日预估' }}</span>
            <b v-if="row.dayView" :class="row.dayView.profit > 0 ? 'up' : row.dayView.profit < 0 ? 'down' : ''">
              {{ signedMoney(row.dayView.profit) }}
            </b>
            <b v-else class="muted-val">待更新</b>
          </div>
        </div>

        <PriceBand compact :row="row" :zone="bands[row.fund.code]" />
        <!-- Bottom Row: Signal Explanation & Chevron -->
        <div class="fc-foot">
          <span class="fc-hint">
            {{ row.guide?.hint ?? row.plainHint }}
            <template v-if="row.guide?.previous"> · {{ row.guide.previous }}（复盘）</template>
          </span>
          <ChevronRight :size="16" class="fc-arrow" />
        </div>
      </button>
    </div>

    <div class="rule-footnote">
      <Shield :size="14" class="rf-icon" />
      <p>
        <b>模型规则　</b>亏损期不触发止盈。加仓需连续 3 天站上 20 日线，并有可用预算。减仓需开启利润保护且扣费后收益率至少 3%，未满 7 天的份额不卖。
      </p>
    </div>
  </section>
</template>

<style scoped>
.fund-feed {
  display: grid;
  gap: 10px;
}

.feed-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 4px;
}

.fh-left {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.fh-left h2 {
  font-size: 16.5px;
  font-weight: 720;
}

.fh-count {
  font-size: 11.5px;
  font-weight: 620;
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(11, 110, 91, 0.1);
  color: var(--brand);
}

.fh-mode {
  font-size: 11.5px;
  font-weight: 560;
  color: var(--soft);
}

.card-stack {
  display: grid;
  gap: 10px;
}

.fund-card {
  width: 100%;
  text-align: left;
  padding: 14px 15px 12px;
  border-radius: 18px;
  background: var(--surface);
  border: 1px solid rgba(224, 232, 238, 0.95);
  box-shadow: var(--shadow-card);
  display: grid;
  gap: 11px;
}

.fund-card[aria-pressed='true'] {
  border-color: var(--brand);
  box-shadow: 0 0 0 1px var(--brand), var(--shadow-card);
}

@media (max-width: 960px) {
  /* On mobile tapping opens the sheet, so don't keep a permanent heavy ring on the default card */
  .fund-card[aria-pressed='true'] {
    border-color: rgba(224, 232, 238, 0.95);
    box-shadow: var(--shadow-card);
  }
}

@media (hover: hover) {
  .fund-card:hover {
    border-color: var(--brand-border);
    box-shadow: var(--shadow-hover);
    transform: translateY(-1px);
  }
}

.fc-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}

.fc-identity {
  min-width: 0;
  flex: 1;
}

.fc-name-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.fc-name {
  font-size: 15.5px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--ink);
}

.fc-code {
  font-family: var(--font-num);
  font-size: 11.5px;
  color: var(--soft);
}

.fc-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 5px;
}

.move-pill {
  font-family: var(--font-num);
  font-style: normal;
  font-size: 13px;
  font-weight: 650;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--surface-subtle);
  color: var(--ink-secondary);
}

.move-pill.up-pill {
  background: var(--up-bg);
  color: var(--up);
}

.move-pill.down-pill {
  background: var(--down-bg);
  color: var(--down);
}

.be-tag {
  font-size: 11px;
  font-weight: 550;
  padding: 2px 7px;
  border-radius: 6px;
  background: #f3f5f8;
  color: var(--soft);
}

.fc-verdict {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
  flex-shrink: 0;
}

.badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12.5px;
  font-weight: 700;
  padding: 4px 11px;
  border-radius: 999px;
  white-space: nowrap;
}

.src {
  font-size: 11px;
  color: var(--soft);
}

.fc-metrics {
  display: grid;
  grid-template-columns: 1.15fr 0.9fr 1fr;
  gap: 8px;
  padding: 9px 11px;
  border-radius: 12px;
  background: var(--surface-subtle);
}

.fcm-col span {
  display: block;
  font-size: 11px;
  color: var(--soft);
}

.fcm-col b {
  display: block;
  font-family: var(--font-num);
  font-size: 14px;
  font-weight: 700;
  color: var(--ink);
  margin-top: 2px;
}

.fcm-col .muted-val {
  color: var(--muted);
  font-weight: 550;
}

.fc-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--line);
}

.fc-hint {
  font-size: 12px;
  color: var(--ink-secondary);
  line-height: 1.45;
  min-width: 0;
}

.fc-arrow {
  color: var(--muted);
  flex-shrink: 0;
}

.rule-footnote {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 12px 14px;
  border-radius: 15px;
  background: rgba(255, 255, 255, 0.72);
  border: 1px solid var(--line);
  font-size: 11.5px;
  color: var(--soft);
  line-height: 1.55;
}

.rf-icon {
  color: var(--brand);
  flex-shrink: 0;
  margin-top: 2px;
}

.rule-footnote b {
  color: var(--ink-secondary);
}

@media (max-width: 400px) {
  .fund-card {
    padding: 12px 12px 11px;
  }
  .fc-name {
    font-size: 14.5px;
  }
  .fc-metrics {
    padding: 8px 9px;
    gap: 6px;
  }
  .fcm-col b {
    font-size: 13px;
  }
}
</style>
