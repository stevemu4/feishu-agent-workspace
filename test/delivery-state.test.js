import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readDeliveredDate, writeDeliveredDate } from '../src/delivery-state.js';

test('persists the most recently delivered report date atomically', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'consumer-delivery-state-'));
  const file = path.join(dir, 'self-media.json');
  assert.equal(readDeliveredDate(file), '');
  writeDeliveredDate(file, '2026-08-13');
  assert.equal(readDeliveredDate(file), '2026-08-13');
  fs.rmSync(dir, { recursive: true, force: true });
});
