"""Fixed-route snapshot exporter. No incoming requests or client-controlled URLs."""
import concurrent.futures, datetime, grp, json, os, re, tempfile, urllib.request
from pathlib import Path
AGENTS = ('consumer', 'project', 'contract', 'meeting')
BASE = 'http://127.0.0.1:8790'
DEST = Path('/var/lib/agent-console-public/snapshot.json')

def text(value, limit=160):
    return str(value or '')[:limit]

def safe_log(raw):
    """Only operational timestamps/levels/event identifiers; never free-form messages."""
    lines = []
    for line in str(raw).splitlines()[-60:]:
        try:
            row = json.loads(line)
            if not isinstance(row, dict): continue
        except (ValueError, TypeError):
            continue
        level = str(row.get('level', 'info')).lower()
        if level not in ('info', 'warn', 'warning', 'error', 'debug', 'fatal', '30', '40', '50', '60'): level = 'info'
        event = next((row[k] for k in ('event', 'status', 'type') if isinstance(row.get(k), str) and re.fullmatch(r'[a-z][a-z0-9_.-]{1,72}', row[k])), None)
        if not event: continue
        at = str(row.get('at') or row.get('timestamp') or row.get('time') or '')
        if not re.fullmatch(r'[0-9TZ:+. -]{1,35}', at): at = ''
        lines.append(f'{at} [{level}] {event}'.strip())
    return '\n'.join(lines) or '暂无可公开的结构化运行事件；详细日志请通过 VPN 查看。'

def project(route, value):
    if route == '/overview':
        keys = ('id','name','machine','unit','state','headline','detail','connection','reachable','automations','todayCompleted','consoleCompletedToday','pending','model','uptimeSeconds','systemd')
        rows = [{k:a.get(k) for k in keys if k in a} | {'canRestart':False} for a in value['agents'] if a['id'] in AGENTS]
        if len(rows) != 4: raise ValueError('incomplete_overview')
        return {k:value[k] for k in ('version','demo','observedAt','stats')} | {'agents':rows,'server':{}}
    if route.endswith('/admin/runs') or route == '/runs':
        keys = ('id','agentId','action','source','preview','state','createdAt','finishedAt')
        # Job title may contain a document/project/person name. Publish only action category.
        titles = {'consumer':'消费日报任务','project':'项目管理任务','contract':'合同审阅任务','meeting':'会议纪要任务'}
        aid = route.split('/')[2] if route.startswith('/agents/') else ''
        return {'items':[{k:r[k] for k in keys if k in r} | {'title':titles.get(r.get('agentId',aid),'Agent 任务')} for r in value['items'][:100]]}
    if '/logs?' in route:
        if value.get('redacted') is not True: raise ValueError('redaction_required')
        return {'text':safe_log(value.get('text','')),'redacted':True}
    if route == '/web-projects':
        # Existing reader already uses fixed metadata allowlists, never model outputs or user identity.
        return value
    raise ValueError('route_not_allowed')

def collect(token):
    routes = ['/overview', '/runs', '/web-projects']
    for aid in AGENTS:
        routes.append(f'/agents/{aid}/admin/runs')
        routes.extend(f'/agents/{aid}/logs?level={level}' for level in ('all','warn','error'))
    def get(route):
        try:
            req = urllib.request.Request(BASE+route, headers={'Authorization':'Bearer '+token})
            with urllib.request.urlopen(req, timeout=40 if route=='/web-projects' else 12) as response:
                body=response.read(4*1024*1024+1)
            if len(body)>4*1024*1024: raise ValueError('too_large')
            return route, {'at':datetime.datetime.now(datetime.timezone.utc).isoformat(), 'data':project(route,json.loads(body))}
        except Exception:
            return route, {'error':'snapshot_source_unavailable'}
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        result=dict(pool.map(get,routes))
    return {'version':1,'generatedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'routes':result}

def main():
    token=Path('/etc/agent-console/mac-gateway-token').read_text().strip()
    result=collect(token)
    fd,name=tempfile.mkstemp(dir=DEST.parent,prefix='.snapshot-')
    try:
        with os.fdopen(fd,'w') as stream: json.dump(result,stream,ensure_ascii=False)
        os.chmod(name,0o640);os.chown(name,0,grp.getgrnam('agent-monitor').gr_gid)
        os.replace(name,DEST)
    finally:
        if os.path.exists(name): os.unlink(name)
if __name__ == '__main__': main()
