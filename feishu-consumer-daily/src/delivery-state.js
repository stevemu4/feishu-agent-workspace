import fs from 'node:fs';
import path from 'node:path';

export function readDeliveredDate(filePath) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return typeof data?.deliveredDate === 'string' ? data.deliveredDate : '';
  } catch {
    return '';
  }
}

export function writeDeliveredDate(filePath, deliveredDate) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify({ deliveredDate })}\n`);
  fs.renameSync(tempPath, filePath);
}

// The Feishu SDK throws AxiosError for HTTP 4xx/5xx instead of resolving with
// `code`. A 4xx (other than 429) is a definite rejection: nothing was posted,
// so the job must not stay in the "delivery uncertain" state.
export function classifySendError(cause, makeError = (message) => new Error(message)) {
  const status = cause?.response?.status;
  if (!(status >= 400 && status < 500) || status === 429) return cause;
  const code = cause.response?.data?.code;
  const error = makeError(`飞书拒绝发送（HTTP ${status}, code=${code ?? 'missing'}）`, status);
  error.status = status;
  error.feishuCode = code;
  error.definiteFailure = true;
  return error;
}
