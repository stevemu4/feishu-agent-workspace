import {
  mkdirSync,
  readFileSync,
  openSync,
  writeFileSync,
  fsyncSync,
  closeSync,
  renameSync,
  unlinkSync,
  existsSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { State } from './types.ts';
export class Store {
  state: State;
  file: string;
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.file = join(directory, 'state.json');
    if (existsSync(this.file)) {
      const value = JSON.parse(readFileSync(this.file, 'utf8'));
      if (value.version !== 1 || !value.bindings || !value.jobs || !value.events)
        throw new Error('状态文件结构损坏，已停止；请从备份恢复，禁止清空后重发。');
      this.state = value;
    } else this.state = { version: 1, bindings: {}, jobs: {}, events: {} };
  }
  save(): void {
    const temp = this.file + '.' + randomUUID() + '.tmp';
    const fd = openSync(temp, 'wx', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(this.state));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, this.file);
    const dir = openSync(join(this.file, '..'), 'r');
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  }
}
export function acquireLock(directory: string): () => void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'process.lock');
  const token = randomUUID();
  try {
    const fd = openSync(path, 'wx', 0o600);
    writeFileSync(fd, JSON.stringify({ pid: process.pid, token }));
    closeSync(fd);
  } catch (e: any) {
    if (e.code !== 'EEXIST') throw e;
    let old: any;
    try {
      old = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      throw new Error('进程锁未就绪或损坏，请检查已有实例。');
    }
    let alive = true;
    try {
      process.kill(old.pid, 0);
    } catch (err: any) {
      if (err.code === 'ESRCH') alive = false;
    }
    if (alive || Date.now() - statSync(path).mtimeMs < 1000) throw new Error('另一个会议助手实例正在运行。');
    // Only one contender may remove an unchanged stale lock.
    const stale = path + '.stale';
    let claim: number;
    try {
      claim = openSync(stale, 'wx', 0o600);
    } catch {
      throw new Error('另一个实例正在恢复进程锁。');
    }
    try {
      if (readFileSync(path, 'utf8') !== JSON.stringify(old)) throw new Error('进程锁已变化');
      unlinkSync(path);
    } finally {
      closeSync(claim);
      unlinkSync(stale);
    }
    return acquireLock(directory);
  }
  return () => {
    try {
      if (JSON.parse(readFileSync(path, 'utf8')).token === token) unlinkSync(path);
    } catch {}
  };
}
