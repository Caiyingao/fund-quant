"""Offline parity check. No real-time requests, publication, orders or account changes."""
from copy import deepcopy
from datetime import datetime, timedelta
import json
import numpy as np
from ma500 import INDEXES, multiplier, reference, opendate
from intraday import BASKET, FACTORS, FUNDS, TZ, PUBLIC, assess, closing_ticks, local_tail, pack_model

report = json.loads((PUBLIC / "report.json").read_text())
day = "2026-12-24"
previous = "2026-12-23"
now = datetime.fromisoformat(day + "T14:50:00").replace(tzinfo=TZ)
prices = {sym: {previous: 1.0} for sym in BASKET}
ticks = {sym: (now - timedelta(seconds=8), 0.75, 1.0) for sym in BASKET}
ticks["sz300408"] = (now, 1.0, 1.0)
expected = []
for fund, row in zip(report["funds"], report["pulse"]["funds"]):
    fund.update(latest=previous, forDay=day)
    fund["series"][-1][0] = previous
    row.update(latest=previous, history=[], tailMAE=None)
    symbols = FACTORS.get(fund["code"], BASKET)
    hybrid = len(symbols) > 1
    size = len(symbols) + int(hybrid)
    model = dict(symbols=symbols, top10=[("sz300408", 30)] if hybrid else [], top10WeightSum=30,
                 useHybrid=hybrid, beta=np.ones(size) / size, diagnostics=dict(quality="中", band=0.8))
    row.pop("valuationModel", None)
    row["quoteModel"] = json.loads(json.dumps(pack_model(fund, model, prices)))
    expected.append(assess(fund, model, prices, ticks, now, "尾盘")[0]["estMove"])

def run(source, quotes):
    return local_tail(deepcopy(source), lambda: now, lambda symbols: quotes)

mark = deepcopy(report["pulse"]["funds"][0]["quoteModel"])
mark["beta"] = [1.0] + [0.0] * len(BASKET)
report["pulse"]["funds"][0]["valuationModel"] = mark
actual = run(report, ticks)
assert actual["funds"][0]["valuation"]["move"] == 1.0
assert actual["funds"][0]["estMove"] != 1.0
assert [r["code"] for r in actual["funds"]] == list(FUNDS)
assert [r["estMove"] for r in actual["funds"]] == expected
assert all(r["signal"] == "估算有效" for r in actual["funds"])
stale = {s: (now - timedelta(minutes=4), *t[1:]) for s, t in ticks.items()}
assert all(r["signal"] == "暂停" and "valuation" not in r for r in run(report, stale)["funds"])
report["funds"][0]["forDay"] = previous
assert run(report, ticks)["funds"][0]["signal"] == "暂停"
moments = iter([now, now + timedelta(minutes=10)])
try:
    local_tail(report, lambda: next(moments), lambda symbols: ticks)
except ValueError as exc:
    assert "已过尾盘" in str(exc)
else:
    raise AssertionError("Expired local snapshot")
print("Verified independent tail parity, stale data, NAV mismatch and cutoff")

after = now.replace(hour=17)
bars = {s: {previous: 1.0, day: 1.02} for s in ticks}
assert not closing_ticks(bars, ticks, previous, now, after)
closed = closing_ticks(bars, ticks, previous, after, after)
item, live = assess(report["funds"][-1], model, bars, closed, after, "已收盘")
assert item["closeEstimate"] == {"day": day, "move": 2.0}
assert live is None and item["signal"] == "暂停" and item["estMove"] is None and "expires" not in item
assert [multiplier(g) for g in (-31, -30, -20, -10, 10, 20, 21)] == [2, 1.5, 1.2, 1, 1, 0.7, 0.5]
dates = opendate[opendate.index(day)-499:opendate.index(day)+1]
fixtures = {s: {d: 1000 + i for i, d in enumerate(dates)} for s in INDEXES}
fixtures["sh000688"] = {d: 1000 + i + (i % 3) for i, d in enumerate(dates)}
navs = {code: fixtures["sh000688"] for code in ("024481", "020900", "017470")}
sample = reference(day, fixtures, navs)
assert sample["levels"]["sz399006"]["ma"] == 1249.5
assert sample["matches"]["024481"]["symbol"] == "sh000688"
assert sample["matches"]["020900"]["symbol"] == "csi931160"
assert sample["matches"]["017470"]["symbol"] == "sh000685"
assert sample["matches"]["017470"]["tracked"] and not sample["matches"]["024481"]["tracked"]
assert set(sample["matches"]["024481"]["correlations"]) == {60, 120, 240}
assert reference(day, fixtures, navs, dual=True)["matches"]["017470"]["symbol"] == "sz399006"
short = dict(navs["024481"])
del short[dates[-200]]
assert set(reference(day, fixtures, {"024481": short})["matches"]["024481"]["correlations"]) == {60, 120}
del short[dates[-121]]
assert not reference(day, fixtures, {"024481": short})["matches"]
fixtures["sz399006"]["2099-01-01"] = 999999
assert reference(day, fixtures, navs) == sample
del fixtures["csi931160"][dates[0]]
partial = reference(day, fixtures, navs)
assert partial["missing"] == ["通信设备"] and set(partial["matches"]) == {"017470"}
assert reference(day, {}, navs) is None
print("Verified close-only marks, MA500 thresholds, required history and no look-ahead")

# One delayed full-batch retry; never splice valid symbols from different attempts.
from intraday import sample_quotes
from report import confirmed_records
from tempfile import TemporaryDirectory
from pathlib import Path

early = now.replace(minute=45, second=15)
test_models = {"a": {"symbols": ["A"], "useHybrid": False},
               "b": {"symbols": ["B"], "useHybrid": False}}
fresh_tick = (early, 1, 1)
prior_tick = (early - timedelta(seconds=16), 1, 1)
def check_retry(first, second, limited=False, at=early):
    samples = iter([(first, limited), (second, False)])
    return sample_quotes(["A","B"], test_models, lambda _: next(samples), lambda: at, lambda _: None)

valid_batch = {"A": fresh_tick, "B": fresh_tick}
assert check_retry({"A": prior_tick}, valid_batch) == (valid_batch, early, 2)
assert check_retry({"A": fresh_tick}, {"B": fresh_tick})[0] == {"A": fresh_tick}
assert check_retry({"A": prior_tick}, valid_batch, True)[2] == 1
assert check_retry(valid_batch, {})[2] == 1
assert check_retry({}, valid_batch, at=now)[2] == 1
assert not assess(report["funds"][-1], model, prices, dict.fromkeys(ticks, prior_tick), early, "尾盘")[1]

# A stale or mismatched local NAV cache must never authorize a fallback.
def unavailable(_):
    raise ValueError("offline")
with TemporaryDirectory() as tmp:
    cache = Path(tmp)
    rows = [[d, 1, 1] for d in dates[-81:-1]]
    assert not confirmed_records(cache, now, lambda _: (rows, rows))[1]
    assert confirmed_records(cache, now, unavailable)[1] == list(FUNDS)
    for t in (now + timedelta(days=1), now):
        if t == now:
            (cache / "024481.json").write_text((cache / "017470.json").read_text())
        try:
            confirmed_records(cache, t, unavailable)
        except ValueError:
            pass
        else:
            raise AssertionError("reused stale or wrong-fund NAV")
print("Verified timestamp rejection, rate limit, no mixed batches and NAV cache isolation")

from intraday import tail_wait
for hr, minute in [(13, 55), (14, 4), (14, 44), (14, 45)]:
    start = now.replace(hour=hr, minute=minute)
    assert start + timedelta(seconds=tail_wait(start, "17 0 * * 1-5")) == now.replace(minute=45, second=15)
    assert not tail_wait(start, "")
for hr, minute in [(13, 54), (14, 46), (15, 0)]:
    assert not tail_wait(now.replace(hour=hr, minute=minute), "7,20 6 * * 1-5")
assert not tail_wait(now.replace(day=26, minute=20), "7,20 6 * * 1-5")

# The most liquid by volume is not necessarily the open-interest leader.
from unittest.mock import patch
from challenges import cffex_dominant_close
from source_health import update
from tempfile import TemporaryDirectory
from pathlib import Path

with patch('challenges.requests.get') as get:
    get.return_value.content = ('合约代码,今收盘,今结算,持仓量,成交量\n'
                                'IF2701,3900,3999,40,200\nIF2703,3850,3900,90,30\n'
                                'IM2701,8000,8001,1000,999\nIF2706,nan,3880,1000,999').encode('gb18030')
    meta = {}
    assert cffex_dominant_close('2026-12-25',details=meta) == (3850, 'IF2703')
    assert meta['near'] == 'IF2701'
    get.return_value.content = b'<html>unavailable</html>'
    assert cffex_dominant_close('2026-12-25') is None
with TemporaryDirectory() as folder:
    cache = Path(folder)/'sources.json'
    from contextlib import redirect_stdout
    import io
    for _ in range(3):
        with redirect_stdout(io.StringIO()):
            status = update(cache, {'fixture':(None,'失败')},day)
    assert not status[0]['alert'] and status[0]['failures']==1
    for period in ('2026-12-25','2026-12-28'):
        with redirect_stdout(io.StringIO()):
            status = update(cache, {'fixture':(None,'失败')},period)
    assert status[0]['alert'] and status[0]['failures']==3
    assert update(cache, {'fixture':(day,'成功')},day)[0]['failures'] == 0

    from source_health import market_observations
    mixed = market_observations({'test':{'a':day,'b':previous},'test翻页':{'a':previous}},day)
    assert mixed['test'] == (previous, '覆盖不足') and mixed['test翻页'][1] == '成功'
    assert market_observations({'test':{'a':day,'b':None}},day)['test'][1] == '覆盖不足'
    assert market_observations({'test':{}},day) == {}
    update(cache, {'fixture':(None,'失败')},day)
    cached = update(cache, {'fixture':(day,'已缓存')},day)[0]
    assert cached['failures'] == 1 and cached['success'] == day
print('Verified partial feed failures, unrequested fallbacks, historical pages and cache isolation')

from source_health import hk_session, margin_observation
from intraday import quote_backup, east_quotes
from challenges import margin_balance
import requests

assert hk_session('2026-12-26') == '2026-12-24'
assert hk_session('2027-02-09') == '2027-02-05'
assert hk_session('2026-12-28') == '2026-12-28'
owners = {'hk00700':['016874']}
mix={'hk00700':day, 'sh515880':'2026-12-25'}
assert market_observations({'q':mix},'2026-12-25',owners=owners)['q'][1]=='成功'
hk={'q':{'hk00700':day}}
assert market_observations(hk,day,owners=owners)['q'][1]=='半日市'
assert market_observations(hk,'2026-12-25',owners=owners)['q'][1]=='休市'
bad=market_observations(hk,'2026-12-28',owners=owners)['q']
assert bad[1]=='覆盖不足' and bad[2]['affected']==['016874']
assert market_observations({'q':{'hk00700':None}},'2026-12-25',owners=owners)['q'][1]=='失败'
assert 'hk00700' in closing_ticks({'hk00700':{previous:1,day:1.02}}, {}, previous,now,now)
assert not closing_ticks({'hk00700':{day:1,'2026-12-25':1.02}}, {},day,after.replace(day=25),after.replace(day=25))
pending = {'pendingMargin':True,'marginLatest':day}
for t,state in [('2026-12-26T22:00','待披露'),('2026-12-28T09:29','待披露'),('2026-12-28T09:30','失败')]:
    assert margin_observation('2026-12-25',datetime.fromisoformat(t),opendate,None,pending)[1]==state
assert margin_observation('2026-12-25',now,opendate,None,{})[1]=='失败'

with patch('challenges.margin_json') as feed, patch('challenges.exchange_balance') as official:
    official.side_effect=lambda m,d: {'001':10307.24,'007':11466.02203595}[m]
    feed.side_effect=requests.Timeout()
    detail={}
    assert margin_balance(day,detail)==21773.3 and detail['marginSource']=='沪深交易所'
    feed.side_effect=None
    feed.return_value={'result':{'data':[dict(DIM_DATE=day,SCDM='001',RZYE=1030724887412),
                                         dict(DIM_DATE=day,SCDM='007',RZYE=1146602203595)]}}
    assert margin_balance(day,detail)==21773.3 and not detail.get('marginConflict')
    official.side_effect=lambda m,d: 1
    assert margin_balance(day,detail) is None and detail['marginConflict']
    official.side_effect=lambda m,d: None
    assert margin_balance(day,{})==21773.3
with patch('intraday.requests.get') as request:
    request.return_value.json.return_value={'data':{'diff':[dict(f13=1,f12='515880',f124=int(early.timestamp()),f2=1,f18=1,f3=0)]}}
    assert east_quotes(['sh515880'])['sh515880']==(early,0,1)
assert quote_backup({},test_models,early,lambda _:valid_batch,lambda:early)[0]==valid_batch
assert quote_backup({'A':fresh_tick},test_models,early,lambda _:{'B':fresh_tick},lambda:early)[0]=={'A':fresh_tick}
assert not quote_backup({},test_models,early,lambda _:valid_batch,lambda:early,{'A':2,'B':2})[0]
assert not quote_backup({},test_models,early,lambda _:{'A':prior_tick},lambda:early)[0]
print('Verified exchange calendars, due periods, source conflicts, complete-batch fallback and timestamp isolation')
from intraday import history
def old_bars(symbol, client, limit, vol):
    vol[symbol]={previous:1}
    return {previous:100}
def new_bars(symbol, client, limit, vol):
    vol[symbol]={day:2}
    return {day:101}
with patch('intraday._history_qq_proxy',old_bars), patch('intraday._history_tencent',new_bars):
    vol={}
    assert history('sh515880',volumes=vol,expected=day)=={day:101} and vol['sh515880']=={day:2}
    assert history('hk00700',volumes=vol,expected=previous)=={previous:100}
print('Verified delayed daily bars retry with same-source volume')
with TemporaryDirectory() as folder:
    cache=Path(folder)/'health.json'
    cache.write_text(json.dumps({'沪深融资':dict(checked='2026-12-26', failures=6)}))
    for hour,status,count in [('2026-12-26T12:00','待披露',0),('2026-12-28T09:31','失败',1),('2026-12-28T10:00','失败',1)]:
        obs = margin_observation('2026-12-25',datetime.fromisoformat(hour),opendate,None,pending)
        row = update(cache,{'沪深融资':obs},hour[:10])[0]
        assert row['status']==status and row['failures']==count
