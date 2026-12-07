#!/usr/bin/env python3
"""Default: read-only preflight. --test runs isolated copies; --apply installs only after review."""
import argparse,datetime,hashlib,json,os,pwd,secrets,shutil,subprocess,sys,tempfile,time,urllib.request
from pathlib import Path
BASE=Path('/opt/feishu-agents')
SLUGS=['consumer-daily','project-management','contract-review','meeting-minutes']
IDS=['consumer','project','contract','meeting']
RELEASE=Path(__file__).resolve().parents[1]
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def run(*args,**kw):return subprocess.run(args,check=True,**kw)
def write(p,text,mode=0o600,owner=None):
 p=Path(p);p.parent.mkdir(parents=True,exist_ok=True);p.write_text(text);p.chmod(mode)
 if owner:os.chown(p,pwd.getpwnam(owner).pw_uid,pwd.getpwnam(owner).pw_gid)
def check_files():
 rows=json.loads((RELEASE/'manifest.json').read_text())['files']
 for r in rows:
  rel=Path(r['path'])
  if rel.parts[0] not in SLUGS or len(rel.parts)<3 or rel.parts[1] not in {'src','test'} or '..' in rel.parts:raise RuntimeError('Invalid patch path')
  target=BASE/rel;source=RELEASE/'patches'/rel
  if target.is_symlink() or any(p.is_symlink() for p in target.parents if p!=Path('/')):raise RuntimeError('Unexpected symlink: '+str(rel))
  if digest(source)!=r['after']:raise RuntimeError('Release hash mismatch: '+str(rel))
  actual=digest(target) if target.exists() else None
  if actual!=r['before']:raise RuntimeError('Server changed since baseline: '+str(rel))
 print('Baseline verified:',len(rows),'files')
 return rows
def test_staged(rows,node):
 staging=Path(tempfile.mkdtemp(prefix='agent-console-check-',dir='/var/tmp'));staging.chmod(0o755)
 try:
  for slug in SLUGS:
   dest=staging/slug;dest.mkdir()
   for name in ['src','test','examples','scripts','package.json','package-lock.json','tsconfig.json']:
    src=BASE/slug/name
    if src.is_dir():shutil.copytree(src,dest/name)
    elif src.is_file():shutil.copy2(src,dest/name)
   for row in rows:
    rel=Path(row['path'])
    if rel.parts[0]!=slug:continue
    target=dest/Path(*rel.parts[1:]);target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(RELEASE/'patches'/rel,target)
   (dest/'node_modules').symlink_to(BASE/slug/'node_modules',target_is_directory=True)
   user=pwd.getpwnam('agent-'+slug)
   for directory,dirs,files in os.walk(dest,followlinks=False):
    os.chown(directory,user.pw_uid,user.pw_gid)
    for name in files:
     file=Path(directory)/name
     if not file.is_symlink():os.chown(file,user.pw_uid,user.pw_gid)
   env={'PATH':str(node.parent)+':/usr/bin:/bin','HOME':str(dest),'LANG':'C.UTF-8'}
   tests=[str(p.relative_to(dest)) for p in (dest/'test').glob('*.test.*')]
   with (staging/(slug+'.log')).open('w') as log:
    run('/usr/sbin/runuser','-u',user.pw_name,'--',str(node),'--test',*tests,cwd=dest,env=env,stdout=log,stderr=subprocess.STDOUT)
    if slug in ['project-management','meeting-minutes']:run('/usr/sbin/runuser','-u',user.pw_name,'--',str(node),'node_modules/typescript/bin/tsc','--noEmit',cwd=dest,env=env,stdout=log,stderr=subprocess.STDOUT)
   print(slug,'isolated tests passed')
 except Exception:
  print('Tests failed; diagnostic directory retained:',staging);raise
 else:shutil.rmtree(staging)
def apply(rows,node):
 for p in ['/opt/agent-console','/etc/systemd/system/agent-console.service','/etc/sudoers.d/agent-console','/usr/local/libexec/agent-console-journal']+[f'/etc/systemd/system/feishu-{slug}.service.d/console.conf' for slug in SLUGS]:
  if Path(p).exists():raise RuntimeError('Unexpected existing installation artifact: '+p)
 if Path('/etc/agent-console').exists():raise RuntimeError('Existing installation: upgrade must be reviewed separately; no credential rotation')
 if 'agent-console' in [p.pw_name for p in pwd.getpwall()]:raise RuntimeError('Unexpected existing agent-console account')
 backup=Path('/var/backups/agent-console')/datetime.datetime.now().strftime('%Y%m%d-%H%M%S');backup.mkdir(parents=True,mode=0o700)
 details=[]
 for r in rows:
  target=BASE/r['path'];meta={**r}
  if target.exists():
   stat=target.stat();meta.update(uid=stat.st_uid,gid=stat.st_gid,mode=stat.st_mode&0o777)
   saved=backup/'files'/r['path'];saved.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(target,saved)
  details.append(meta)
 write(backup/'rollback.json',json.dumps(details,indent=2))
 shutil.copy2(Path(__file__),backup/'installer.py')
 print('Rollback source backup:',backup)
 run('/usr/sbin/useradd','--system','--user-group','--home-dir','/var/lib/agent-console','--no-create-home','--shell','/usr/sbin/nologin','agent-console')
 config=Path('/etc/agent-console');config.mkdir(mode=0o700)
 gateway_token=secrets.token_urlsafe(48);tokens={i:secrets.token_urlsafe(48) for i in IDS}
 env='GATEWAY_TOKEN='+gateway_token+'\nALLOW_AGENT_RESTART=true\n'+''.join(i.upper()+'_ADMIN_TOKEN='+tokens[i]+'\n' for i in IDS)
 write(config/'gateway.env',env)
 registry={'agents':[{'id':i,'unit':'feishu-'+slug+'.service','port':8791+n,'tokenEnv':i.upper()+'_ADMIN_TOKEN'} for n,(i,slug) in enumerate(zip(IDS,SLUGS))]}
 write(config/'registry.json',json.dumps(registry,indent=2),0o644)
 # systemd reads the root-only credential files before dropping privileges; registry is non-secret.
 config.chmod(0o711)
 for name in ['server','shared']:shutil.copytree(RELEASE/name,Path('/opt/agent-console')/name,dirs_exist_ok=True)
 for directory,dirs,files in os.walk('/opt/agent-console'):
  os.chown(directory,0,0);os.chmod(directory,0o755)
  for name in files:os.chown(Path(directory)/name,0,0);os.chmod(Path(directory)/name,0o644)
 helper=Path('/usr/local/libexec/agent-console-journal');write(helper,(RELEASE/'deployment/agent-console-journal.py').read_text(),0o755)
 sudoers=Path('/etc/sudoers.d/agent-console');write(sudoers,(RELEASE/'deployment/sudoers-console').read_text(),0o440)
 run('/usr/sbin/visudo','-cf',str(sudoers))
 for row in rows:
  target=BASE/row['path'];target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(RELEASE/'patches'/row['path'],target)
  # Keep agent code readable; no production state, dependencies or env file is copied.
  target.chmod(0o644)
 for n,(i,slug) in enumerate(zip(IDS,SLUGS)):
  write(config/(i+'.env'),f'ADMIN_PORT={8791+n}\nADMIN_TOKEN={tokens[i]}\n')
  dropin=Path('/etc/systemd/system')/('feishu-'+slug+'.service.d')/'console.conf'
  if dropin.exists():raise RuntimeError('Unexpected existing drop-in')
  write(dropin,f'[Service]\nEnvironmentFile=/etc/agent-console/{i}.env\n',0o644)
 unit=(RELEASE/'deployment/agent-console.service').read_text().replace('@NODE@',str(node))
 write('/etc/systemd/system/agent-console.service',unit,0o644)
 run('/usr/bin/systemctl','daemon-reload')
 for slug in SLUGS:run('/usr/bin/systemctl','restart','feishu-'+slug+'.service')
 run('/usr/bin/systemctl','enable','--now','agent-console.service')
 for n in range(30):
  try:
   req=urllib.request.Request('http://127.0.0.1:8790/overview',headers={'Authorization':'Bearer '+gateway_token})
   overview=json.load(urllib.request.urlopen(req,timeout=10))
   if len(overview['agents'])==4 and all(a['reachable'] for a in overview['agents']):break
  except Exception:pass
  time.sleep(2)
 else:raise RuntimeError('Admin ports not healthy; restore using rollback backup')
 for a in overview['agents']:print(a['id'],'admin reachable; connection:',a['connection'])
 # Credential stays on server. Never print it to logs, terminal replay, or build reports.
 write(config/'mac-gateway-token',gateway_token+'\n')
 print('Installed. Mac token remains root-only in /etc/agent-console/mac-gateway-token. End-to-end tunnel and real business acceptance still required.')
def rollback(directory):
 directory=Path(directory).resolve()
 if directory.parent!=Path('/var/backups/agent-console'):raise RuntimeError('Invalid rollback directory')
 rows=json.loads((directory/'rollback.json').read_text())
 for r in rows:
  target=BASE/r['path']
  actual=digest(target) if target.exists() else None
  if actual not in {r['before'],r['after']}:raise RuntimeError('Refusing to overwrite subsequent source change: '+r['path'])
 subprocess.run(['/usr/bin/systemctl','disable','--now','agent-console.service'],check=False)
 for r in rows:
  target=BASE/r['path']
  if r['before'] is None:target.unlink(missing_ok=True)
  else:shutil.copy2(directory/'files'/r['path'],target);os.chown(target,r['uid'],r['gid']);target.chmod(r['mode'])
 for slug in SLUGS:(Path('/etc/systemd/system')/('feishu-'+slug+'.service.d')/'console.conf').unlink(missing_ok=True)
 Path('/etc/sudoers.d/agent-console').unlink(missing_ok=True)
 run('/usr/bin/systemctl','daemon-reload')
 for slug in SLUGS:run('/usr/bin/systemctl','restart','feishu-'+slug+'.service')
 print('Agent source restored. Gateway disabled and sudo grant removed. Runtime data, logs, credentials and backups retained.')
if __name__=='__main__':
 parser=argparse.ArgumentParser();parser.add_argument('--test',action='store_true');parser.add_argument('--apply',action='store_true');parser.add_argument('--node',default=shutil.which('node'));parser.add_argument('--rollback');args=parser.parse_args()
 if args.rollback:rollback(args.rollback);sys.exit()
 rows=check_files()
 if args.test or args.apply:
  if os.geteuid()!=0:raise RuntimeError('Run as root for isolated service-account tests/install')
  if not args.node or not Path(args.node).is_file() or not os.access(args.node,os.X_OK):raise RuntimeError('Provide the existing service Node executable with --node /absolute/path/node')
  node=Path(args.node).resolve();test_staged(rows,node)
 if args.apply:check_files();apply(rows,node)
 else:print('No live source, service, permission, or credentials changed.')
