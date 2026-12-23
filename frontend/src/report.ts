import { computed, onMounted, onUnmounted, shallowRef } from 'vue'

export type Mode = 'step' | 'hold' | 'cross'
export const modes: Mode[] = ['step', 'cross', 'hold']
export const labels = {step:'分批趋势',cross:'双均线',hold:'买入持有'}
export const colors = ['#147967','#ca812c','#7c87ad']
interface Order { day:string; action:string; nav:number; cash:number; units:number }
interface Result { gain:number; drawdown:number; orders:Order[]; curve:number[] }
export interface Fund {
  code:string; name:string; latest:string; forDay:string; stage:number; signal:string; change:number
  series:[string,number,number,number][]; runs:Record<Mode,Result>
}
interface Report { start:string; generated:string; engine:string; funds:Fund[] }

export const pct = (n:number) => (n>0?'+':'') + n.toFixed(2)+'%'
export const price = (n:number) => n.toFixed(4)
export const last = (f: Fund) => f.series[f.series.length-1]

const cnTime = () => new Date(Date.now()+8*3600000).toISOString().slice(0,16)
export function useReport(){
  const data = shallowRef<Report>()
  const code = shallowRef(localStorage.getItem('fundquant-code') || '')
  const current = computed(()=> data.value?.funds.find(x=>x.code===code.value) ?? data.value?.funds[0])
  const error = shallowRef(false)
  const loading = shallowRef(false)
  const now = shallowRef(cnTime())
  function select(c:string){code.value=c;localStorage.setItem('fundquant-code',c)}
  function expired(f:Fund){return error.value || now.value >= f.forDay+'T15:00'}
  async function refresh(){
    if(loading.value)return
    loading.value=true
    try {
      const res = await fetch('./report.json',{cache:'no-store'})
      if (!res.ok) throw new Error(String(res.status))
      const content:Report=await res.json()
      if (!content.funds?.length) throw new Error('报告缺少基金')
      data.value=content
      error.value=false
    } catch {error.value=true}
    finally{loading.value=false;now.value=cnTime()}
  }
  let clock:number, timer:number
  onMounted(()=>{
    refresh()
    clock=window.setInterval(()=>now.value=cnTime(),15000)
    timer=window.setInterval(refresh,300000)
  })
  onUnmounted(()=>{clearInterval(clock);clearInterval(timer)})
  return {data,current,select,expired,loading,error,refresh}
}
