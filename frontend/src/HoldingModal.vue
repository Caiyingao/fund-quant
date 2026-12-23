<script setup lang="ts">
import { ref, useTemplateRef, watch } from 'vue'
import { RotateCcw, X } from '@lucide/vue'
import { last, type Fund } from './report'
import { shortNames } from './conditions'
import { resolveUserHolding, type OverrideMap } from './portfolio'

const props = defineProps<{
  open: boolean
  funds: Fund[]
  overrides: OverrideMap
  hasOverrides: boolean
}>()

const emit = defineEmits<{
  close: []
  save: [next: OverrideMap]
  reset: []
}>()

const dialogRef = useTemplateRef<HTMLDialogElement>('dialog')

interface DraftRow {
  code: string
  name: string
  latestNav: number
  amount: string
  returnPct: string
  extraCash: string
}

const drafts = ref<DraftRow[]>([])

function syncDrafts() {
  drafts.value = props.funds.map(f => {
    const h = resolveUserHolding(f, props.overrides[f.code])
    return {
      code: f.code,
      name: shortNames[f.code] ?? f.name,
      latestNav: last(f)[1],
      amount: h.amount > 0 ? h.amount.toFixed(2) : '0',
      returnPct: h.returnPct !== null ? h.returnPct.toFixed(2) : '0',
      extraCash: h.extraCash > 0 ? h.extraCash.toFixed(2) : '0',
    }
  })
}

watch(() => props.open, (isOpen) => {
  if (isOpen) {
    syncDrafts()
    if (!dialogRef.value?.open) dialogRef.value?.showModal()
  } else if (dialogRef.value?.open) {
    dialogRef.value.close()
  }
})

function handleSubmit() {
  const next: OverrideMap = {}
  const nowIso = new Date().toISOString()
  for (const row of drafts.value) {
    const amount = Math.max(0, Number(row.amount) || 0)
    const ret = Number(row.returnPct) || 0
    const extraCash = Math.max(0, Number(row.extraCash) || 0)
    const denom = 1 + ret / 100
    const cost = amount > 0 && denom > 0.01 ? amount / denom : amount
    next[row.code] = {
      amount,
      cost: Math.round(cost * 100) / 100,
      extraCash,
      refNav: row.latestNav,
      updatedAt: nowIso,
    }
  }
  emit('save', next)
  emit('close')
}

function handleReset() {
  emit('reset')
  emit('close')
}
</script>

<template>
  <dialog ref="dialog" class="holding-dialog" @cancel.prevent="$emit('close')">
    <div class="dialog-head">
      <div>
        <h2>编辑我的真实持仓</h2>
        <p class="dialog-sub">修改仅保存在当前浏览器本地并立即重算买卖信号；金额填 0 即切换为空仓，预留加仓金 &gt; 0 则趋势走强时允许提示加仓。</p>
      </div>
      <button class="icon" aria-label="关闭" @click="$emit('close')"><X :size="18" /></button>
    </div>

    <form @submit.prevent="handleSubmit">
      <div class="form-grid">
        <div v-for="item in drafts" :key="item.code" class="form-card">
          <div class="form-title">
            <strong>{{ item.name }}</strong>
            <small>{{ item.code }}</small>
          </div>
          <div class="fields">
            <label>
              <span>当前持有金额 (元)</span>
              <input v-model="item.amount" type="number" step="0.01" min="0" inputmode="decimal" />
            </label>
            <label>
              <span>持有收益率 (%)</span>
              <input v-model="item.returnPct" type="number" step="0.01" min="-99" max="999" inputmode="decimal" />
            </label>
            <label>
              <span>预留加仓金 (元，0=满仓)</span>
              <input v-model="item.extraCash" type="number" step="100" min="0" inputmode="decimal" />
            </label>
          </div>
        </div>
      </div>

      <div class="dialog-actions">
        <button v-if="hasOverrides" type="button" class="btn-ghost" @click="handleReset">
          <RotateCcw :size="14" />恢复仓库默认持仓
        </button>
        <div class="right-btns">
          <button type="button" class="btn-ghost" @click="$emit('close')">取消</button>
          <button type="submit" class="btn-primary">保存并重算买卖建议</button>
        </div>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.holding-dialog {
  width: min(640px, 95%);
  max-height: 88dvh;
  padding: 22px 24px;
}
.dialog-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 14px;
}
.dialog-sub {
  font-size: 12.5px;
  color: var(--soft);
  margin-top: 4px;
  line-height: 1.5;
}
.form-grid {
  display: grid;
  gap: 10px;
}
.form-card {
  padding: 12px 14px;
  border-radius: 12px;
  background: #f6faf7;
  border: 1px solid var(--line);
}
.form-title {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}
.form-title strong { font-size: 14px; }
.fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
label span {
  display: block;
  font-size: 11.5px;
  color: var(--soft);
  margin-bottom: 4px;
}
input {
  width: 100%;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid #cddad3;
  background: white;
  font: inherit;
  font-size: 14px;
  color: var(--ink);
}
input:focus {
  outline: 2px solid var(--teal);
  border-color: var(--teal);
}
.dialog-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
.right-btns {
  display: flex;
  gap: 8px;
  margin-left: auto;
}
.btn-ghost {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 9px 14px;
  border-radius: 9px;
  font-size: 13.5px;
  background: var(--paper);
  color: var(--ink);
}
.btn-ghost:hover { background: #e4efe8; }
.btn-primary {
  padding: 9px 16px;
  border-radius: 9px;
  font-size: 13.5px;
  font-weight: 600;
  color: white;
  background: var(--teal);
}
.btn-primary:hover { background: #085d4d; }
@media (max-width: 560px) {
  .holding-dialog { padding: 16px; }
  .fields { grid-template-columns: 1fr; gap: 8px; }
}
</style>
