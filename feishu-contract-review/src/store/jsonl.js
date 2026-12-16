import { mkdir, open } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';

export class JsonlStore {
  constructor(filePath = './data/records.jsonl') {
    this.filePath = filePath;
    this.writes = Promise.resolve();
  }

  save(record) {
    // Operations serialize even if a previous caller observed an error.
    const write = async () => {
      await mkdir(path.dirname(this.filePath), { recursive: true, mode:0o700 });
      const file = await open(this.filePath,'a',0o600);
      try {
        await file.writeFile(JSON.stringify(record)+'\n');
        await file.sync();
      } finally { await file.close(); }
    };
    this.writes = this.writes.then(write, write);
    return this.writes;
  }

  async pending(messageId,target) {
    const input=createReadStream(this.filePath,{encoding:'utf8'});
    let found;
    try {
      for await (const line of createInterface({input,crlfDelay:Infinity})) {
        if (!line.trim()) continue;
        const row=JSON.parse(line);
        if (row.messageId!==messageId || row.archive?.target!==target) continue;
        if (found || !row.archive.degraded || !Array.isArray(row.items)) throw Error('本地归档存在冲突');
        found=row;
      }
    } finally { input.destroy(); }
    if (!found) throw Error('未找到归档来源');
    return found;
  }
}
