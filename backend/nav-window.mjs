// NAVs arrive independently after close. Keep holes inside the window detectable.
export function commonWindow(funds) {
  const last = funds.map(f => f.series.at(-1)[0]).sort()[0]
  return funds.map(f => {
    const end = f.series.findIndex(row => row[0] === last)
    if (end < 0) throw Error(f.code + ' missing NAV on ' + last)
    return { ...f, series: f.series.slice(0, end + 1), latest: last,
      forDay: f.series[end + 1]?.[0] ?? f.forDay }
  })
}

// Test clocks simulate a synchronized trading session on an in-memory report.
export function syncFixture(report) {
  report.funds = commonWindow(report.funds)
  report.pulse.funds.forEach((row, i) => { row.latest = report.funds[i].latest })
}
