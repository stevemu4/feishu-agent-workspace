import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { contentWritesAllowed } from './content-context.js';
import { assertNoSecrets, redactSensitiveText, sanitizeReportUrls } from './safe-log.js';

// One file per generation attempt, including attempts interrupted before publication.
export function createDiscoveryTrace(reportDir, endDate, log) {
  if (!contentWritesAllowed()) return () => {};
  const id = randomUUID();
  const dir = path.join(reportDir, 'discovery-traces');
  const file = path.join(dir, `${endDate}.${id}.jsonl`);
  let unavailable = false;
  return (stage, details) => {
    if (unavailable) return;
    try {
      let line = JSON.stringify({ at: new Date().toISOString(), stage, ...details }, (_, value) =>
        typeof value === 'string' ? redactSensitiveText(sanitizeReportUrls(value)) : value);
      try { assertNoSecrets(line); } catch { line = JSON.stringify({stage, redacted:true}); }
      fs.mkdirSync(dir, {recursive:true, mode:0o700});
      fs.appendFileSync(file, line + '\n', {mode:0o600});
      if (stage === 'start') log('discovery_trace_started', {endDate, traceId:id});
    } catch (error) {
      unavailable = true;
      log('discovery_trace_unavailable', {endDate, code:error.code || 'write_error'});
    }
  };
}
