"""Research only. Rows are aligned closes, columns are the five approved funds."""
import csv
import io
import itertools
import json
import math
import re
import sys
import numpy as np
import requests

CFFEX_HEADERS = {'User-Agent': 'Mozilla/5.0'}

GRID = np.array([w for w in itertools.product(range(5), repeat=5) if sum(w) == 10]) / 10


def weights(r):
    cov = np.cov(r.T)
    c = .7 * cov + .3 * np.diag(np.diag(cov)) + np.eye(5)*1e-10
    vol = np.sqrt(c.diagonal())
    corr = c / np.outer(vol, vol)
    clusters = [[i] for i in range(5)]
    while len(clusters) > 1:
        a, b = max(itertools.combinations(clusters, 2), key=lambda pair:
                   corr[np.ix_(*pair)].max())
        clusters.remove(a)
        clusters.remove(b)
        clusters.append(a+b)
    hrp = np.ones(5)

    def variance(ids):
        w = vol[ids]**-2
        w /= w.sum()
        return w @ c[np.ix_(ids, ids)] @ w

    def split(ids):
        if len(ids) <= 1:
            return
        a, b = ids[:len(ids)//2], ids[len(ids)//2:]
        frac = variance(b)/(variance(a)+variance(b))
        hrp[a] *= frac
        hrp[b] *= 1-frac
        split(a)
        split(b)
    split(clusters[0])
    rp = 1/vol
    for _ in range(40):
        rp /= rp.sum()
        rp = .5*(rp + (rp@c@rp)/5/np.maximum(c@rp, 1e-10))
    rp /= rp.sum()
    prior = 3*c@np.full(5, .2)
    post = prior + c@np.linalg.solve(c+4*np.diag(vol**2), r[-20:].mean(0)-prior)
    paths = r @ GRID.T
    tail = np.partition(paths, 2, axis=0)[:3].mean(0)
    worst = paths.reshape(3, 20, -1).mean(1).min(0)
    return dict(hrp=hrp.tolist(), parity=rp.tolist(),
                bl=GRID[np.argmax(GRID@post-1.5*((GRID@c)*GRID).sum(1))].tolist(),
                cvar=GRID[np.argmax(tail)].tolist(),
                robust=GRID[np.argmax(worst+.25*tail)].tolist())


def forecast(nav, h, downside=False):
    # Label starts at next NAV, not today's known close. Mature labels only.
    x = []
    for i in range(20, len(nav)):
        p = nav[i-20:i+1]
        x.append(np.stack([np.ones(5), (p[-1]/p[-6]-1)*10,
                           (p[-1]/p[0]-1)*5, (p[1:]/p[:-1]-1).std(0)*25], axis=1))
    x = np.array(x)
    ret = nav[21+h:]/nav[21:-h]-1
    y = (ret < -.05 if downside else ret > 0).astype(float)
    errors, base = [], []
    current = None
    for i in range(61+h, len(x)):
        n = i-h
        features, labels = x[:n].reshape(-1, 4), y[:n].ravel()
        beta = np.zeros(4)
        penalty = np.diag([.1, 8, 8, 8])
        for _ in range(7):
            prob = 1/(1+np.exp(np.clip(-features@beta, -30, 30)))
            beta += np.linalg.solve((features.T*(prob*(1-prob)))@features + penalty,
                                    features.T@(labels-prob)-penalty@beta)
        current = 1/(1+np.exp(np.clip(-x[i]@beta, -30, 30)))
        if i < len(y):
            errors.append((current-y[i])**2)
            base.append((labels.mean()-y[i])**2)
    if not errors:
        return dict(days=0, values=None)
    # Five correlated funds count as ONE date. Require independent horizon blocks too.
    blocks = len(errors) // h
    # Compare the same non-overlapping dates against the unconditional baseline.
    ok = (len(errors) >= 60 and blocks >= 8 and np.mean(errors) < np.mean(base)
          and np.mean(errors[h-1::h]) < np.mean(base[h-1::h]))
    return dict(days=len(errors), blocks=blocks, brier=round(float(np.mean(errors)), 4),
                baseline=round(float(np.mean(base)), 4),
                values=(current*100).round(1).tolist() if ok else None,
                median=(np.median(ret, axis=0)*100).round(2).tolist() if ok else None)


def cffex_dominant_close(day, product='IF', timeout=6, details=None):
    """Fetch CFFEX post-close daily CSV and return (close, contract) of the dominant contract by open interest."""
    ymd = day.replace('-', '')
    if not re.fullmatch(r'\d{8}', ymd):
        return None
    url = f'http://www.cffex.com.cn/sj/hqsj/rtj/{ymd[:6]}/{ymd[6:]}/{ymd}_1.csv'
    response = requests.get(url, headers=CFFEX_HEADERS, timeout=timeout)
    response.raise_for_status()
    text = response.content.decode('gb18030', errors='ignore').lstrip('\ufeff')
    if '合约代码' not in text[:200]:
        return None
    closes = {}
    best = None  # (open_interest, volume, close, contract)
    for raw_row in csv.DictReader(io.StringIO(text)):
        row = {k.strip(): v for k, v in raw_row.items() if k}
        code = (row.get('合约代码') or '').strip()
        if not re.fullmatch(rf'{product}\d{{4}}', code):
            continue
        try:
            close = float((row.get('今收盘') or '').strip())
            oi = float(row['持仓量'])
            vol = float((row.get('成交量') or '0').strip() or 0)
        except (KeyError, TypeError, ValueError):
            continue
        if math.isfinite(close) and close > 0:
            closes[code] = close
        if (math.isfinite(close) and close > 0 and math.isfinite(oi) and oi >= 0
                and math.isfinite(vol) and vol >= 0
                and (best is None or (oi, vol) > (best[0], best[1]))):
            best = (oi, vol, close, code)
    if best and details is not None:
        near = min(closes)
        details.update(contract=best[3], close=best[2], near=near, nearClose=closes[near])
    return (best[2], best[3]) if best else None


def margin_json(url, params, referer):
    import time
    for attempt in range(2):
        try:
            response = requests.get(url, params=params, headers={**CFFEX_HEADERS, 'Referer':referer}, timeout=4)
            response.raise_for_status()
            return response.json()
        except requests.RequestException as exc:
            if attempt or (exc.response is not None and exc.response.status_code not in (429, 502, 503, 504)):
                raise
            time.sleep(1)


def exchange_balance(market, day):
    if market == '007':
        ymd = day.replace('-', '')
        data = margin_json('https://query.sse.com.cn/marketdata/tradedata/queryMargin.do',
                           dict(isPagination='false',beginDate=ymd,endDate=ymd,tabType=''),
                           'https://www.sse.com.cn/')
        rows = data['pageHelp']['data']
        # SSE sometimes returns yesterday's totals with zero turnover before publication.
        if len(rows) == 1 and rows[0]['opDate'] == ymd and not rows[0].get('stockCode') and float(rows[0]['rzmre']) > 0:
            return float(rows[0]['rzye']) / 1e8
    else:
        data = margin_json('https://www.szse.cn/api/report/ShowReport/data',
                           dict(SHOWTYPE='JSON', CATALOGID='1837_xxpl', TABKEY='tab1', txtDate=day),
                           'https://www.szse.cn/')[0]
        if data['metadata']['subname'] == day and len(data['data']) == 1:
            return float(str(data['data'][0]['jrrzye']).replace(',', ''))  # 亿元, 2 decimals
    return None


def margin_balance(day, info):
    from concurrent.futures import ThreadPoolExecutor
    markets = ('007','001')
    balances, official = {}, {}
    errors = (requests.RequestException, KeyError, IndexError, TypeError, ValueError)
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = {m:pool.submit(exchange_balance, m, day) for m in markets}
        try:
            data = margin_json('https://datacenter-web.eastmoney.com/api/data/v1/get',
                               dict(reportName='RPTA_WEB_RZRQ_LSSH', columns='ALL', pageSize=40,
                                    sortColumns='DIM_DATE', sortTypes=-1), 'https://data.eastmoney.com/')['result']['data']
            balances = {r['SCDM']:float(r['RZYE'])/1e8 for r in data if r['DIM_DATE'][:10]==day and r['SCDM'] in markets}
            complete = [d for d in {r['DIM_DATE'][:10] for r in data} if d <= day and
                        set(markets) <= {r['SCDM'] for r in data if r['DIM_DATE'][:10]==d and float(r['RZYE'])>0}]
            if complete:
                info['marginLatest'] = max(complete)
                info['pendingMargin'] = max(complete)<day
        except errors:
            balances = {}
        for m,job in jobs.items():
            try:
                v = job.result()
                if v is not None and 0 < v < 1e6:
                    official[m] = v
            except errors:
                continue
    balances = {m:v for m,v in balances.items() if 0 < v < 1e6}
    if any(abs(balances[m]-official[m]) >= (.01 if m == '001' else .0000001) for m in balances.keys() & official.keys()):
        info['marginConflict'] = True
        return None
    if len(balances)==2:
        info['marginSource'] = '东财与沪深交易所' if len(official)==2 else '东财'
        return round(sum(balances.values()),1)
    if len(official)==2:
        info.update(marginSource='沪深交易所', marginLatest=day, pendingMargin=False)
        return round(sum(official.values()),1)
    return None


def external(day, spot, details=None):
    margin = margin_balance(day, details if details is not None else {})
    basis = None
    if spot and spot > 0:
        try:
            dominant = cffex_dominant_close(day, 'IF', timeout=6, details=details)
            if dominant and 0.8 < dominant[0] / spot < 1.2:
                basis = round(100 * (dominant[0] / spot - 1), 2)
                if details is not None:
                    details['nearBasis'] = round(100 * (details['nearClose'] / spot - 1), 2)
        except (requests.RequestException, csv.Error, KeyError, IndexError, TypeError, ValueError):
            pass
    return margin, basis


def breadth(day, quarters, prices, volumes):
    stocks = set()
    for qs in quarters.values():
        eligible = [q for q in qs if q.get('disclosedAfter', '9999') <= day]
        if eligible:
            stocks.update(s for s, _ in max(eligible, key=lambda q:q['disclosedAfter'])['holdings']
                          if s.startswith(('sh', 'sz')))
    changes, volume, above, lows, limit = [], [], [], [], []
    calendar = sorted(d for d in prices.get('sh510300', {}) if d <= day)[-21:]
    if len(calendar) != 21 or calendar[-1] != day:
        return None
    for s in sorted(stocks):
        p = np.array([prices.get(s, {}).get(d, 0) for d in calendar])
        if not np.all(np.isfinite(p) & (p > 0)):
            continue
        move = p[-1]/p[-2]-1
        changes.append(move)
        limit.append(move <= (-.196 if s[2:4] in ('30','68') else -.0975))
        above.append(p[-1] > p[-20:].mean())
        lows.append(p[-1] < p[:-1].min())
        v = np.array([volumes.get(s, {}).get(d, 0) for d in calendar])
        if np.all(np.isfinite(v) & (v > 0)):
            volume.append(v[-1]/v[:-1].mean())
    if len(changes) < 10:
        return None
    return dict(day=day, n=len(changes), rising=round(100*np.mean(np.array(changes)>0), 1),
                lows=int(sum(lows)), limit=int(sum(limit)), above=round(100*np.mean(above), 1),
                dispersion=round(100*np.std(changes), 2), margin=None, basis=None,
                volume=round(float(np.median(volume)), 2) if len(volume)>=10 else None)


if __name__ == '__main__':
    nav = np.array(json.load(sys.stdin))
    returns = nav[1:]/nav[:-1]-1
    json.dump(dict(weights=[weights(returns[i-60:i]) for i in range(60, len(nav))],
                   forecasts=[forecast(nav, 5), forecast(nav, 20), forecast(nav, 20, True)]),
              sys.stdout, allow_nan=False)
