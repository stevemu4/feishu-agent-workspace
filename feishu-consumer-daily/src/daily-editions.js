import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { atomicJson } from './job-ledger.js';
import { emptyPreferences, preferenceFingerprint } from './preferences.js';
import { assertConsumerReportQuality } from './safety.js';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const topics=packet=>packet.items.map(i=>[i.sourceId,i.source?.url,i.category]);

// An issue belongs to its date window and audience preferences. Model versions,
// cache TTLs and scheduled/manual entry points must not silently replace it.
export class DailyEditions {
  constructor({dir,now=Date.now}) {this.dir=dir;this.now=now;}
  key({startDate,endDate,preferences=emptyPreferences()}) {
    if(!/^\d{4}-\d{2}-\d{2}$/.test(startDate)||!/^\d{4}-\d{2}-\d{2}$/.test(endDate))throw new Error('日报日期无效');
    return `daily-${startDate}-${endDate}.${preferenceFingerprint(preferences)}`;
  }
  file(request) {return path.join(this.dir,'editions',this.key(request)+'.json');}
  validate(packet,request,{archiveOnly=false}={}) {
    if(!packet||packet.startDate!==request.startDate||packet.endDate!==request.endDate||packet.isRange||!Array.isArray(packet.items)||typeof packet.report!=='string'||!packet.report.trim()||!Number.isFinite(packet.createdAt)||packet.createdAt>this.now())throw new Error('日报定稿内容无效');
    if(!packet.report.startsWith(`消费日报｜${request.endDate}`))throw new Error('日报定稿标题日期不一致');
    if(!archiveOnly&&!packet.noNewItems)assertConsumerReportQuality(packet.report,request.endDate,Math.round((Date.parse(request.endDate)-Date.parse(request.startDate))/86400000));
    return packet;
  }
  readRecord(request,options) {
    let data;
    try {data=JSON.parse(fs.readFileSync(this.file(request),'utf8'));}
    catch(error) {if(error.code==='ENOENT')return null;throw new Error('本期日报定稿无法读取，已停止重新生成以免换稿');}
    if(data.schema!==1||data.key!==this.key(request)||!Number.isInteger(data.revision)||data.revision<1||data.digest!==digest(data.packet))throw new Error('本期日报定稿校验失败，已停止重新生成以免换稿');
    this.validate(data.packet,request,options);
    return data;
  }
  read(request) {return this.readRecord(request)?.packet||null;}
  importLegacy(request) {
    const prefix=`daily-${request.startDate}-${request.endDate}.`;
    const preferenceToken='.'+preferenceFingerprint(request.preferences||emptyPreferences())+'.';
    let names;
    try {names=fs.readdirSync(this.dir);}catch(error){if(error.code==='ENOENT')return null;throw error;}
    const candidates=[];
    for(const name of names.filter(n=>n.startsWith(prefix)&&n.includes(preferenceToken)&&n.endsWith('.json'))) {
      try {const packet=JSON.parse(fs.readFileSync(path.join(this.dir,name),'utf8'));this.validate(packet,request);candidates.push({name,packet});}catch{}
    }
    candidates.sort((a,b)=>a.packet.createdAt-b.packet.createdAt||a.name.localeCompare(b.name));
    return candidates.length?this.publish(request,candidates[0].packet):null;
  }
  publish(request,packet,{replace=false,kind='refresh'}={}) {
    this.validate(packet,request);
    // A stricter rule may invalidate a historical issue. Only an explicit
    // refresh can archive it, after checking integrity and validating the new copy.
    const previous=this.readRecord(request,{archiveOnly:replace && kind==='refresh'});
    if(previous&&!replace)return previous.packet;
    if(previous&&kind==='edit'&&JSON.stringify(topics(previous.packet))!==JSON.stringify(topics(packet)))throw new Error('文案修订必须保留原期全部选题、来源和顺序，不得增删替换新闻');
    if(previous&&kind==='supplement') {
      const next=topics(packet).map(t=>JSON.stringify(t));let cursor=0;
      for(const topic of topics(previous.packet)) {
        const at=next.indexOf(JSON.stringify(topic),cursor);
        if(at<0)throw new Error('补充新闻必须保留本期已有全部选题及顺序，不能用新条目替换旧条目');
        cursor=at+1;
      }
    }
    const revision=(previous?.revision||0)+1;
    const report=revision>1?packet.report.replace(/^消费日报｜[^\n]+/,`消费日报｜${request.endDate}（第${revision}版）`):packet.report;
    const saved={...packet,report,editionRevision:revision,editionKind:previous?kind:'initial'};
    const record={schema:1,key:this.key(request),revision,savedAt:this.now(),packet:saved,digest:digest(saved)};
    const file=this.file(request);
    if(previous) {
      atomicJson(path.join(this.dir,'editions','archive',`${this.key(request)}.r${previous.revision}.${randomUUID()}.json`),previous);
      atomicJson(file,record);
    } else {
      const temp=file+'.'+randomUUID()+'.candidate';
      atomicJson(temp,record);
      try {fs.linkSync(temp,file);}
      catch(error){if(error.code!=='EEXIST')throw error;return this.read(request);}
      finally{fs.rmSync(temp,{force:true});}
    }
    return saved;
  }
}
