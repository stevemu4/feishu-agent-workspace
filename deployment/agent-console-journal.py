#!/usr/bin/python3
"""Root-owned sudo helper: only four units, bounded lines, fixed journal filters."""
import os,re,sys
units={'feishu-consumer-daily.service','feishu-project-management.service','feishu-contract-review.service','feishu-meeting-minutes.service'}
if len(sys.argv)!=5:sys.exit(64)
unit,lines,level,since=sys.argv[1:]
if unit not in units or not lines.isdigit() or not 1<=int(lines)<=500 or level not in {'all','warn','error'}:sys.exit(64)
if since!='-' and not re.fullmatch(r'\d{4}-\d{2}-\d{2}T[\d:.]+Z',since):sys.exit(64)
args=['/usr/bin/journalctl','--unit='+unit,'--lines='+lines,'--no-pager','--output=cat']
if level!='all':args+=['--priority='+('warning' if level=='warn' else 'err')]
if since!='-':args+=['--since='+since]
os.execve(args[0],args,{'PATH':'/usr/bin:/bin','LANG':'C.UTF-8','SYSTEMD_COLORS':'0'})
