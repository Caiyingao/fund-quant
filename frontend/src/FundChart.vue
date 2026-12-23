<script setup lang="ts">
import { onMounted, onUnmounted, useTemplateRef, watch } from 'vue'
import { init, use, type ECharts } from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { labels, modes, colors, type Fund } from './report'

use([LineChart, GridComponent, TooltipComponent, SVGRenderer])

const props = defineProps<{
  fund: Fund
  period: number
  compare: boolean
  showLongMA: boolean
}>()

const box = useTemplateRef('box')
let chart: ECharts
let observer: ResizeObserver

function render() {
  const { fund, period, compare, showLongMA } = props
  const rows = period > 0 ? fund.series.slice(-period) : fund.series
  const baseSeries = compare
    ? modes.map((m, i) => ({
        type: 'line' as const,
        name: labels[m],
        showSymbol: false,
        data: period > 0 ? fund.runs[m].curve.slice(-period) : fund.runs[m].curve,
        lineStyle: { width: i === 0 ? 2.5 : 1.6, type: i === 2 ? ('dashed' as const) : ('solid' as const) },
        areaStyle: i === 0
          ? { color: { type: 'linear' as const, x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: '#14796733' }, { offset: 1, color: '#14796700' }] } }
          : undefined,
      }))
    : [
        {
          type: 'line' as const,
          name: '单位净值',
          showSymbol: false,
          data: rows.map(r => r[1]),
          lineStyle: { width: 2.5 },
          areaStyle: { color: { type: 'linear' as const, x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: '#14796733' }, { offset: 1, color: '#14796700' }] } },
        },
        {
          type: 'line' as const,
          name: 'MA20',
          showSymbol: false,
          data: rows.map(r => r[2]),
          lineStyle: { width: 1.6 },
        },
        {
          type: 'line' as const,
          name: 'MA60',
          showSymbol: false,
          data: rows.map(r => r[3]),
          lineStyle: { width: 1.6, type: 'dashed' as const },
        },
        ...(showLongMA
          ? [
              {
                type: 'line' as const,
                name: 'MA100',
                showSymbol: false,
                data: rows.map(r => r[4]),
                lineStyle: { width: 1.3, color: '#8a5a9e', type: 'dotted' as const },
                itemStyle: { color: '#8a5a9e' },
              },
              {
                type: 'line' as const,
                name: 'MA250',
                showSymbol: false,
                data: rows.map(r => r[5]),
                lineStyle: { width: 1.4, color: '#c45b4d', type: 'dotted' as const },
                itemStyle: { color: '#c45b4d' },
              },
            ]
          : []),
      ]

  chart.setOption({
    color: colors,
    animationDuration: 320,
    grid: { top: 16, left: 54, right: 13, bottom: 34 },
    tooltip: {
      trigger: 'axis',
      confine: true,
      renderMode: 'richText',
      valueFormatter: (n: number | null) => n == null ? '—' : compare ? n.toFixed(2) + '%' : n.toFixed(4),
    },
    xAxis: {
      type: 'category',
      data: rows.map(r => r[0]),
      boundaryGap: false,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: '#728780', hideOverlap: true, formatter: (s: string) => s.slice(5) },
    },
    yAxis: {
      type: 'value',
      scale: true,
      splitNumber: 4,
      axisLabel: { color: '#728780', formatter: compare ? '{value}%' : '{value}' },
      splitLine: { lineStyle: { color: '#e6edea', type: 'dashed' } },
    },
    series: baseSeries,
  }, true)
}

onMounted(() => {
  chart = init(box.value!, undefined, { renderer: 'svg' })
  render()
  observer = new ResizeObserver(() => chart.resize())
  observer.observe(box.value!)
})

watch(() => [props.fund, props.period, props.compare, props.showLongMA], render)
onUnmounted(() => { observer.disconnect(); chart.dispose() })
</script>

<template>
  <div ref="box" role="img" :aria-label="fund.name + (compare ? '策略收益对比' : '净值与均线走势')" style="height:278px;width:100%"></div>
</template>
