import fs from 'node:fs';
import path from 'node:path';

export function appendWeiboSnapshot(historyDir, capturedAt, items) {
  const normalizedItems = normalizeWeiboSnapshotItems(items);
  if (!normalizedItems.length) throw new Error('微博热搜快照没有可用条目');

  const date = beijingDateString(capturedAt);
  fs.mkdirSync(historyDir, { recursive: true });
  fs.appendFileSync(
    path.join(historyDir, `${date}.jsonl`),
    `${JSON.stringify({ capturedAt: new Date(capturedAt).toISOString(), items: normalizedItems })}\n`,
  );
  return { date, count: normalizedItems.length };
}

export function normalizeWeiboSnapshotItems(items) {
  const seen = new Set();
  return (Array.isArray(items) ? items : [])
    .map((item, index) => ({
      title: String(item?.title || '').replace(/\s+/g, ' ').trim(),
      url: String(item?.url || '').trim(),
      rank: Math.max(1, Number(item?.rank || index + 1)),
      heat: Math.max(0, Number(item?.heat || 0)),
    }))
    .filter((item) => {
      if (!item.title || !/^https?:\/\//.test(item.url) || seen.has(item.title)) return false;
      seen.add(item.title);
      return true;
    })
    .slice(0, 50);
}

export function loadWeiboSummary(historyDir, date, limit = 5) {
  const file = path.join(historyDir, `${date}.jsonl`);
  if (!fs.existsSync(file)) {
    return { date, snapshotCount: 0, firstCapturedAt: '', lastCapturedAt: '', topics: [] };
  }

  const snapshots = fs.readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const value = JSON.parse(line);
        return value?.capturedAt && Array.isArray(value?.items) ? [value] : [];
      } catch {
        return [];
      }
    });
  return summarizeWeiboSnapshots(snapshots, date, limit);
}

export function summarizeWeiboSnapshots(snapshots, date, limit = 5) {
  const aggregate = new Map();
  const sorted = [...(Array.isArray(snapshots) ? snapshots : [])]
    .filter((snapshot) => snapshot?.capturedAt && Array.isArray(snapshot?.items))
    .sort((a, b) => String(a.capturedAt).localeCompare(String(b.capturedAt)));

  for (const snapshot of sorted) {
    for (const item of normalizeWeiboSnapshotItems(snapshot.items)) {
      const current = aggregate.get(item.title) || {
        title: item.title,
        url: item.url,
        appearances: 0,
        bestRank: Number.POSITIVE_INFINITY,
        rankTotal: 0,
        peakHeat: 0,
        firstSeenAt: snapshot.capturedAt,
        lastSeenAt: snapshot.capturedAt,
      };
      current.appearances += 1;
      current.bestRank = Math.min(current.bestRank, item.rank);
      current.rankTotal += item.rank;
      current.peakHeat = Math.max(current.peakHeat, item.heat);
      current.lastSeenAt = snapshot.capturedAt;
      aggregate.set(item.title, current);
    }
  }

  const topics = [...aggregate.values()]
    .map((item) => ({
      ...item,
      averageRank: Number((item.rankTotal / item.appearances).toFixed(1)),
    }))
    .sort((a, b) => {
      if (b.appearances !== a.appearances) return b.appearances - a.appearances;
      if (a.bestRank !== b.bestRank) return a.bestRank - b.bestRank;
      return b.peakHeat - a.peakHeat;
    })
    .slice(0, Math.max(1, Number(limit) || 5));

  return {
    date,
    snapshotCount: sorted.length,
    firstCapturedAt: sorted[0]?.capturedAt || '',
    lastCapturedAt: sorted.at(-1)?.capturedAt || '',
    topics,
  };
}

export function buildWeiboHistorySection(summary) {
  const date = summary?.date || '';
  if (!summary?.snapshotCount || !summary?.topics?.length) {
    return [
      `📈 昨日微博热搜回顾｜${date}`,
      '① 本机尚无该日微博热搜快照，因此不输出伪造的历史榜单；已启用定时留存，积累满一天后将按持续度与最高排名回顾。',
    ].join('\n');
  }

  const observedAt = `${formatBeijingTime(summary.firstCapturedAt)}—${formatBeijingTime(summary.lastCapturedAt)}`;
  const topicLines = summary.topics.map((topic, index) => {
    const marker = ['①', '②', '③', '④', '⑤'][index] || `${index + 1}.`;
    const heatText = topic.peakHeat > 0 ? `，峰值热度 ${Math.round(topic.peakHeat)}` : '';
    return `${marker}【${topic.title}】[热度回顾] 在 ${summary.snapshotCount} 次本机快照中出现 ${topic.appearances} 次，最好排名第 ${topic.bestRank}${heatText}｜[来源](${topic.url})`;
  });
  return [
    `📈 昨日微博热搜回顾｜${date}`,
    `数据说明：本机观测 ${summary.snapshotCount} 次（${observedAt}），反映持续热度，不代表微博官方全天完整榜单。`,
    ...topicLines,
  ].join('\n');
}

export function pruneWeiboHistory(historyDir, keepDays = 14, now = Date.now()) {
  if (!fs.existsSync(historyDir)) return 0;
  const cutoff = now - Math.max(1, Number(keepDays) || 14) * 86400000;
  let removed = 0;
  for (const name of fs.readdirSync(historyDir)) {
    if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)) continue;
    const file = path.join(historyDir, name);
    if (fs.statSync(file).mtimeMs < cutoff) {
      fs.unlinkSync(file);
      removed += 1;
    }
  }
  return removed;
}

function beijingDateString(value) {
  const date = new Date(new Date(value).getTime() + 8 * 60 * 60 * 1000);
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

function formatBeijingTime(value) {
  if (!value) return '未知';
  const date = new Date(new Date(value).getTime() + 8 * 60 * 60 * 1000);
  return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
}
