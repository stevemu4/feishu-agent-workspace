#!/usr/bin/env python3
"""Install only the fixed SSH bridge. No service restart or privilege changes."""
import datetime
import hashlib
import os
import pwd
import shutil
import stat
import tempfile
from pathlib import Path

source = Path(__file__).resolve().parent / 'stdio_bridge.py'
target = Path('/opt/agent-console/server/stdio_bridge.py')
if os.geteuid() != 0:
    raise SystemExit('Run using the existing authorized administrator session.')
if not source.is_file() or source.is_symlink():
    raise SystemExit('Bridge source missing or symlinked.')
compile(source.read_bytes(), str(source), 'exec')
pwd.getpwnam('agent-console')
for parent in [Path('/opt'), Path('/opt/agent-console'), target.parent]:
    info = parent.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise SystemExit('Installation directory must be root-owned and not writable by group/others.')
if not Path('/etc/agent-console/mac-gateway-token').is_file():
    raise SystemExit('Existing gateway installation required.')
backup = Path('/var/backups/agent-console') / ('stdio-' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d-%H%M%S'))
backup.mkdir(mode=0o700)
if target.exists() or target.is_symlink():
    if not target.is_file() or target.is_symlink():
        raise SystemExit('Unexpected existing bridge file.')
    shutil.copy2(target, backup / 'stdio_bridge.py')
    rollback = 'Restore stdio_bridge.py from this directory to /opt/agent-console/server/stdio_bridge.py as root, mode 0644. End existing App SSH connections first.\n'
else:
    rollback = 'No earlier bridge existed. End App SSH connections, then move /opt/agent-console/server/stdio_bridge.py into this backup directory. No service restart required.\n'
(backup / 'ROLLBACK.txt').write_text(rollback)
fd, temporary = tempfile.mkstemp(prefix='.stdio-bridge-', dir=target.parent)
try:
    with os.fdopen(fd, 'wb') as out:
        out.write(source.read_bytes());out.flush();os.fsync(out.fileno())
    os.chmod(temporary, 0o644)
    os.replace(temporary, target)
finally:
    if os.path.exists(temporary):os.unlink(temporary)
print('Installed fixed SSH bridge:', hashlib.sha256(target.read_bytes()).hexdigest())
print('Rollback:', backup)
print('No service restart, token change, network listener, or sudoers change performed.')
