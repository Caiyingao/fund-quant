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
const isCustom = computed(() => amount.value !== null && !presets.includes(amount.value))

function formatTier(value: number) {
  return value === 10000 ? '1万' : `${value / 1000}千`
}

function editCustom() {
  field.value?.focus()
  field.value?.select()
}
</script>

<template>
  <div class="budget-input">
    <div class="field">
      <span class="yen" aria-hidden="true">¥</span>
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
      <button
        type="button"
        class="custom"
        :class="{ active: isCustom }"
        :aria-pressed="isCustom"
        :aria-controls="id"
        @click="editCustom"
      >
        <PencilLine :size="14" aria-hidden="true" />自定义
      </button>
    </div>

    <div class="presets" role="group" aria-label="快捷预算金额（元）">
      <button
        v-for="value in presets"
        :key="value"
        type="button"
        class="preset"
        :aria-label="`预算 ${value} 元`"
        :aria-pressed="amount === value"
        @click="input = String(value)"
      >
        {{ formatTier(value) }}
      </button>
    </div>

    <p v-if="invalid" :id="id + '-error'" class="error" role="alert">
      请输入大于 0 的金额，最多保留两位小数。
    </p>
  </div>
</template>

<style scoped>
.budget-input {
  container-type: inline-size;
}

.field {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 5px 0 12px;
  border: 1px solid var(--line-strong);
  border-radius: 13px;
  background: var(--surface);
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}

.field:focus-within {
  border-color: var(--brand);
  box-shadow: 0 0 0 3px var(--brand-glow);
}

.yen {
  font-family: var(--font-num);
  font-size: 18px;
  font-weight: 740;
  color: var(--ink-secondary);
}

input {
  flex: 1;
  min-width: 0;
  min-height: 44px;
  border: 0;
  padding: 0;
  background: transparent;
  font-family: var(--font-num);
  font-size: 18px;
  font-weight: 740;
  color: var(--ink);
  outline: none;
}

input::placeholder {
  font: 450 13px var(--font-sans);
  color: var(--muted);
}

.custom {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0 11px;
  min-height: 36px;
  border-radius: 9px;
  background: var(--surface-subtle);
  border: 1px solid var(--line);
  color: var(--brand);
  font: 660 12.5px var(--font-sans);
  white-space: nowrap;
  flex-shrink: 0;
}

.custom.active {
  background: var(--brand-soft);
  border-color: var(--brand);
  color: var(--brand-dark);
}

.presets {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
  margin-top: 9px;
}

.preset {
  min-height: 40px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  font-family: var(--font-num);
  font-size: 13.5px;
  font-weight: 680;
  color: var(--ink-secondary);
  white-space: nowrap;
}

.preset:hover {
  border-color: var(--brand-border);
  color: var(--brand);
}

.preset[aria-pressed='true'] {
  background: var(--brand-dark);
  border-color: var(--brand-dark);
  color: #ffffff;
  box-shadow: 0 3px 10px rgba(6, 50, 42, 0.22);
}

.error {
  color: var(--up);
  margin-top: 8px;
  font-size: 12px;
  font-weight: 560;
}

@container (max-width: 305px) {
  .presets {
    gap: 4px;
  }
  .preset {
    font-size: 12.5px;
    min-height: 38px;
  }
  .custom {
    padding: 0 8px;
    font-size: 12px;
  }
  input::placeholder {
    font-size: 12px;
  }
}
</style>
