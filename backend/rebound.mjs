// Experimental, close-only. Signals never read future NAVs or the personal book.
import { lotFeeRate } from './engine.mjs'
export const variants = { dip:'B 超跌', turn:'C 止跌', breadthTurn:'D 联动', blend:'E 左右结合' }
const round = n => Math.round(n*100)/100
const mean = xs => xs.reduce((a,b)=>a+b,0)/xs.length

export function signal(series, confirmation) {
  const prices=series.slice(-60).map(row=>row[1])
  const price=prices.at(-1), window=prices.slice(-20), ma=mean(window)
  const changes=prices.slice(-14).map((p,i)=>p-prices[prices.length-15+i])
  const total=changes.reduce((n,x)=>n+Math.abs(x),0)
  const rsi=total ? 100*changes.reduce((n,x)=>n+Math.max(0,x),0)/total : 50
  const dev=100*(price/ma-1), draw=100*(price/Math.max(...prices)-1)
  const low=ma-2*Math.sqrt(mean(window.map(x=>(x-ma)**2)))
  const hits=[rsi<30,dev<=-10,price<low,draw<=-20].filter(Boolean).length
  const dip=hits>=2 && price<ma
  const turn=dip && price>prices.at(-2) && price>prices.at(-4)
  const linked=typeof confirmation==='boolean'?confirmation:null
  return {rsi:round(rsi),dev:round(dev),draw:round(draw),hits,dip,turn,linked,
    breadthTurn:turn && linked===true,blend:turn}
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
