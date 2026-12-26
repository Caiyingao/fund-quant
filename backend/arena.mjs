import { variants as reboundModes, signal, outcomes, eventStudy } from './rebound.mjs'
import rules from '../frontend/src/params.json' with { type: 'json' }
import { constantExposure } from './strategies.mjs'
import { commonWindow } from './nav-window.mjs'
// All state below belongs to hypothetical accounts. There is no broker or GitHub write path.
import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { codes } from './strategies.mjs'
import { decisionInputs, allocateDecisions, calibrateLots, lotFeeRate } from './engine.mjs'

const path = process.argv[2] || 'frontend/public/report.json'
const report = JSON.parse(readFileSync(path))
const names = { hold:'原仓不动', cash:'等值现金', regular:'不定期等投', ma:'均线', current:'现行收盘规则',
  defense:'动态防守', crowded:'放量防守', parity:'风险平价', hrp:'层次风险平价', bl:'BL 观点配置', cvar:'尾部损失最小', robust:'最差窗口优先',
  panic:'恐慌修复', bottom:'底部企稳', confirm:'趋势确认', strong:'趋势强化' }
const cohort=['current', ...Object.keys(reboundModes)]
const round = x => Math.round(x*100)/100
const sum = xs => xs.reduce((a,b)=>a+b,0)
const avg = xs => sum(xs)/xs.length
function sd(xs){
  const mean=avg(xs)
  return Math.sqrt(sum(xs.map(x=>(x-mean)**2))/(xs.length-1))
}
const { portfolio } = report
const funds = commonWindow(report.funds)
assert.deepEqual(funds.map(f=>f.code), codes)
assert.deepEqual(Object.keys(portfolio.funds).sort(), [...codes].sort())
const dates = funds[0].series.map(r=>r[0])
assert(dates.length >= 125 && dates.every((d,i)=>!i || d>dates[i-1]))
for (const f of funds) {
  assert.deepEqual(f.series.map(r=>r[0]), dates)
  assert(f.series.every(r=>Number.isFinite(r[1]) && r[1]>0))
}
const nav = dates.map((_,i)=>funds.map(f=>f.series[i][1]))
const end = dates.length-1
const {weights,forecasts} = JSON.parse(execFileSync(process.env.FUND_PYTHON || 'python3',['backend/challenges.py'],
  { input:JSON.stringify(nav),encoding:'utf8',timeout:30000 }))
// Precompute trailing volatility without sharing future observations.
const daily = funds.map(f=>f.series.slice(1).map((r,k)=>r[1]/f.series[k][1]-1))
const rolling = daily.map(moves=>moves.slice(59).map((_,k)=>sd(moves.slice(k,k+60))*Math.sqrt(252)*100))
const tape = dates.map((day,i)=>i<60 ? null : funds.map((f,j)=>{
  const series=f.series.slice(0,i+1)
  const moves=daily[j].slice(0,i)
  const ann=rolling[j].slice(0,i-59)
  const cur=ann.at(-1), med=[...ann].sort((a,b)=>a-b)[Math.floor(ann.length/2)], spread=ann.length>=20?sd(ann):0
  const regime=cur>=45 || spread>0 && cur>med+spread ? '高波动' : cur<=20 || spread>0 && cur<med-.8*spread?'低波动':'正常波动'
  const volatility={regime,annVol60:round(cur),sigma20:round(sd(moves.slice(-20))*100)}
  const episodeId=series.filter((r,k)=>r[1]>r[2] && (!k || series[k-1][1]<=series[k-1][2])).length
  return {code:f.code,series,latest:day,forDay:dates[i+1]??f.forDay,episodeId,volatility,
    mom20Pct:round(100*(nav[i][j]/nav[i-20][j]-1)),locked:false,longMA:{dev100:null,dev250:null},
    triggers:{standMa20Pct:0,cross2060Pct:null}}
}))
const signals=tape.map(row=>row?.map(f=>signal(f.series,report.reboundLinks?.[f.code]?.[f.latest])))
delete report.reboundLinks
const released = {0:900,9:1600,26:700,39:2400,63:1200,88:1800,119:1400}
const shares = e=>round(sum(e.lots.map(l=>l.shares)))
const cost = e=>round(sum(e.lots.map(l=>l.cost)))
function seed(mode,i,forward=false){
  const p={funds:{},poolDraws:[],cashPool:portfolio.cashPool??0}
  let principal=10000+p.cashPool
  codes.forEach((code,j)=>{
    const lots=portfolio.funds[code].lots.map(l=>({...l,confirmDate:forward ? l.confirmDate??l.heldBy :
      new Date(Date.parse(dates[i])-31*86400000).toISOString().slice(0,10)}))
    principal+=cost({lots})
    if(mode==='cash')p.cashPool+=shares({lots})*nav[i][j]
    p.funds[code]={lots:mode==='cash'?[]:lots,peak:nav[i][j],stage:0}
  })
  return {mode,p,principal,age:0,reserve:10000,due:[],orders:[],fees:0,buys:0,turn:0,peak:0,dd:0,loss:0,usage:0,trades:0}
}
function fill(s,i,lag,stress){
  const p=s.p
  for(const o of s.orders){
    const {j,buy,sell}=o, code=codes[j], e=p.funds[code], price=nav[i][j]
    const n=shares(e), basis=cost(e)
    // A last-day buy gets its confirmation stamped on the next observed common session.
    if(buy){
      assert(buy<=p.cashPool+.001)
      const fee=round(stress*buy), count=round((buy-fee)/price)
      p.cashPool=round(p.cashPool-buy)
      p.poolDraws.push({day:dates[i],amount:buy})
      e.lots=calibrateLots(e.lots,'9999-12-31',round(n+count),round(basis+buy))
      e.episode={...o.episode,lastNav:buy/count,lastBuyDay:'9999-12-31'}
      s.fees+=fee
      s.buys+=buy
      s.fills?.push({i,j})
      if(o.transition?.nextProbe)s.probes=(s.probes??0)+1
      s.turn+=buy
    }else{
      let left=sell, fee=0
      for(const lot of e.lots){
        const take=Math.min(lot.shares,left)
        fee+=take*price*lotFeeRate(code,lot.confirmDate,dates[i])
        left=round(left-take)
      }
      assert(left===0 && sell>0)
      const gross=round(sell*price)
      fee=round(fee+gross*stress)
      s.due.push({wait:lag,amount:round(gross-fee)})
      s.fees+=fee
      s.turn+=gross
      e.lots=calibrateLots(e.lots,dates[i],round(n-sell),round(basis*(n-sell)/n))
      if(sell>=.3*n)e.halfDone=true
      if(!e.lots.length)Object.assign(e,{armed:false,halfDone:false,peakProfit:0,episode:undefined})
    }
    if (o.transition) Object.assign(e, o.transition)
    s.trades++
  }
  s.orders=[]
}
function step(s,i,lag=2,stress=0,plan=true){
  const {mode,p,age}=s, day=dates[i]
  for(const item of s.due)if(--item.wait===0)p.cashPool=round(p.cashPool+item.amount)
  s.due=s.due.filter(x=>x.wait>0)
  for(const e of Object.values(p.funds)){
    for(const lot of e.lots)if(lot.confirmDate==='9999-12-31')lot.confirmDate=day
    if(e.episode?.lastBuyDay==='9999-12-31')e.episode.lastBuyDay=day
  }
  fill(s,i,lag,stress)
  const deposit=released[age]??0
  s.reserve-=deposit
  p.cashPool=round(p.cashPool+deposit)
  const amounts=codes.map((c,j)=>shares(p.funds[c])*nav[i][j])
  const invested=sum(amounts), capital=invested+p.cashPool+sum(s.due.map(x=>x.amount))
  const equity=capital+s.reserve
  assert(Number.isFinite(equity) && p.cashPool>=0 && s.reserve>=0)
  s.start??=equity
  s.value=equity
  s.peak=Math.max(s.peak,equity)
  s.dd=Math.max(s.dd,100*(1-equity/s.peak))
  s.loss=Math.max(s.loss,s.principal-equity)
  s.usage+=100*invested/equity
  if(equity>=s.principal)s.breakEven??=day
  s.age++
  if(!plan || mode==='hold'||mode==='cash')return
  let cash=p.cashPool
  function order(j,buy,sell,episode,transition){
    buy=Math.min(cash,round(Math.max(0,buy)))
    if(buy>=10){
      s.orders.push({j,buy,episode,transition})
      cash=round(cash-buy)
    }else if(sell>0){
      const lots=p.funds[codes[j]].lots
      const free=sum(lots.filter(l=>Date.parse(day)-Date.parse(l.confirmDate)>=7*86400000).map(l=>l.shares))
      const count=round(Math.min(free,sell))
      if(count>0)s.orders.push({j,sell:count,transition})
    }
  }
  if(cohort.includes(mode)){
    const scale={}
    const rows=decisionInputs(tape[i],{day,rows:[],status:'收盘回放'},p)
    for(const r of rows){
      const h=r.holding,e=p.funds[r.fund.code]
      e.armed=h.netProfit>=0 && (h.armed||h.netReturnPct>=rules.armReturnPct)
      e.peakProfit=e.armed?Math.max(h.peakProfit,h.netProfit):0
      e.halfDone=e.armed && h.halfDone
      Object.assign(r,r.confirmedAdvice,{isLiveDecision:true})
    }
    if(mode!=='current'){
      for(const r of rows){
        const code=r.fund.code, e=p.funds[code]
        const candidate=signals[i][codes.indexOf(code)][mode]
        const probe=candidate && r.state==='LOSS' && r.tone==='wait' &&
          age >= (e.nextProbe??0) && r.holding.shares>0
        scale[code]=probe ? .5 : 1
        if(probe){
          r.dcaTier='stable'
          r.tone='add'
        }else if(mode!=='blend' && r.dcaTier){
          r.dcaTier=null
          r.tone='hold'
        }
      }
    }
    allocateDecisions(rows,p,day,mode==='current'?undefined:scale)
    for(const r of rows){
      const j=codes.indexOf(r.fund.code), id=r.fund.episodeId
      const ep=r.holding.episode.id===id?{...r.holding.episode}:{id,buys:0,addDone:false}
      if(r.dcaTier==='strong')ep.addDone=true
      else ep.buys++
      order(j,r.verdict==='buy'?r.allocation.suggestedAmount:0,r.verdict==='sell'?r.sellSharesNow:0,ep,
        scale[r.fund.code]===.5 ? {nextProbe:age+rules.stableCooldownDays}:undefined)
    }
    return
  }
  const w=weights[i-60][mode]
  if(w)assert(w.every(x=>x>=0 && Number.isFinite(x)) && Math.abs(sum(w)-1)<1e-6)
  const transitions = []
  const targets=tape[i].map((f,j)=>{
    const e=p.funds[f.code], a=f.series, [,price,ma,long]=a.at(-1)
    const above=a.slice(-3).every(r=>r[1]>r[2]), sigma=f.volatility.sigma20/100
    const bounce=price/nav[i-3][j]-1, slope=ma>a.at(-6)[2]
    if(mode==='regular')return (10000-s.reserve-s.buys)/5
    if(w)return age%10===0?capital*w[j]-amounts[j]:0
    if(mode==='ma')return age%5===0?(price>ma?capital/5:0)-amounts[j]:0
    if(mode==='defense' || mode==='crowded'){
      const hot=mode==='crowded' && report.volumeHeat?.[day]>=1.6
      e.peak=Math.max(e.peak,price)
      const shock=(hot && bounce<0) || price/e.peak-1 < -Math.max(.06,3*sigma) || bounce < -Math.max(.05,2*sigma)
      if(shock && age>=(e.next??0) && e.stage<2){
        transitions[j] = { stage: e.stage + 1, next: age + 5, peak: price }
        return -amounts[j] * (e.stage === 0 ? .25 : 1/3)
      }
      if(!hot && above && slope && age>=(e.next??0) && bounce<Math.max(.08,3*sigma)){
        const stage = Math.max(0, e.stage - 1)
        transitions[j] = { stage, next: age + 5, peak: price }
        return Math.max(0,capital*(1-.25*stage)/5-amounts[j])
      }
      return 0
    }
    const signals={panic:f.mom20Pct < -8 && bounce>sigma, bottom:price<ma && bounce>0 && price>nav[i-1][j],
      confirm:above && slope, strong:above && slope && ma>long && f.mom20Pct>0}
    return signals[mode] && age%5===0 ? Math.min(500,Math.max(0,capital*.3-amounts[j])):0
  })
  const scale=Math.min(1,cash/Math.max(.01,sum(targets.filter(x=>x>0))))
  targets.forEach((x,j)=>{if(Math.abs(x)>=10)order(j,x*scale,-x/nav[i][j],undefined,transitions[j])})
}
function stats(s){
  return {probes:s.probes??0,name:names[s.mode]??reboundModes[s.mode],value:round(s.value),gain:round(100*(s.value/s.start-1)),dd:round(s.dd),
    loss:round(s.loss),fees:round(s.fees),buys:round(s.buys),turn:round(100*s.turn/s.start),
    usage:round(s.usage/s.age),breakEven:s.breakEven??null,trades:s.trades}
}
function replay(mode,start,lag,stress,measure=false){
  const s=seed(mode,start)
  if(measure && cohort.includes(mode))s.fills=[]
  let timed = 1, exposure = 0
  for (let i = start; i <= end; i++) {
    step(s, i, lag, stress, i < end)
    if (i === end) break
    const fraction = sum(codes.map((code, j) => shares(s.p.funds[code])*nav[i][j])) / s.value
    exposure += fraction
    timed *= 1 + fraction * avg(nav[i+1].map((price, j) => price/nav[i][j] - 1))
  }
  return {...stats(s), ...(s.fills?{horizons:outcomes(s.fills,dates,nav,codes)}:{}), usage:round(100*exposure/(end-start)), timed:round(100*(timed-1))}
}
const variants=[[60,1,0],[60,3,.001],[80,2,0],[100,2,0]]
const controls=variants.map(args=>replay('hold',...args).value)
const rows=[...Object.keys(names),...Object.keys(reboundModes)].map(mode=>{
  const r=replay(mode,60,2,0,true)
  return {...r,stress:variants.map((args,k)=>round(replay(mode,...args).value-controls[k]))}
})
const passive = [1]
for (let i = 61; i <= end; i++) {
  const daily = avg(nav[i].map((price, j) => price / nav[i-1][j]))
  passive.push(passive.at(-1) * daily)
}
for (const row of rows) {
  row.delta = round(row.value - rows[0].value)
  row.matched = constantExposure(passive, row.usage).gain
  row.excess = round(row.gain - row.matched)
  row.exposureEffect = round(row.matched - rows[0].gain)
  row.timing = round(row.timed - row.matched)
  row.selectionNet = round(row.gain - row.timed)
}
// Isolated process, historical runs only. No parameter selection or persistence.
const sensitivity = []
for (const key of ['armReturnPct','safeFloorPct','floorBandHighPct','halfPeakPct','maxSigma',
                   'stableAllocPct','strongAllocPct','dailyCapPct','fundConcCapPct']) {
  const initial = rules[key]
  try {
    for (const factor of [.5, .75, 1.25, 1.5]) {
      rules[key] = initial * factor
      const { gain, dd, trades } = replay('current', 60, 2, 0)
      const rank = 1 + rows.filter(r => r.name !== names.current && r.gain > gain).length
      sensitivity.push({ key, factor, gain, dd, rank, trades })
    }
  } finally {
    rules[key] = initial
  }
}
assert(rows[1].gain===0 && rows[0].trades===0 && rows[2].buys===sum(Object.entries(released).filter(([d])=>+d<end-60).map(([,a])=>a)))
const file=join(process.env.RUNNER_TEMP,'fund-quant-arena.json')
const day=dates[end]
const league=existsSync(file)?JSON.parse(readFileSync(file)) :
  {start:day,accounts:Object.keys(names).map(m=>seed(m,end,true)),log:[],missed:0}
assert.deepEqual(league.accounts.map(s=>s.mode),Object.keys(names))
// Separate inception avoids rewriting or backfilling the original league.
league.rebound ??= {start:day,accounts:cohort.map(mode=>seed(mode,end,true)),log:[],missed:0}
assert.deepEqual(league.rebound.accounts.map(s=>s.mode),cohort)
let advanced=false
for(const group of [league,league.rebound]){
  const last=group.log.at(-1)?.day
  assert(!last || last<=day)
  if(last===day)continue
  advanced=true
  const first=last?dates.indexOf(last)+1:end
  assert(first>=60,'Missing league NAV history')
  for(let i=first;i<=end;i++){
    // Stale plans cannot fill retroactively. Record gaps instead of creating signals.
    const stamp=process.env.GITHUB_ACTIONS && !process.argv[2]
      ? new Date(Date.now()+28800000).toISOString() : report.pulse.generated
    const active=i===end && report.funds.every(f=>f.latest===day) && funds.every(f=>f.forDay+'T15:00'>stamp.slice(0,16))
    for(const s of group.accounts){
      if(s.forDay!==dates[i])s.orders=[]
      step(s,i,2,0,active)
      s.forDay=active?funds[0].forDay:null
    }
    if(!active)group.missed++
    group.log.push({day:dates[i],active,values:group.accounts.map(s=>round(s.value)),orders:group.accounts.map(s=>s.orders)})
  }
}
if(advanced){
  writeFileSync(file,JSON.stringify(league))
  if(process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,'advanced=yes\n')
}
const coverage=dates.slice(60,-1).filter(d=>Number.isFinite(report.volumeHeat?.[d])).length
delete report.volumeHeat
const rebound={version:'rebound-v1',simulationOnly:true,
  events:eventStudy(signals,dates,nav,codes,rules.stableCooldownDays),
  latest:codes.map((code,j)=>({code,...signals[end][j],
    covered:signals.slice(60,end).filter(row=>row[j].linked!==null).length})),
  cooldown:rules.stableCooldownDays,sessions:end-60,forward:{start:league.rebound.start,days:league.rebound.log.length,
    missed:league.rebound.missed,rows:league.rebound.accounts.map(stats)}}
report.review.arena={rebound,sensitivity,coverage,start:dates[60],day,rows,forecasts,breadth:report.breadth??null,
  forward:{start:league.start,days:league.log.length,missed:league.missed,rows:league.accounts.map(stats)}}
delete report.breadth
writeFileSync(path,JSON.stringify(report))
console.table(rows.map(({name,delta,gain,dd,trades,fees})=>({name,delta,gain,dd,trades,fees})))
