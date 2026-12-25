import { randomUUID } from 'node:crypto';
import { textMarker } from './delivery.ts';
import type { Card, Report, Part } from './types.ts';
const plainSafe = (value: string) => value.replaceAll('&', '＆').replaceAll('<', '＜').replaceAll('>', '＞');
export function plainTextParts(title: string, text: string): Part[] {
  const chunks: string[] = [];
  let chunk = '';
  let bytes = 0;
  // Bound JSON-encoded UTF-8 size; split only at complete Unicode characters.
  for (const char of text) {
    const size = Buffer.byteLength(JSON.stringify(char)) - 2;
    if (bytes + size > 12000) {
      chunks.push(chunk);
      chunk = '';
      bytes = 0;
    }
    chunk += char;
    bytes += size;
  }
  if (chunk || !chunks.length) chunks.push(chunk);
  return chunks.map((body, i) => {
    const uuid = randomUUID();
    const rendered = `${plainSafe(title).slice(0, 160)}${chunks.length > 1 ? ` (${i + 1}/${chunks.length})` : ''}\n\n${body}`;
    const marker = textMarker(rendered);
    return {
      uuid,
      marker,
      state: 'ready',
      msgType: 'text',
      card: {
        text: rendered,
      },
    };
  });
}
const compactName = (value: string) =>
  value
    .normalize('NFKC')
    .replace(/^[A-DS]级[\s·：:-]*/, '')
    .replace(/(?:相关)?项目$/, '')
    .trim() || value;
const sentence = (value: string) =>
  plainSafe(value)
    .replace(/\s+/g, ' ')
    .replace(/[；。;\s]+$/, '')
    .trim();
const fingerprint = (value: string) => value.normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu, '');
export function plainReportParts(report: Report, updated: boolean, mention = true, followup = ""): Part[] {
  if (report.briefs) return briefParts(report, updated, mention,followup);
  const names = [...new Set([...report.conclusions.map(x => x.project), ...report.actions.map(x => x.project)])];
  const projects = new Map<string, { name: string; aliases: string[] }>();
  for (const name of names) {
    const display = compactName(name),
      key = display.normalize('NFKC').replace(/\s+/g, '');
    const group = projects.get(key);
    if (group) group.aliases.push(name);
    else projects.set(key, { name: display, aliases: [name] });
  }
  const lines: string[] = [],
    pending: string[] = [];
  let index = 0;
  for (const { name, aliases } of projects.values()) {
    index++;
    const actions = report.actions.filter(x => aliases.includes(x.project));
    const actionTexts = actions.map(a => fingerprint(a.task));
    const conclusions = [
      ...new Set(
        report.conclusions
          .filter(x => aliases.includes(x.project))
          .flatMap(c => c.text.split(/[；。]/))
          .map(sentence)
          .filter(Boolean),
      ),
    ].filter(c => !actionTexts.some(a => fingerprint(c).length >= 10 && a.includes(fingerprint(c))));
    const ownerText = (a: Report['actions'][number]) =>
      a.owners.length
        ? a.owners
            .map(m => (mention ? `<at user_id="${m.id}">${plainSafe(m.name)}</at>` : plainSafe(m.name)))
            .join('、')
        : a.ownerLabel === '待确认'
          ? '负责人待确认'
          : `${plainSafe(a.ownerLabel)}（待确认）`;
    const ownerKey = (a: Report['actions'][number]) =>
      JSON.stringify([a.owners.map(m => m.id).sort(), a.owners.length ? '' : a.ownerLabel]);
    const sharedOwner = actions.length > 0 && actions.every(a => ownerKey(a) === ownerKey(actions[0]));
    const tasks = actions.map(a => {
      let task = sentence(a.task);
      if (a.deadline && a.deadline !== '未注明') {
        const d = a.deadline.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        const deadline = d
          ? `${report.meetingDate?.startsWith(d[1]) ? '' : d[1] + '年'}${Number(d[2])}月${Number(d[3])}日`
          : a.deadline;
        if (!fingerprint(a.task).includes(fingerprint(deadline))) task += `（${plainSafe(deadline)}）`;
      }
      if (!sharedOwner) task += `（${ownerText(a)}）`;
      return task;
    });
    const summary = [...conclusions, ...tasks].filter(Boolean).join('；');
    lines.push(`${index}. ${plainSafe(name)}：${summary}。${sharedOwner ? ' ' + ownerText(actions[0]) : ''}`);
    const concerns = [...new Set(actions.flatMap(a => a.concerns).filter(c => c !== '负责人待确认'))];
    if (concerns.length) pending.push(`${index} ${plainSafe(name)}：${concerns.map(sentence).join('；')}`);
  }
  if (!report.actions.length) lines.push('无新增待办。');
  if (pending.length) lines.push(`待确认：${pending.join(' / ')}`);
  if(followup)lines.push(plainSafe(followup));
  lines.push(`原文：${report.sourceUrl}\n周会：${report.weeklyUrl}`);
  const day = report.meetingDate?.slice(5).replace('-', '') || '';
  const title = day
    ? `【${/周会|组会/.test(report.title) ? '周会' : '会议'}】${day}核心会议纪要`
    : `【会议】${report.title.replace(/^智能纪要[：:]\s*/, '')}`;
  return plainTextParts(`${title}${updated ? '（更新版）' : ''}`, lines.join('\n'));
}

export function escape(text: string): string {
  return text
    .replaceAll('&', '＆')
    .replaceAll('<', '＜')
    .replaceAll('>', '＞')
    .replaceAll('@', '＠')
    .replace(/[\\`*_{}\[\]()#!|]/g, c => '\\' + c);
}
function card(title: string, lines: string[], marker: string): Card {
  return {
    config: { wide_screen_mode: true },
    header: { template: 'blue', title: { tag: 'plain_text', content: title.slice(0, 160) } },
    elements: [
      ...lines.map(content => ({ tag: 'div', text: { tag: 'lark_md', content } })),
      { tag: 'note', elements: [{ tag: 'plain_text', content: marker }] },
    ],
  };
}
export function textParts(title: string, text: string): Part[] {
  const uuid = randomUUID(),
    marker = `纪要通知编号 ${uuid}`;
  return [{ uuid, marker, card: card(title, [escape(text)], marker), state: 'ready' }];
}
export function reportParts(report: Report, updated: boolean,followup=""): Part[] {
  const lines: string[] = [];
  if (report.meetingDate) lines.push(`会议日期：${report.meetingDate}`);
  const projects = [...new Set([...report.conclusions.map(x => x.project), ...report.actions.map(x => x.project)])];
  let count = 0;
  for (const project of projects) {
    lines.push(`**${escape(project)}**`);
    for (const c of report.conclusions.filter(x => x.project === project)) lines.push(`结论：${escape(c.text)}`);
    for (const a of report.actions.filter(x => x.project === project)) {
      count++;
      const owners = a.owners.length
        ? a.owners.map(m => `<at id=${m.id}></at>`).join(' ')
        : a.ownerLabel === '待确认'
          ? '待确认'
          : `${escape(a.ownerLabel)}（待确认）`;
      lines.push(`${count}. ${escape(a.task)}\n负责人：${owners}\n截止：${escape(a.deadline)}`);
    }
  }
  if (!report.actions.length) lines.push('本次未提取到明确的会后待办。');
  const concerns = report.actions.filter(a => a.concerns.length);
  if (concerns.length) {
    lines.push('**待确认事项**');
    for (const a of concerns)
      lines.push(`${escape(a.project)} · ${escape(a.task)}\n${a.concerns.map(escape).join('；')}`);
  }
  if(followup)lines.push(escape(followup));
  lines.push(`[原会议记录](${report.sourceUrl}) · [周会参考](${report.weeklyUrl})`);
  const groups: string[][] = [[]];
  let bytes = 0;
  for (const line of lines) {
    const size = Buffer.byteLength(JSON.stringify(line));
    if (bytes + size > 16000 || groups.at(-1)!.length >= 35) {
      const old = groups.at(-1)!;
      const heading = old.at(-1)?.match(/^\*\*.*\*\*$/) ? old.pop() : undefined;
      groups.push(heading ? [heading] : []);
      bytes = heading ? Buffer.byteLength(JSON.stringify(heading)) : 0;
    }
    groups.at(-1)!.push(line);
    bytes += size;
  }
  return groups.map((g, i) => {
    const uuid = randomUUID(),
      marker = `纪要通知编号 ${uuid}`;
    return {
      uuid,
      marker,
      state: 'ready',
      card: card(
        `${updated ? '更新版 · ' : ''}${report.title}${groups.length > 1 ? ` (${i + 1}/${groups.length})` : ''}`,
        g,
        marker,
      ),
    };
  });
}

function briefParts(report: Report, updated: boolean, mention: boolean,followup:string): Part[] {
  const lines: string[] = [],
    pending: string[] = [];
  let n = 0,
    other = 0,
    otherHeader = false;
  for (const b of report.briefs!) {
    if (b.section === 'other' && !otherHeader) {
      lines.push('\n其他事项');
      otherHeader = true;
    }
    const owners =
      b.owners.length && mention && b.actionable
        ? b.owners.map(m => `<at user_id="${m.id}">${plainSafe(m.name)}</at>`).join('、')
        : plainSafe(b.ownerLabel);
    const suffix = owners ? ` ${owners}` : '';
    if (b.section === 'next') lines.push(`\n下一周总结：${owners || sentence(b.text) || '待确认'}`);
    else
      lines.push(
        `${b.section === 'other' ? `（${++other}）` : `${++n}. `}${plainSafe(b.project)}：${sentence(b.text)}。${suffix}`,
      );
    const issues = [...b.concerns, ...(mention ? b.memberConcerns : [])];
    if (issues.length) pending.push(`${plainSafe(b.project)}：${issues.map(sentence).join('；')}`);
  }
  if (pending.length) lines.push(`\n待确认：${pending.join(' / ')}`);
  if(followup)lines.push(plainSafe(followup));
  lines.push(`\n原文：${report.sourceUrl}\n周会：${report.weeklyUrl}`);
  const day = report.meetingDate?.slice(5).replace('-', '') || '';
  const title = day
    ? `【${/周会|组会/.test(report.title) ? '周会' : '会议'}】${day}核心会议纪要`
    : `【会议】${report.title.replace(/^智能纪要[：:]\s*/, '')}`;
  return plainTextParts(`${title}${updated ? '（更新版）' : ''}`, lines.join('\n'));
}
