#!/usr/bin/env python3
"""Install a cookie-authenticated read-only snapshot facade, with exact baseline guard."""
import datetime,grp,hashlib,json,os,pathlib,shutil,subprocess,sys,time,urllib.request,urllib.error
P=pathlib.Path
CONF=P('/etc/nginx/conf.d/linlee-company-domains.conf')
ROOT=P('/opt/agent-console/public-readonly')
STATE=P('/var/lib/agent-console-public')
UNITS=['agent-console-readonly.service','agent-console-snapshot.service','agent-console-snapshot.timer']
BUSINESS=['agent-monitor-web','agent-console','linlee-workshop','feishu-consumer-daily','feishu-project-management','feishu-contract-review','feishu-meeting-minutes']
def run(args):return subprocess.run(args,check=True,capture_output=True,text=True).stdout

def processes():return {u:run(['systemctl','show',u,'--property=MainPID,NRestarts,ActiveState']) for u in BUSINESS}

def install():
 if os.geteuid()!=0:raise RuntimeError('root_required')
 source=P(__file__).resolve().parent;manifest=json.loads((source/'manifest.json').read_text())
 for name,digest in manifest['files'].items():
  f=source/name
  if f.is_symlink() or hashlib.sha256(f.read_bytes()).hexdigest()!=digest:raise RuntimeError('release_checksum_mismatch')
 if CONF.is_symlink() or hashlib.sha256(CONF.read_bytes()).hexdigest()!=manifest['nginxBefore']:raise RuntimeError('nginx_baseline_changed')
 if ROOT.exists() or STATE.exists() or any((P('/etc/systemd/system')/u).exists() for u in UNITS):raise RuntimeError('already_installed_inspect_before_update')
 node=P('/opt/node-v26.2.0-linux-x64/bin/node')
 assert node.is_file() and P('/etc/agent-console/mac-gateway-token').is_file()
 run([str(node),'--check',str(source/'proxy.mjs')]);compile((source/'export_snapshot.py').read_bytes(),'export_snapshot.py','exec')
 before=processes();gid=grp.getgrnam('agent-monitor').gr_gid
 original=CONF.read_text();needle=' location / {\n  proxy_pass http://127.0.0.1:3218;'
 assert original.count(needle)==1 and 'server_name monitor.linlee.com.cn;' in original
 location=''' # AgentConsole public read-only snapshot facade
 location ^~ /api/console/ {
  limit_except GET { deny all; }
  proxy_pass http://127.0.0.1:3219;
  proxy_http_version 1.1;
  proxy_set_header Host monitor.linlee.com.cn;
  proxy_set_header X-Real-IP $remote_addr;
  proxy_set_header Connection "";
  proxy_read_timeout 10s;
  proxy_buffering off;
 }
'''
 updated=original.replace(needle,location+needle)
 backup=P('/var/backups/agent-console')/('public-readonly-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d-%H%M%S'));backup.mkdir(mode=0o700)
 shutil.copy2(CONF,backup/'nginx.conf')
 rollback='''from pathlib import Path
import shutil,subprocess
p=Path(__file__).resolve().parent
shutil.copy2(p/'nginx.conf','/etc/nginx/conf.d/linlee-company-domains.conf')
subprocess.run(['nginx','-t'],check=True)
subprocess.run(['systemctl','reload','nginx'],check=True)
for unit in ['agent-console-snapshot.timer','agent-console-snapshot.service','agent-console-readonly.service']:
 subprocess.run(['systemctl','disable','--now',unit],capture_output=True)
 Path('/etc/systemd/system',unit).unlink(missing_ok=True)
subprocess.run(['systemctl','daemon-reload'],check=True)
print('Public read-only access rolled back; business services unchanged')
'''
 (backup/'rollback.py').write_text(rollback)
 harden='''NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
LockPersonality=true
MemoryMax=128M
UMask=0077
'''
 service='''[Unit]
Description=AgentConsole authenticated public read-only facade
After=network.target agent-monitor-web.service
[Service]
Type=simple
User=agent-monitor
Group=agent-monitor
ExecStart=/opt/node-v26.2.0-linux-x64/bin/node /opt/agent-console/public-readonly/proxy.mjs
Restart=on-failure
RestartSec=3
'''+harden+'''[Install]
WantedBy=multi-user.target
'''
 exporter='''[Unit]
Description=Export fixed AgentConsole read-only metadata snapshot
After=agent-console.service
[Service]
Type=oneshot
User=root
ExecStart=/usr/bin/python3 -I /opt/agent-console/public-readonly/export_snapshot.py
TimeoutStartSec=75
ReadWritePaths=/var/lib/agent-console-public
'''+harden
 timer='''[Unit]
Description=Refresh public read-only snapshot every 30 seconds
[Timer]
OnBootSec=15s
OnUnitInactiveSec=30s
AccuracySec=1s
[Install]
WantedBy=timers.target
'''
 try:
  ROOT.mkdir(mode=0o755);STATE.mkdir(mode=0o750);os.chown(STATE,0,gid)
  for name in ('proxy.mjs','export_snapshot.py'):
   shutil.copyfile(source/name,ROOT/name);os.chmod(ROOT/name,0o644)
  for unit,data in zip(UNITS,[service,exporter,timer]):
   (P('/etc/systemd/system')/unit).write_text(data)
  run(['systemctl','daemon-reload']);run(['systemctl','start','agent-console-snapshot.service'])
  snapshot=json.loads((STATE/'snapshot.json').read_text());assert snapshot['routes']['/overview'].get('data')
  run(['systemctl','enable','--now','agent-console-readonly.service','agent-console-snapshot.timer'])
  for _ in range(20):
   try:urllib.request.urlopen('http://127.0.0.1:3219/api/console/overview',timeout=2)
   except urllib.error.HTTPError as e:
    if e.code==401:break
   except OSError:time.sleep(.2)
  else:raise RuntimeError('anonymous_boundary_failed')
  CONF.write_text(updated);run(['nginx','-t']);run(['systemctl','reload','nginx'])
  after=processes();assert before==after,'business_process_changed'
  report={'installed':True,'backup':str(backup),'businessProcessesUnchanged':True,'routeCount':len(snapshot['routes']),'availableRoutes':sum('data' in r for r in snapshot['routes'].values())}
  (backup/'verification.json').write_text(json.dumps(report,indent=2));print(json.dumps(report))
 except Exception:
  run(['/usr/bin/python3',str(backup/'rollback.py')]);raise
if __name__=='__main__':install()
