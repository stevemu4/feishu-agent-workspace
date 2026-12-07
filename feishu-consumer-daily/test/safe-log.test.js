import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyReportFailure,
  formatErrorForLog,
  redactSensitiveText,
  summarizeReportFailures,
} from '../src/safe-log.js';

test('redacts bearer tokens and common secret fields', () => {
  const redacted = redactSensitiveText(
    "Authorization: Bearer Exampled682emnopqrstuvwxyz app_secret=secret-value",
  );
  assert.doesNotMatch(redacted, /Exampled682emnopqrstuvwxyz|secret-value/);
  assert.match(redacted, /\[REDACTED\]/);
});

test('formats errors without serializing request objects', () => {
  const error = new Error('request failed Bearer Exampled682emnopqrstuvwxyz');
  error.code = 'ECONNRESET';
  error.request = { headers: { Authorization: 'Bearer should-not-appear' } };
  const message = formatErrorForLog(error);
  assert.match(message, /ECONNRESET/);
  assert.doesNotMatch(message, /should-not-appear|Exampled682emnopqrstuvwxyz/);
});

test('classifies report failures without collapsing quality and search errors', () => {
  const quality = new Error('消费日报质量校验失败：同一来源被重复用于 6 条资讯');
  const search = new Error('搜索接口暂时不可用，所有检索请求都失败了');
  assert.equal(classifyReportFailure(quality).kind, 'quality');
  assert.equal(classifyReportFailure(search).kind, 'search');
  assert.equal(
    summarizeReportFailures([quality, quality, search]),
    '内容质量校验未通过×2（模型输出存在来源重复、链接不匹配或事实安全问题）；Tavily 检索失败×1（搜索请求超时或所有检索请求均未成功）',
  );
});

test('recognizes a Feishu delivery failure from its request URL', () => {
  const error = new Error('socket hang up');
  error.code = 'ECONNRESET';
  error.config = { url: 'https://open.feishu.cn/open-apis/im/v1/messages' };
  assert.equal(classifyReportFailure(error).kind, 'feishu');
});
