import { assertPublicUrl } from './article-evidence.js';
import { taskFetch, taskSignal, logEvent, ServiceError } from './runtime-control.js';

// Optional last reader for the explicit DeepSeek route. Search summaries and
// model-invented metadata are never accepted as original article content.
export async function readDeepseekPage(url, { apiKey, baseUrl, fetchImpl = taskFetch, signal = taskSignal(), log = logEvent } = {}) {
  assertPublicUrl(url);
  if (!apiKey || !/^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/.test(baseUrl || '')) throw new Error('DeepSeek读取需要官方DeepSeek地址及对应API Key');
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(30000);
  const response = await fetchImpl('https://api.deepseek.com/v1/tools/fetch', {
    method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new ServiceError('article', `DeepSeek读取 HTTP ${response.status}`, { status: response.status });
  const data = await response.json();
  if (typeof data.title !== 'string' || typeof data.content !== 'string' || data.content.length > 2_000_000) throw new Error('DeepSeek原文响应格式无效或过大');
  // Decode Markdown escapes before the normal article parser. Publication
  // dates must still be present in the retrieved page near its title/byline.
  const content = data.content.replace(/\\([\\`*_{}\[\]()#+\-.!|:/>])/g, '$1');
  const text = `Title: ${data.title.replace(/[\r\n]/g, ' ').slice(0, 500)}\nMarkdown Content:\n${content}`;
  log('daily_deepseek_fetch_complete', { host: new URL(url).hostname, contentChars: content.length });
  return { text, url };
}
