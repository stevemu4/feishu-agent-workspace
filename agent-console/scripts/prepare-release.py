#!/usr/bin/env python3
"""Produce a baseline-guarded, source-only release; never include runtime data."""
from pathlib import Path
import hashlib,json,shutil,tarfile
root=Path(__file__).resolve().parents[1]
release=root/'.build/server-release'
if release.exists():shutil.rmtree(release)
release.mkdir(parents=True)
slugs={'consumer':'consumer-daily','project':'project-management','contract':'contract-review','meeting':'meeting-minutes'}
digest=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
entries=[]
for agent,slug in slugs.items():
 for folder in ['src','test']:
  for file in sorted((root/'agents'/agent/folder).rglob('*')):
   if not file.is_file() or file.is_symlink():continue
   rel=file.relative_to(root/'agents'/agent)
   base=root/'baseline'/slug/rel
   if base.exists() and digest(base)==digest(file):continue
   target=release/'patches'/slug/rel;target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(file,target)
   entries.append({'path':str(Path(slug)/rel),'before':digest(base) if base.exists() else None,'after':digest(file)})
for name in ['server','shared','deployment']:
 shutil.copytree(root/name,release/name,ignore=shutil.ignore_patterns("__pycache__","*.pyc"))
(release/'manifest.json').write_text(json.dumps({'version':1,'files':entries},ensure_ascii=False,indent=2)+'\n')
with tarfile.open(root/'.build/agent-console-server.tar.gz','w:gz') as tar:tar.add(release,arcname='agent-console-release')
print(f'{len(entries)} new/changed files; package: .build/agent-console-server.tar.gz')
