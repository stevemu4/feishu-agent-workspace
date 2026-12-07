#!/usr/bin/env python3
"""Fixed, read-only website snapshot. No arguments, arbitrary URLs or raw records."""
import concurrent.futures
import datetime as dt
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import urllib.request
from pathlib import Path

TOKEN_FILE = '/etc/agent-console/auspex-monitor-token'
WORKSHOP_DB = '/var/lib/linlee-workshop/accounts.sqlite'
MAX_HTTP = 1024 * 1024


def timestamp(value):
    try:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return dt.datetime.fromtimestamp(value / 1000, dt.timezone.utc).isoformat()
        if isinstance(value, str) and len(value) <= 40:
            return dt.datetime.fromisoformat(value.replace('Z', '+00:00')).isoformat()
    except (ValueError, OverflowError, OSError):
        pass
    return None


def number(value):
    return value if type(value) in (int, float) and 0 <= value <= 1e12 else None


def state(value):
    return value if value in ('done', 'completed', 'ok', 'running', 'pending', 'partial', 'failed',
                             'error', 'skipped', 'waiting', 'cooldown', 'response', 'http-error',
                             'network-error', 'active', 'inactive', 'received', 'checked', 'unknown') else 'unknown'


def project(identity, now):
    auspex = identity == 'auspex'
    return dict(id=identity, name='AUSPEX' if auspex else '品牌营销工作坊',
                url='https://auspex-ai.cn/' if auspex else 'https://linleework.linlee.com.cn/',
                host='EdgeOne · 云端' if auspex else '公司服务器', state='unknown',
                observedAt=now, headline='状态待核验', checks=[], tasks=[], events=[],
                scope='采集与备份任务；不含私人方案正文或云平台原始日志。' if auspex else
                      '服务端模型调用记录；浏览器本地项目、草稿和在途生成不在此记录中。')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def read_http(url, token=None):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    headers = {'Authorization': 'Bearer ' + token} if token else {}
    with opener.open(urllib.request.Request(url, headers=headers), timeout=12) as response:
        raw = response.read(MAX_HTTP + 1)
        if len(raw) > MAX_HTTP:
            raise ValueError('oversize')
        return json.loads(raw)


def auspex_snapshot(now, fetch=read_http, token_path=TOKEN_FILE):
    p = project('auspex', now)
    try:
        ping = fetch('https://auspex-ai.cn/api/health/ping')
        healthy = ping.get('ok') is True and ping.get('service') == 'auspex'
        p['checks'].append(dict(name='网站健康', value='正常' if healthy else '异常'))
    except Exception:
        healthy = False
        p['checks'].append(dict(name='网站健康', value='无法读取'))
    try:
        token = Path(token_path).read_text().strip()
        if len(token) < 32 or re.search(r'\s', token):
            raise ValueError('unconfigured')
        data = fetch('https://auspex-ai.cn/api/ops/status', token)
        history = data.get('history')
        if not isinstance(history, list):
            raise ValueError('invalid_snapshot')
        seen = set()
        for row in [data.get('collection'), *history[:7]]:
            if not isinstance(row, dict):
                continue
            day = row.get('date', '')
            if not isinstance(day, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', day) or day in seen:
                continue
            seen.add(day)
            st = state(row.get('state'))
            detail = ' · '.join(label + ' ' + str(number(row.get(key)) if number(row.get(key)) is not None else '—')
                                for key, label in [('searches', '检索'), ('analyses', '分析'), ('failures', '异常')])
            p['tasks'].append(dict(id='collection-' + day, title='每日采集 · ' + day, state=st,
                                   at=timestamp(row.get('finishedAt')) or timestamp(row.get('startedAt')),
                                   detail=detail))
        for key, label in [('attempt', '采集调度'), ('backup', '备份'), ('xhs', '来源同步'), ('xhsCheck', '来源检查')]:
            row = data.get(key)
            if not isinstance(row, dict):
                p['checks'].append(dict(name=label, value='暂无记录'))
                continue
            st, at = state(row.get('state')), timestamp(row.get('at'))
            p['events'].append(dict(id=key, title=label, state=st, at=at, detail='运维状态记录'))
            p['checks'].append(dict(name=label, value=st))
        collection = data.get('collection') or {}
        backup = data.get('backup') or {}
        bad = state(collection.get('state')) in ('partial', 'failed', 'error', 'unknown') or state(backup.get('state')) in ('failed', 'error', 'unknown')
        backup_at = timestamp(backup.get('at'))
        stale = not backup_at or (dt.datetime.fromisoformat(now) - dt.datetime.fromisoformat(backup_at)).total_seconds() > 26 * 3600
        if stale:
            p['checks'].append(dict(name='备份时效', value='超过 26 小时或缺少时间'))
        p['state'] = 'warn' if bad or stale or not healthy else 'ok'
        p['headline'] = '有运行事项需留意' if p['state'] == 'warn' else '网站与运维记录正常'
        p['checks'].append(dict(name='运维接口', value='已连接'))
    except Exception:
        p['state'] = 'warn' if healthy else 'unknown'
        p['headline'] = '运维记录暂不可读取'
        p['checks'].append(dict(name='运维接口', value='无法读取；不代表无任务'))
    return p


def workshop_usage(database, now):
    end = dt.datetime.fromisoformat(now)
    start = (end - dt.timedelta(days=7)).astimezone(dt.timezone(dt.timedelta(hours=8))).date().isoformat()
    # Read-only URI and query_only prevent writes, schema changes and cleanup.
    connection = sqlite3.connect('file:' + database + '?mode=ro', uri=True, timeout=2)
    try:
        connection.execute('PRAGMA query_only=ON')
        rows = connection.execute('SELECT key,value FROM account_records WHERE key>=? AND key<? ORDER BY key DESC LIMIT 100',
                                  ('usage/' + start + '/', 'usage/9999')).fetchall()
    finally:
        connection.close()
    tasks = []
    labels = {'calculator': '目标测算', 'briefing': '宣讲生成', 'copydesk': '文案台'}
    for key, raw in rows:
        try:
            row = json.loads(raw)
            at = timestamp(row.get('at'))
            if not at or row.get('tool') not in labels:
                continue
            st = state(row.get('outcome'))
            duration = number(row.get('durationMs'))
            tasks.append(dict(id=hashlib.sha256(key.encode()).hexdigest()[:24], title=labels[row['tool']],
                              at=at, state=st, detail='模型响应耗时 ' + (str(round(duration / 1000, 1)) + ' 秒' if duration is not None else '未知')))
        except (TypeError, ValueError, AttributeError):
            continue
    return tasks


def workshop_events(raw):
    events = []
    for index, line in enumerate(raw.splitlines()[-100:]):
        try:
            row = json.loads(line)
            message = json.loads(row.get('MESSAGE', '{}'))
            event = message.get('event')
            # Do not relay arbitrary journal messages, errors, URLs or request content.
            label = {'workshop_listening': '工作坊服务启动', 'workshop_usage_record_failed': '模型用量记录写入失败'}.get(event)
            if not label:
                continue
            at = timestamp(int(row['__REALTIME_TIMESTAMP']) / 1000)
            events.append(dict(id='journal-' + str(index), title=label, at=at,
                               state='ok' if event == 'workshop_listening' else 'error', detail='systemd 日志 · 白名单事件摘要'))
        except (ValueError, TypeError, KeyError, AttributeError):
            continue
    return events


def workshop_snapshot(now, database=WORKSHOP_DB, execute=subprocess.check_output):
    p = project('workshop', now)
    try:
        output = execute(['/usr/bin/systemctl', 'show', 'linlee-workshop.service',
                          '--property=ActiveState,MainPID,NRestarts'], text=True, timeout=4)
        fields = dict(line.split('=', 1) for line in output.splitlines() if '=' in line)
        active = fields.get('ActiveState') == 'active'
        p['state'] = 'ok' if active else 'off'
        p['headline'] = '服务运行中' if active else '服务未运行'
        p['checks'] = [dict(name='服务进程', value='运行中' if active else '未运行')]
        for key, name in [('MainPID', '进程编号'), ('NRestarts', '自动重启次数')]:
            value = fields.get(key, '')
            p['checks'].append(dict(name=name, value=value if re.fullmatch(r'\d{1,12}', value) else '未知'))
    except Exception:
        p['checks'].append(dict(name='服务进程', value='无法读取'))
    try:
        p['tasks'] = workshop_usage(database, now)
        p['checks'].append(dict(name='模型调用记录', value='近 7 天 · 最多 100 条'))
    except Exception:
        p['checks'].append(dict(name='模型调用记录', value='无法读取；不代表无任务'))
        if p['state'] == 'ok':
            p['state'] = 'warn'
    try:
        raw = execute(['/usr/bin/journalctl', '--unit=linlee-workshop.service', '--lines=100',
                       '--since=7 days ago', '--no-pager', '--output=json'], text=True, timeout=4)
        if len(raw) > 2 * 1024 * 1024:
            raise ValueError('oversize')
        p['events'] = workshop_events(raw)
        p['checks'].append(dict(name='运行日志', value='近 7 天最近 100 行中的白名单事件'))
    except Exception:
        p['checks'].append(dict(name='运行日志', value='无法读取'))
    p['scope'] += ' 模型收到响应不等于最终文稿成功；日志仅显示白名单事件摘要。'
    return p


def snapshot():
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(auspex_snapshot, now)
        w = pool.submit(workshop_snapshot, now)
        return dict(version=1, observedAt=now, projects=[a.result(), w.result()])


if __name__ == '__main__':
    if len(sys.argv) != 1 or os.geteuid() != 0:
        sys.exit('read_only_snapshot_requires_fixed_admin_command')
    os.environ.clear()
    os.environ['PATH'] = '/usr/bin:/bin'
    try:
        print(json.dumps(snapshot(), ensure_ascii=False))
    except Exception:
        sys.exit('web_project_snapshot_unavailable')
