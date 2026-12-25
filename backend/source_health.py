"""Track feed observations separately from quotes eligible for trading."""
import json
from pathlib import Path


def update(path: Path | None, observations, day):
    history = json.loads(path.read_text()) if path and path.exists() else {}
    for name in ('季度持仓', '天天基金'):
        if any(key.startswith(name+' ') for key in observations):
            history.pop(name, None)
    for name, (date, status) in observations.items():
        previous = history.get(name, {})
        failures = previous.get('failures', 0)
        if status == '成功':
            failures = 0
        elif status in ('失败','覆盖不足'):
            failures += 1
        history[name] = dict(name=name, checked=day, latest=date or previous.get('latest'),
                             success=day if status == '成功' else previous.get('success'),
                             status=status, failures=failures, alert=failures >= 3)
        if failures >= 3 and status in ('失败','覆盖不足'):
            print(f'::warning::{name} 连续 {failures} 次异常（{status}）')
    if path:
        tmp = path.with_suffix('.tmp')
        tmp.write_text(json.dumps(history, ensure_ascii=False, allow_nan=False))
        tmp.replace(path)
    return list(history.values())


def market_observations(feeds, expected):
    labels = {'_history_qq_proxy':'腾讯代理', '_history_tencent':'腾讯日线', '_history_eastmoney':'东财日线'}
    result = {}
    for source, symbols in feeds.items():
        if not symbols:
            continue
        dates = [d for d in symbols.values() if d]
        # An old historical page is intentional. All current symbols must be timely.
        complete = len(dates) == len(symbols) and (source.endswith('翻页') or min(dates) >= expected)
        status = '成功' if complete else ('覆盖不足' if dates else '失败')
        result[labels.get(source, source)] = (min(dates, default=None), status)
    return result
