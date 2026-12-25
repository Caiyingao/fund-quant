"""Dedicated macOS reader. No token, no remote write, no trade submission."""
import json
import os
import plistlib
import shutil
import subprocess
import sys
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo
import requests

HOME = Path.home() / 'Library/Application Support/FundQuant'
LABEL = 'io.github.caiyingao.fund-quant'
PLIST = Path.home() / 'Library/LaunchAgents' / (LABEL+'.plist')
SLOTS = ('14:35','14:43','14:45','14:47','14:49','22:45')
TZ = ZoneInfo('Asia/Shanghai')


def install():
    if datetime.now().astimezone().utcoffset() != timedelta(hours=8):
        raise SystemExit('需要北京时间系统时区')
    HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    PLIST.parent.mkdir(exist_ok=True)
    for name in ('mac_sampler','intraday','ma500','models','risk','report','challenges','source_health'):
        shutil.copyfile(Path(__file__).with_name(name+'.py'), HOME/(name+'.py'))
    python = HOME/'env/bin/python'
    subprocess.run(['uv','venv','--allow-existing','--python',sys.executable,str(HOME/'env')],check=True)
    subprocess.run(['uv','pip','install','--python',str(python),'-r',str(Path(__file__).with_name('requirements.txt'))],check=True)
    config = dict(Label=LABEL, ProgramArguments=[str(python),'-B',str(HOME/'mac_sampler.py')],
                  WorkingDirectory=str(HOME), StartCalendarInterval=[
                      dict(Weekday=w, Hour=int(t[:2]), Minute=int(t[3:])) for w in range(1,6) for t in SLOTS],
                  StandardOutPath=str(HOME/'health.log'),StandardErrorPath=str(HOME/'errors.log'))
    domain = f'gui/{os.getuid()}'
    if PLIST.exists():
        subprocess.run(['launchctl','bootout',domain+'/'+LABEL],check=False)
    PLIST.write_bytes(plistlib.dumps(config))
    subprocess.run(['launchctl','bootstrap',domain,str(PLIST)],check=True)
    subprocess.run(['launchctl','kickstart',domain+'/'+LABEL],check=True)


def sample():
    from intraday import local_tail, FUNDS, opendate
    from source_health import update
    now = datetime.now(TZ)
    day, slot = now.date().isoformat(), now.strftime('%H:%M')
    if day not in opendate:
        print(day, '休市')
        return
    def record(name, success, latest=None):
        update(HOME/'source-health.json', {'Mac '+name:(latest, '成功' if success else '失败')}, day)

    def get(url):
        for attempt in range(2):
            try:
                response = requests.get(url, params={'t':int(now.timestamp())}, timeout=(4, 7 + 5*attempt))
                response.raise_for_status()
                return response.json()
            except (requests.Timeout, requests.ConnectionError):
                if attempt:
                    raise
                print('网络超时，重试一次', flush=True)
    print(day, slot, flush=True)
    if slot == '14:43':
        try:
            runs = get('https://api.github.com/repos/Caiyingao/fund-quant/actions/workflows/publish.yml/runs?per_page=1')
            latest = runs['workflow_runs'][0]
            record('Actions', True, latest['created_at'][:10])
            print(latest['created_at'], latest['status'], latest['conclusion'])
        except (requests.RequestException, ValueError, KeyError, IndexError):
            record('Actions', False)
            print('GitHub 状态不可用')
    fixture = HOME/'base.json'
    try:
        report = get('https://caiyingao.github.io/fund-quant/report.json')
        if [f['code'] for f in report['funds']] != list(FUNDS) or report['pulse']['base'] != report['generated']:
            raise ValueError('报告不匹配')
        record('Pages', True, report['generated'][:10])
        temp = HOME/'base.tmp'
        temp.write_text(json.dumps(report))
        temp.replace(fixture)
    except (requests.RequestException, KeyError, ValueError):
        record('Pages', False)
        if not fixture.exists() or not '14:45' <= slot < '15:00':
            raise
        report = json.loads(fixture.read_text())
        print('使用本机基准')
    print('基准', report['generated'], [f['latest'] for f in report['funds']], flush=True)
    if '14:45' <= slot < '15:00':
        pulse = local_tail(report)
        valid = [r for r in pulse['funds'] if r.get('signal') == '估算有效' and r.get('tone') == 'hold'
                 and r.get('quality') in ('中', '较高') and (r.get('band') or 0) > 0
                 and r.get('asOf') and (r.get('expires') or '') > pulse['generated']
                 and day+'T14:45' <= r['asOf'] <= pulse['generated'] and r.get('estMove') is not None
                 and (datetime.fromisoformat(pulse['generated'])-datetime.fromisoformat(r['asOf'])).total_seconds() <= 180]
        record('腾讯尾盘五基', len(valid)==5, day if valid else None)
        print('有效报价', len(valid))
        if len(valid)==5:
            tmp = HOME/'tail.tmp'
            tmp.write_text(json.dumps(pulse,allow_nan=False))
            tmp.replace(HOME/'tail.json')
            tmp = HOME/(day+'-'+slot.replace(':','')+'.json')
            if not tmp.exists():
                tmp.write_text(json.dumps(pulse,allow_nan=False))
    elif slot >= '22:45':
        for path in HOME.glob(day+'-14??.json'):
            pulse = json.loads(path.read_text())
            for f,r in zip(report['funds'],pulse['funds']):
                if f['latest']==day and r.get('estMove') is not None:
                    print(path.stem,f['code'],'估算减正式涨幅',round(r['estMove']-f['change'],3))
                else:
                    print(path.stem,f['code'],'等待净值')


if __name__ == '__main__':
    os.umask(0o077)
    install() if sys.argv[1:] == ['--install'] else sample()
