import { mkdir, appendFile } from 'node:fs/promises';
import path from 'node:path';

export class JsonlStore {
  constructor(filePath = './data/records.jsonl') {
    this.filePath = filePath;
  }

  async save(record) {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, `${JSON.stringify(record)}\n`, 'utf8');
  }
}
