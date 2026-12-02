#!/usr/bin/env python3
"""Reviewed website-only increment. Token arrives on stdin, never in the release."""
import datetime
import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path('/opt/agent-console/server')
BASE = {'gateway.mjs': 'f91b47f0c2d1141dff162cea01a24b2a9fef30643a62f15262c0718848e26c0a',
        'stdio_bridge.py': '7b38980e3e8ced217a92dc66a95bd7827d2a46df71bb2320cee66f127dfb0868'}
FILES = ['gateway.mjs', 'stdio_bridge.py', 'web-projects.mjs', 'web_projects.py']
SUDOERS = Path('/etc/sudoers.d/agent-console-web-projects')
TOKEN = Path('/etc/agent-console/auspex-monitor-token')
UNITS = ['linlee-workshop.service'] + ['feishu-' + name + '.service' for name in ['consumer-daily', 'project-management', 'contract-review', 'meeting-minutes']]


def atomic(path, data, mode):
    fd, temporary = tempfile.mkstemp(prefix='.web-projects-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data); f.flush(); os.fsync(f.fileno())
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary): os.unlink(temporary)


def processes():
    return {unit: subprocess.check_output(['/usr/bin/systemctl', 'show', unit, '--property=MainPID,NRestarts,ActiveState'], text=True) for unit in UNITS}


def main():
    if len(sys.argv) != 1 or os.geteuid() != 0:
        raise RuntimeError('Existing administrator session required')
    source = Path(__file__).resolve().parent
    for parent in [Path('/opt'), ROOT.parent, ROOT, TOKEN.parent, SUDOERS.parent]:
        info = parent.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
            raise RuntimeError('Unsafe target directory')
    for name, expected in BASE.items():
        if (ROOT / name).is_symlink() or hashlib.sha256((ROOT / name).read_bytes()).hexdigest() != expected:
            raise RuntimeError('Production baseline changed: ' + name)
    if TOKEN.exists() or SUDOERS.exists() or any((ROOT / n).exists() for n in FILES[2:]):
        raise RuntimeError('Increment already present; inspect before reinstalling')
    manifest = json.loads((source / 'manifest.json').read_text())
    for name in FILES:
        if (source / name).is_symlink() or hashlib.sha256((source / name).read_bytes()).hexdigest() != manifest[name]:
            raise RuntimeError('Release checksum mismatch')
        if name.endswith('.py'): compile((source / name).read_bytes(), name, 'exec')
    token = sys.stdin.buffer.read(257).strip()
    if not 32 <= len(token) <= 256 or any(c <= 32 or c > 126 for c in token):
        raise RuntimeError('Monitoring credential missing or invalid')
    rule = b'agent-console ALL=(root) NOPASSWD: /usr/bin/python3 -I /opt/agent-console/server/web_projects.py\n'
    with tempfile.NamedTemporaryFile() as f:
        f.write(rule); f.flush()
        subprocess.run(['/usr/sbin/visudo', '-cf', f.name], check=True, stdout=subprocess.DEVNULL)
    before = processes()
    backup = Path('/var/backups/agent-console') / ('web-projects-' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d-%H%M%S'))
    backup.mkdir(mode=0o700)
    for name in BASE: shutil.copy2(ROOT / name, backup / name)
    # Rollback restores only this increment, preserving business data and old grants.
    rollback = '''from pathlib import Path
import shutil,subprocess
p=Path(__file__).resolve().parent
for name in ['gateway.mjs','stdio_bridge.py']: shutil.copy2(p/name,Path('/opt/agent-console/server')/name)
for path in ['/opt/agent-console/server/web-projects.mjs','/opt/agent-console/server/web_projects.py','/etc/sudoers.d/agent-console-web-projects','/etc/agent-console/auspex-monitor-token']: Path(path).unlink(missing_ok=True)
subprocess.run(['/usr/sbin/visudo','-c'],check=True)
subprocess.run(['/usr/bin/systemctl','restart','agent-console.service'],check=True)
print('Website increment rolled back. Reconnect the Mac App.')
'''
    (backup / 'rollback.py').write_text(rollback)
    try:
        for name in FILES: atomic(ROOT / name, (source / name).read_bytes(), 0o644)
        atomic(TOKEN, token + b'\n', 0o600)
        atomic(SUDOERS, rule, 0o440)
        subprocess.run(['/usr/sbin/visudo', '-c'], check=True, stdout=subprocess.DEVNULL)
        subprocess.run(['/usr/bin/systemctl', 'restart', 'agent-console.service'], check=True)
        gateway_token = Path('/etc/agent-console/mac-gateway-token').read_text().strip()
        data = None
        for _ in range(10):
            try:
                request = urllib.request.Request('http://127.0.0.1:8790/web-projects', headers={'Authorization': 'Bearer ' + gateway_token})
                with urllib.request.urlopen(request, timeout=35) as response: data = json.load(response)
                break
            except Exception: time.sleep(1)
        if not data or [x['id'] for x in data['projects']] != ['auspex', 'workshop']:
            raise RuntimeError('Gateway acceptance failed')
        if processes() != before: raise RuntimeError('Business service state changed; investigate')
        print(json.dumps({'installed': True, 'rollback': str(backup / 'rollback.py'), 'businessProcessesUnchanged': True,
                          'projects': [{'id': p['id'], 'state': p['state'], 'tasks': len(p['tasks']), 'events': len(p['events']), 'checks': p['checks']} for p in data['projects']],
                          'sha256': {n: hashlib.sha256((ROOT / n).read_bytes()).hexdigest() for n in FILES}}, ensure_ascii=False))
    except Exception:
        subprocess.run(['/usr/bin/python3', '-I', str(backup / 'rollback.py')], check=True)
        raise


if __name__ == '__main__':
    try: main()
    except Exception as error:
        print('Website increment failed: ' + type(error).__name__, file=sys.stderr)
        sys.exit(1)
