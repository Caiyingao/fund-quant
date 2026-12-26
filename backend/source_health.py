"""Feed observations are independent of eligibility to trade."""
import json
from datetime import date, timedelta
from pathlib import Path

# HKEX CT/075/25 and CT/077/26. Unknown years are never assumed to be holidays.
HK_HOLIDAYS = {
    2026: set('01-01 02-17 02-18 02-19 04-03 04-06 04-07 05-01 05-25 06-19 07-01 10-01 10-19 12-25'.split()),
    2027: set('01-01 02-08 02-09 03-26 03-29 04-05 05-13 06-09 07-01 09-16 10-01 10-08 12-27'.split()),
}
HK_HALF = {'2026-02-16','2026-12-24','2026-12-31','2027-02-05','2027-12-24','2027-12-31'}


def hk_session(day):
    d = date.fromisoformat(day)
    while d.weekday() >= 5 or d.isoformat()[5:] in HK_HOLIDAYS.get(d.year, ()):
        d -= timedelta(days=1)
    return d.isoformat()


def update(path: Path | None, observations, day):
    history = json.loads(path.read_text()) if path and path.exists() else {}
    for name in ('季度持仓', '天天基金'):
        if any(key.startswith(name+' ') for key in observations):
            history.pop(name, None)
    for name, observation in observations.items():
        latest, status, *extra = observation
        meta = extra[0] if extra else {}
        period = meta.get('period', day)
        previous = history.get(name, {})
        # Old counters measured runs, not independent due periods.
        failures = previous.get('failures', 0) if 'failedPeriod' in previous else min(1, previous.get('failures', 0))
        failed = previous.get('failedPeriod', period if previous.get('checked') == day else None)
        bad = status in ('失败', '覆盖不足', '数据冲突', '日历待更新')
        if status in ('成功', '备用已核验', '休市', '半日市'):
            failures, failed = 0, None
        elif status == '待披露' and failed == period:
            # Discard a premature failure for this same date, including legacy runs.
            failures, failed = max(0, failures - 1), None
        elif bad and failed != period:
            failures, failed = failures + 1, period
        alert = bad and (failures >= 3 or status in ('数据冲突','日历待更新'))
        history[name] = dict(name=name, checked=day, latest=latest or previous.get('latest'),
                             success=day if status in ('成功','备用已核验') else previous.get('success'),
                             status=status, failures=failures, failedPeriod=failed, alert=alert, **meta)
        if alert:
            print(f'::warning::{name} 连续 {failures} 个更新周期异常（{status}）')
    if path:
        tmp = path.with_suffix('.tmp')
        tmp.write_text(json.dumps(history, ensure_ascii=False, allow_nan=False))
        tmp.replace(path)
    return list(history.values())


def market_observations(feeds, expected, *, hk_day=None, owners=None, slot='', recovered=()):
    labels = {'_history_qq_proxy':'腾讯代理', '_history_tencent':'腾讯日线', '_history_eastmoney':'东财日线'}
    result = {}
    for source, symbols in feeds.items():
        if not symbols:
            continue
        dates = [d for d in symbols.values() if d]
        hk = hk_session(hk_day or expected)
        missing = [s for s,d in symbols.items() if not d or (not source.endswith('翻页')
                   and d < (hk if s.startswith('hk') else expected))]
        status = '成功' if not missing else ('覆盖不足' if dates else '失败')
        value = (min(dates, default=None), status)
        if owners is not None:
            only_hk = all(s.startswith('hk') for s in symbols)
            if any(s.startswith('hk') for s in symbols) and int((hk_day or expected)[:4]) not in HK_HOLIDAYS:
                status = '日历待更新'
            elif only_hk and not missing:
                if hk < (hk_day or expected):
                    status = '休市'
                elif hk in HK_HALF:
                    status = '半日市'
            period = hk if only_hk else expected
            if not (only_hk and (hk < (hk_day or expected) or hk in HK_HALF)):
                period += slot
            unresolved = sorted(set(missing).difference(recovered))
            meta = dict(period=period, covered=len(symbols)-len(missing), total=len(symbols),
                        missing=sorted(missing), recovered=sorted(set(missing).intersection(recovered)),
                        affected=sorted({code for s in unresolved for code in owners.get(s, [])}))
            value = (value[0], status, meta)
        result[labels.get(source, source)] = value
    return result


def margin_observation(last, now, trading_days, value, info):
    next_day = next((d for d in trading_days if d > last), None)
    meta = dict(period=last, via=info.get('marginSource'), due=next_day)
    if value is not None:
        return last, '备用已核验' if meta['via'] == '沪深交易所' else '成功', meta
    if info.get('marginConflict'):
        return None, '数据冲突', meta
    waiting = next_day and now.strftime('%Y-%m-%dT%H:%M') < next_day+'T09:30'
    status = '待披露' if waiting and info.get('pendingMargin') else '失败'
    return info.get('marginLatest'), status, meta
