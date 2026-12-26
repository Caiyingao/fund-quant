import { closeSignal } from '../frontend/src/zones.ts'
// Experimental, close-only. Signals never read future NAVs or the personal book.
import { lotFeeRate } from './engine.mjs'
export const variants = { dip:'B 超跌', turn:'C 止跌', breadthTurn:'D 联动', blend:'E 左右结合' }
const mean = xs => xs.reduce((a,b)=>a+b,0)/xs.length
const round = n => Math.round(n*100)/100
export function signal(series, confirmation) {
  return closeSignal(series.slice(-60).map(row=>row[1]), confirmation)
}

// Mark each actual simulated purchase at the horizon, independently of portfolio exits.
// Fund confirmation is the session after execution. Open horizons have no outcome.
export function outcomes(fills, dates, nav, codes) {
  return [5,10,20].map(days=>{
    const observations=[]
    for(const {i,j} of fills){
      if(i+days>=dates.length)continue
      const returns=nav.slice(i+1,i+days+1).map((row,k)=>
        100*(row[j]/nav[i][j]*(1-lotFeeRate(codes[j],dates[i+1],dates[i+1+k]))-1))
      observations.push({gain:returns.at(-1),low:Math.min(0,...returns)})
    }
    return {days,n:observations.length,negative:observations.filter(x=>x.gain<0).length,
      gain:observations.length?round(mean(observations.map(x=>x.gain))):null,
      worst:observations.length?round(Math.min(...observations.map(x=>x.low))):null}
  })
}

// A counterfactual per signal, independent of available shares and cash.
// De-cluster each fund separately; intervals and different funds may still overlap.
export function eventStudy(signals,dates,nav,codes,cooldown) {
  return ['dip','turn','breadthTurn'].map(mode=>{
    const events=[]
    const byFund=codes.map((code,j)=>{
      let next=60
      const fills=[]
      for(let i=60;i<dates.length-1;i++){
        if(i>=next && signals[i][j][mode]){
          fills.push({i:i+1,j})
          next=i+cooldown
        }
      }
      events.push(...fills)
      return {code,n:fills.length,horizons:outcomes(fills,dates,nav,codes)}
    })
    return {name:variants[mode],n:events.length,horizons:outcomes(events,dates,nav,codes),byFund}
  })
}
