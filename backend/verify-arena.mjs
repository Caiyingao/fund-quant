// Exercise the shipped simulator on a private copy, including repeated and missing runs.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

const source=JSON.parse(readFileSync(process.argv[2] || 'frontend/public/report.json'))
const dir=mkdtempSync(join(tmpdir(),'contest-'))
const file=join(dir,'report.json'), cache=join(dir,'fund-quant-arena.json')
const run=(count,shock=false,partial=false)=>{
  const report=structuredClone(source)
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
  assert.deepEqual(published.funds,report.funds)
  assert.equal(published.review.arena.day,report.funds[1].latest)
  return JSON.parse(readFileSync(cache))
}
const n=Math.min(...source.funds.map(f=>f.series.length))-5
const a=run(n)
assert.deepEqual(a,run(n))
assert.deepEqual(a,run(n,false,true))
assert.deepEqual(a,run(n,true))
const b=run(n+1,true)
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
