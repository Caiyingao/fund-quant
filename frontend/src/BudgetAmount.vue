<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { PencilLine } from '@lucide/vue'
import { parseBudget } from './conditions'

defineProps<{ id: string; label: string }>()
const input = defineModel<string>({ required: true })
const field = useTemplateRef<HTMLInputElement>('field')
const presets = Array.from({ length: 10 }, (_, index) => (index + 1) * 1000)
const amount = computed(() => parseBudget(input.value))
const invalid = computed(() => input.value !== '' && amount.value === null)

function editCustom() {
  field.value?.focus()
  field.value?.select()
}
</script>

<template>
  <div class="budget-input">
    <div class="field">
      <span aria-hidden="true">¥</span>
      <input
        :id="id"
        ref="field"
        v-model="input"
        type="text"
        inputmode="decimal"
        autocomplete="off"
        placeholder="输入金额或选下方档位"
        :aria-label="label"
        :aria-invalid="invalid"
        :aria-describedby="invalid ? id + '-error' : undefined"
      />
      <button type="button" class="custom" :aria-controls="id" @click="editCustom">
        <PencilLine :size="14" aria-hidden="true" />自定义
      </button>
    </div>
    <div class="presets" role="group" aria-label="快捷预算金额（元）">
      <button
        v-for="value in presets"
        :key="value"
        type="button"
        class="preset"
        :aria-pressed="amount === value"
        @click="input = String(value)"
      >¥{{ value }}</button>
    </div>
    <p v-if="invalid" :id="id + '-error'" class="error" role="alert">请输入大于 0 的金额，最多保留两位小数。</p>
  </div>
</template>

<style scoped>
.budget-input { container-type: inline-size; }
.field {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-left: 12px;
  border: 1px solid var(--line-strong);
  border-radius: 12px;
  background: var(--surface);
  font: 700 18px var(--font-num);
}
.field:focus-within {
  border-color: var(--brand);
  box-shadow: 0 0 0 3px rgba(11, 110, 91, 0.12);
}
input {
  flex: 1;
  min-width: 0;
  min-height: 44px;
  border: 0;
  padding: 0;
  background: transparent;
  outline: none;
}
input::placeholder { font: 400 13px var(--font-sans); color: var(--soft); }
.custom {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0 12px;
  min-height: 44px;
  color: var(--brand);
  font: 650 13px var(--font-sans);
}
.presets {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
  margin-top: 9px;
}
.preset {
  min-height: 42px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  font: 680 14px var(--font-num);
  color: var(--ink-secondary);
  white-space: nowrap;
}
.preset[aria-pressed='true'] {
  background: var(--brand);
  border-color: var(--brand);
  color: white;
  box-shadow: 0 3px 8px rgba(11, 110, 91, 0.18);
}
.error { color: #b91c1c; margin-top: 8px; font-size: 12px; }
@container (max-width: 305px) {
  .presets { gap: 4px; }
  .preset { font-size: 12px; }
  .custom { padding: 0 8px; }
  input::placeholder { font-size: 12px; }
}
</style>
