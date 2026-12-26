// Exercise the shipped simulator on a private copy, including repeated and missing runs.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { signal, eventStudy } from './rebound.mjs'

const source=JSON.parse(readFileSync(process.argv[2] || 'frontend/public/report.json'))
const dir=mkdtempSync(join(tmpdir(),'contest-'))
const file=join(dir,'report.json'), cache=join(dir,'fund-quant-arena.json')
const run=(count,shock=false,partial=false)=>{
  const report=structuredClone(source)
  report.review ??= {} // Raw local reports precede the audit publication step.
  for(const f of report.funds){
    const length = partial && f === report.funds[0] ? count + 1 : count
    f.forDay=f.series[length][0]
    f.series=f.series.slice(0,length)
    f.latest=f.series.at(-1)[0]
    if(shock)f.series.at(-1)[1]*=1.2
  }
  report.pulse.day=report.funds[0].latest
  report.pulse.generated=report.pulse.day+'T22:30:00+08:00'
  writeFileSync(file,JSON.stringify(report))
  execFileSync(process.execPath,['backend/arena.mjs',file],{env:{...process.env,RUNNER_TEMP:dir,GITHUB_OUTPUT:''}})
  const published = JSON.parse(readFileSync(file))
  assert.deepEqual(published.funds,JSON.parse(JSON.stringify(report.funds)))
  assert.equal(published.review.arena.day,report.funds[1].latest)
  return JSON.parse(readFileSync(cache))
}
const n=Math.min(...source.funds.map(f=>f.series.length))-5
const a=run(n)
// Upgrade the archived pre-experiment ledger without replaying the old accounts.
const { rebound, ...legacy }=a
assert.equal(rebound.accounts.length,5)
writeFileSync(cache,JSON.stringify(legacy))
assert.deepEqual(a,run(n))
assert.deepEqual(a,run(n))
assert.deepEqual(a,run(n,false,true))
assert.deepEqual(a,run(n,true))
// Force a blocked sell during a shock. An unfilled order must not advance the stage.
const account = a.accounts.find(s=>s.mode==='defense')
for (const entry of Object.values(account.p.funds)) {
  entry.stage = 0
  entry.peak = 10000
  entry.next = 0
  for (const lot of entry.lots) lot.confirmDate = '9999-12-31'
}
account.orders = []
writeFileSync(cache,JSON.stringify(a))
const b=run(n+1,true)
assert(Object.values(b.accounts.find(s=>s.mode==='defense').p.funds).every(e=>e.stage===0))
assert.deepEqual(b.log[0],a.log[0])
assert.equal(b.accounts.find(s=>s.mode==='regular').buys,900)
assert.equal(b.accounts.find(s=>s.mode==='cash').value,a.accounts.find(s=>s.mode==='cash').value)
const c=run(n+3)
assert.equal(c.missed,1)
assert.equal(c.log.length,4)
assert(c.log[2].orders.every(arr=>arr.length===0))
assert(c.accounts.every(s=>s.p.cashPool>=0 && s.due.every(d=>d.wait>0)))
const r=JSON.parse(readFileSync(file))
assert.deepEqual(r.portfolio,source.portfolio)
assert(r.review.arena.rows.every(row=>row.stress.length===4 && Number.isFinite(row.gain)))
assert(r.review.arena.forecasts.every(f=>!f.values || f.brier<=f.baseline))
console.log('Verified fixed plans, duplicate NAV, delayed settlement, missing runs and untouched holdings')

assert.equal(r.review.arena.sensitivity.length,36)
for (const row of r.review.arena.rows) {
  assert(Math.abs(row.exposureEffect + row.timing + row.selectionNet -
    (row.gain - r.review.arena.rows[0].gain)) < .03)
}

assert.equal(c.rebound.missed,1)
assert.equal(c.rebound.log.length,4)
assert(c.rebound.log[2].orders.every(arr=>arr.length===0))
assert(c.rebound.accounts.every(s=>s.p.cashPool>=0))
const rb=r.review.arena.rebound
assert(rb.simulationOnly && rb.latest.length===5 && rb.events.length===3)
assert(r.review.arena.rows.filter(x=>x.horizons).length===5)
for(const event of rb.events){
  assert.equal(event.byFund.length,5)
  for(const [k,h] of event.horizons.entries()){
    assert.equal(event.byFund.reduce((n,x)=>n+x.horizons[k].n,0),h.n)
    assert(h.negative<=h.n && h.n<=event.n)
    assert(h.n ? Number.isFinite(h.gain) : h.gain===null)
  }
}
const series=Array.from({length:60},(_,i)=>[i,i<58?100:i===58?60:65])
assert(signal(series,null).dip && !signal(series,null).turn)
series[56][1]=60
assert(signal(series,true).breadthTurn)
assert(!signal(series,null).breadthTurn && !signal(series,false).breadthTurn)
const dates=Array.from({length:67},(_,i)=>new Date(Date.UTC(2026,0,i+1)).toISOString().slice(0,10))
const events=eventStudy(dates.map(()=>[{dip:true}]),dates,dates.map((_,i)=>[i<61?200:100]),['024481'],10)
assert.equal(events[0].n,1)
assert.equal(events[0].horizons[0].gain,-1.5) // Flat after next-day fill, only short redemption fee.
assert.equal(events[0].horizons[1].gain,null)
console.log('Verified rebound isolation, legacy migration, cooldown, missing links, fees and immature fills')
