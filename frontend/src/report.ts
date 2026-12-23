import { computed, onMounted, onUnmounted, shallowRef } from 'vue'

export type Mode = 'step' | 'hold' | 'cross'
export const modes: Mode[] = ['step', 'cross', 'hold']
export const labels = {step:'分批趋势',cross:'双均线',hold:'买入持有'}
export const colors = ['#147967','#ca812c','#7c87ad']
interface Order { day:string; action:string; nav:number; cash:number; units:number }
interface Result { gain:number; drawdown:number; orders:Order[]; curve:number[] }
export interface Fund {
  code:string; name:string; latest:string; forDay:string; stage:number; locked:boolean; signal:string; change:number
  series:[string,number,number,number][]; runs:Record<Mode,Result>
}
export interface Snapshot {
  code:string; name:string; latest:string; stage:number; signal:string; reason:string
  quality:string; closeMAE?:number; asOf?:string; expires?:string
  history:{day:string;error:number}[]; tailMAE:number|null; pending:string[]
}
export interface Pulse { day:string; generated:string; base:string; session:string; funds:Snapshot[] }
interface Report { start:string; generated:string; engine:string; funds:Fund[]; pulse?:Pulse }

export const pct = (n:number) => (n>0?'+':'') + n.toFixed(2)+'%'
export const price = (n:number) => n.toFixed(4)
export const last = (f: Fund) => f.series[f.series.length-1]

const cnTime = (time:number) => new Date(time+8*3600000).toISOString().slice(0,16)
export function useReport(){
  const data = shallowRef<Report>()
  const code = shallowRef(localStorage.getItem('fundquant-code') || '')
  const current = computed(()=> data.value?.funds.find(x=>x.code===code.value) ?? data.value?.funds[0])
  const error = shallowRef(false)
  const loading = shallowRef(false)
  const now = shallowRef(Date.now())
  function select(c:string){code.value=c;localStorage.setItem('fundquant-code',c)}
  function expired(f:Fund){return error.value || cnTime(now.value) >= f.forDay+'T15:00'}
  async function refresh(){
    if(loading.value)return
    loading.value=true
    try {
      const res = await fetch('./report.json?t='+Math.floor(Date.now()/30000),{cache:'no-store',signal:AbortSignal.timeout(15000)})
      if (!res.ok) throw new Error(String(res.status))
      const content:Report=await res.json()
      if (!content.funds?.length) throw new Error('报告缺少基金')
      const pulse=content.pulse
      if (pulse && (pulse.base!==content.generated || pulse.funds.length!==5 ||
        pulse.funds.some((f,i)=>f.code!==content.funds[i]?.code || !Array.isArray(f.history))))
        throw new Error('盘中数据版本不一致')
      data.value=content
      error.value=false
    } catch {error.value=true}
    finally{loading.value=false;now.value=Date.now()}
  }
  let clock:number, timer:number, lastPoll=0
  function poll(){
    now.value=Date.now()
    const t=cnTime(now.value).slice(11)
    const interval=t>='14:45' && t<'15:00' ? 30000 : 300000
    if(now.value-lastPoll>=interval){
      lastPoll=now.value
      refresh()
    }
  }
  onMounted(()=>{
    poll()
    clock=window.setInterval(()=>now.value=Date.now(),1000)
    timer=window.setInterval(poll,10000)
    document.addEventListener('visibilitychange',poll)
  })
  onUnmounted(()=>{clearInterval(clock);clearInterval(timer);document.removeEventListener('visibilitychange',poll)})
  return {data,now,current,select,expired,loading,error,refresh}
}
