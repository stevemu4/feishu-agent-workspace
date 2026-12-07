import fs from 'node:fs';
import path from 'node:path';
import { redactSensitiveText } from '../src/safe-log.js';

const targets = process.argv.slice(2);
if (!targets.length) {
  targets.push(
    path.join(process.cwd(), 'runtime', 'launchd.out.log'),
    path.join(process.cwd(), 'runtime', 'launchd.err.log'),
  );
}

let changedFiles = 0;
for (const file of targets) {
  if (!fs.existsSync(file)) continue;
  const original = fs.readFileSync(file, 'utf8');
  const redacted = redactSensitiveText(original);
  if (redacted === original) continue;
  const temporary = `${file}.redacting`;
  fs.writeFileSync(temporary, redacted, { mode: 0o600 });
  fs.renameSync(temporary, file);
  changedFiles += 1;
}

console.log(`已脱敏日志文件：${changedFiles}`);
