import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

const refFor = id => createHash('sha256').update(id).digest('hex').slice(0,24);
const dayAt = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);

// Read only complete failure blocks. Correlate each one by service process, project
// and Beijing date. Raw messages and chat identifiers never enter the heartbeat.
export function recentFailureReasons(lines) {
  const reasons = new Map(), blocks = new Map();
  for (const line of lines.split('\n')) {
    if (!line) continue;
    const row = JSON.parse(line);
    const msg = row.MESSAGE;
    if (typeof msg !== 'string') continue;
    const pid = row._PID;
    for (const part of msg.split('\n')) {
      if (part.trim() === 'daily summary project failed {') {
        blocks.set(pid, {date:dayAt(Number(row.__REALTIME_TIMESTAMP) / 1000)});
        continue;
      }
      const block = blocks.get(pid);
      if (!block) continue;
      const project = part.match(/^\s*projectId: '([^']+)',?$/);
      if (project) block.id = project[1];
      else if (/^\s*error:/.test(part)) block.reason = /\bfeishuCode=230002\b/.test(part) ? 'bot_outside_chat' : 'retry_exhausted';
      else if (part.trim() === '}') {
        if (block.id && block.reason) reasons.set(block.id + ':' + block.date, block.reason);
        blocks.delete(pid);
      } else if (!/^\s+chatId:/.test(part)) blocks.delete(pid);
    }
  }
  return reasons;
}

export function projectAlerts(entries, directory, now = Date.now()) {
  const today = dayAt(now);
  let projects = new Map();
  try {
    const store = JSON.parse(fs.readFileSync(path.join(directory, 'data/feishu-store.json'), 'utf8'));
    projects = new Map(Object.values(store.projects).map(p=>[p.id,p]));
  } catch { /* A missing index must not hide live retry alerts. */ }
  const projectId = key => key.slice(0,key.lastIndexOf(':'));
  const open = entries.filter(([key])=>!projects.get(projectId(key))?.closure);
  const outside=new Map();
  for(const [key,row] of open)if(row.reason==='bot_outside_chat'&&!row.delivery){
    const id=projectId(key);
    if(!outside.has(id)||outside.get(id)<key)outside.set(id,key);
  }
  const attention = open.filter(([key,row])=>
    (outside.get(projectId(key))===key || (row.delivery && row.reason==='bot_outside_chat') || (key.endsWith(':'+today) && row.count >= 3 && row.reason!=='bot_outside_chat')) || (row.delivery && now-row.delivery.startedAt >= 50*60000));
  const result = {pending:open.filter(([key,row])=>key.endsWith(':'+today) && row.count<3 && row.reason!=='bot_outside_chat' && !(row.delivery && now-row.delivery.startedAt>=50*60000)).length,attention:attention.length};
  const history = [];
  for(const p of projects.values()){
    if(!p.closure || p.active || !Array.isArray(p.closure.alerts)) continue;
    for(const item of p.closure.alerts){
      if(!/^\d{4}-\d{2}-\d{2}$/.test(item.date) || !['retry_exhausted','delivery_unconfirmed','bot_outside_chat'].includes(item.reason)) continue;
      history.push({ref:refFor(p.id),project:p.name?.trim().slice(0,80)||'未找到项目名称',date:item.date,reason:item.reason,closedAt:p.closure.at});
    }
  }
  if(history.length) {
    result.projectHistoryCount=history.length;
    result.projectHistory=history.sort((a,b)=>b.closedAt-a.closedAt || b.date.localeCompare(a.date)).slice(0,12);
  }
  if(!attention.length) return result;
  let reasons = new Map();
  if (process.platform === 'linux') {
    try {
      const since = Math.floor(Date.parse(today + 'T00:00:00+08:00') / 1000);
      const lines = execFileSync('/usr/bin/journalctl', ['-u','feishu-project-management.service','--since','@'+since,'-n','4000','--no-pager','-o','json','--output-fields=MESSAGE,_PID'], {encoding:'utf8',maxBuffer:6*1024*1024,timeout:2500,stdio:['ignore','pipe','ignore']});
      reasons = recentFailureReasons(lines);
    } catch { /* A missing journal must not suppress a retry or a heartbeat. */ }
  }
  result.projectAlerts = attention.slice(0,12).map(([key,row]) => {
    const cut = key.lastIndexOf(':'), id = key.slice(0,cut);
    const name = projects.get(id)?.name;
    return {project:typeof name === 'string' && name.trim() ? name.trim().slice(0,80) : '未找到项目名称',
      date:key.slice(cut+1),ref:refFor(id),reason:row.delivery ? 'delivery_unconfirmed' : reasons.get(key) ?? (row.reason==='bot_outside_chat'?'bot_outside_chat':'retry_exhausted')};
  }).filter(a=>/^\d{4}-\d{2}-\d{2}$/.test(a.date));
  return result;
}
