"""Track feed observations separately from quotes eligible for trading."""
import json
from pathlib import Path


def update(path: Path | None, observations, day):
    history = json.loads(path.read_text()) if path and path.exists() else {}
    for name, (date, status) in observations.items():
        previous = history.get(name, {})
        failures = previous.get('failures', 0)
        if status == '成功':
            failures = 0
        elif status == '失败':
            failures += 1
        history[name] = dict(name=name, latest=date or previous.get('latest'),
                             success=day if status == '成功' else previous.get('success'),
                             status=status, failures=failures, alert=failures >= 3)
        if failures >= 3 and status == '失败':
            print(f'::warning::{name} 连续 {failures} 次获取失败')
    if path:
        tmp = path.with_suffix('.tmp')
        tmp.write_text(json.dumps(history, ensure_ascii=False, allow_nan=False))
        tmp.replace(path)
    return list(history.values())
