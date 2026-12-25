import {coverageGap} from './deepseek-discovery.js';
import {contentWritesAllowed,withoutContentWrites} from './content-context.js';
import {createDiscoveryTrace} from './discovery-trace.js';
import fs from 'node:fs';
import path from 'node:path';
import { atomicJson, shiftDate, beijingDate } from './job-ledger.js';
import { scopeKey, emptyPreferences, preferenceFingerprint, prioritizeEvidence } from './preferences.js';
import { buildEvidencePrompt, parseSelection, filterSelection, validateSelection, renderEvidenceReport } from './evidence-editor.js';
import { buildSummaryPrompt, parseSummary, validateSummary } from './daily-summary.js';
import { excludeDelivered } from './report-history.js';
import { ServiceError, taskSignal, logEvent } from './runtime-control.js';
import { assertConsumerReportQuality } from './safety.js';
import { DailyEditions } from './daily-editions.js';
export const REPORT_VERSION='v22';
export const CURRENT_REPORT_TTL=30*60000;
export function reportTtl(endDate,now=Date.now()) {return endDate>=beijingDate(now)?CURRENT_REPORT_TTL:7*86400000;}
export class EvidenceReports {
  constructor({dir,discover,collect,edit,profile,now=Date.now,log=logEvent}) {Object.assign(this,{dir,discover,collect,edit,profile,now,log});this.editions=new DailyEditions({dir,now});}
  flightKey(request) {return request.isRange?this.key(request):this.editions.key(request);}
  key({startDate,endDate,isRange,preferences=emptyPreferences(),history={fingerprint:'manual'}}) {return `${isRange?'range':'daily'}-${startDate}-${endDate}.${REPORT_VERSION}.${scopeKey(this.profile)}.${preferenceFingerprint(preferences)}.${history.fingerprint||'manual'}`;}
  file(request) {return path.join(this.dir,this.key(request)+'.json');}
  read(request) {
    try {
      const packet=JSON.parse(fs.readFileSync(this.file(request),'utf8'));
      if(typeof packet.report!=='string'||!packet.report.trim()||!Array.isArray(packet.items)||!Number.isFinite(packet.createdAt))return null;
      if(packet.version!==REPORT_VERSION || packet.createdAt>this.now() || this.now()-packet.createdAt>=reportTtl(request.endDate,this.now()))return null;
      if(!packet.noNewItems)assertConsumerReportQuality(packet.report,request.endDate,Math.max(0,Math.round((Date.parse(request.endDate)-Date.parse(request.startDate))/86400000)));
      return packet;
    } catch{return null;}
  }
  async get(request) {
    const {startDate,endDate,isRange=false,preferences=emptyPreferences(),history={items:[]},refresh=false}=request;
    if(!isRange&&!refresh) {
      const issue=this.editions.read(request)||(contentWritesAllowed()?this.editions.importLegacy(request):null);
      if(issue){this.log('daily_edition_hit',{startDate,endDate,revision:issue.editionRevision});return issue;}
    }
    if(!refresh){const hit=this.read(request);if(hit){this.log('evidence_report_cache_hit',{startDate,endDate});return isRange||!contentWritesAllowed()?hit:this.editions.publish(request,hit);}}
    const trace=createDiscoveryTrace(this.dir,endDate,this.log);
    trace('start',{startDate,endDate,isRange,refresh});
    const opts={startDate,isRange,preferences};
    let evidence=[],selection=null,items=[],rejected=[],duplicates=[],supplemented=false,supplementError=false;
    const select=async()=>{
      if(!evidence.length)return;
      trace('editing',{sourceIds:evidence.map(e=>e.id)});
      let edited;
      let editorialAttempts=0;
      try { edited=await this.edit(buildEvidencePrompt(endDate,evidence,opts),raw=>{
        const filtered=filterSelection(parseSelection(raw),evidence,endDate,opts);
        // Give the existing one-shot JSON repair the concrete editing errors;
        // on its second pass keep valid news instead of losing the whole issue.
        const repairable=filtered.rejected.filter(r=>/短摘录|140字|主体不在|同一文章重复/.test(r.reason));
        if(editorialAttempts++===0 && repairable.length)throw new Error('请修正以下条目的短摘录，保留已通过条目：'+JSON.stringify(repairable));
        return filtered;
      },'edit'); }
      catch(error){trace('edit_error',{stageName:error.stage||'generation'});if(error.stage!=='quality')throw error;this.log('selection_empty',{startDate,endDate});return;}
      rejected=edited.rejected;selection=edited.selection;
      if(history.items?.length) {
        const filtered=excludeDelivered(selection,evidence,history.items,validateSelection,endDate,opts);
        selection=filtered.selection;duplicates=filtered.duplicates;
      }
      items=selection.items.length?validateSelection(selection,evidence,endDate,opts).items:[];
      const decisions = new Map(rejected.map(r=>[r.sourceId,{status:'rejected',reason:r.reason}]));
      for (const sourceId of duplicates) decisions.set(sourceId,{status:'previously_delivered'});
      for (const item of items) decisions.set(item.sourceId,{status:'selected'});
      trace('edit_decisions',{items:evidence.map(e=>({sourceId:e.id,...(decisions.get(e.id)||{status:'not_selected_by_editor'})}))});
    };
    const gather=async(supplemental,missing=[],gap)=>{
      trace('pass',{supplemental,missing});
      const discovery=await this.discover(endDate,{trace,startDate,preferences,supplemental,missing,gap,excludeUrls:evidence.map(e=>e.url)});
      const added=await this.collect(discovery.context,endDate,{trace,startDate,allowEmpty:true,refresh:refresh || endDate>=beijingDate(this.now())});
      const known=new Set(evidence.map(e=>e.url));const unique=added.filter(e=>!known.has(e.url));
      const ids=new Set(evidence.map(e=>e.id));
      for(const row of unique) {
        let n=ids.size+1;
        while(ids.has(row.id))row.id='E'+n++;
        ids.add(row.id);
      }
      const keep=new Set(items.map(i=>i.sourceId));
      evidence=prioritizeEvidence([...evidence,...unique],preferences)
        .sort((a,b)=>Number(keep.has(b.id))-Number(keep.has(a.id))).slice(0,48);
      this.log(supplemental?'supplement_collected':'primary_collected',{startDate,endDate,candidates:discovery.candidates?.length,added:unique.length,evidence:evidence.length});
      return unique.length;
    };
    await gather(false);await select();
    const missing=['tea','fmcg'].filter(c=>!items.some(i=>i.category===c));
    const gap=coverageGap(items,preferences);
    const needsFocus=!isRange && (gap.brands.length || gap.topics.length);
    if(items.length<6 || missing.length || needsFocus) {
      supplemented=true;
      const previous={selection,items,rejected,duplicates,evidence};
      try { const added=await gather(true,missing,gap);
        if(added) {
          await select();
          // A second pass must never drop an already verified item.
          if(previous.items.some(old=>!items.some(i=>i.sourceId===old.sourceId))) {
            const extra=selection?.items?.filter(i=>!previous.items.some(old=>old.sourceId===i.sourceId))||[];
            selection=structuredClone(previous.selection);items=previous.items;
            for(const item of extra) {
              const next={...selection,items:[...selection.items,item]};
              try { const checked=validateSelection(next,evidence,endDate,opts);items=checked.items;selection=next; }
              catch { /* duplicate, category or length cap */ }
            }
          }
        } }
      catch(error) {
        taskSignal()?.throwIfAborted();
        if(!previous.items.length)throw error;
        ({selection,items,rejected,duplicates,evidence}=previous);supplementError=true;
        this.log('supplement_failed_preserved_verified_items',{stage:error.stage||'generation'});
      }
    }
    let summary=null,report,noNewItems=false;
    if(!items.length) {
      if(duplicates.length && evidence.length) {
        noNewItems=true;
        report=`消费日报｜${endDate}\n本期暂无新增资讯。`;
      } else throw new ServiceError('quality','补搜后仍没有通过原文、日期和分类校验的资讯');
    }else{
      summary=await this.edit(buildSummaryPrompt(items,isRange?`${startDate}至${endDate}`:endDate),raw=>validateSummary(parseSummary(raw),items),'summary');
      report=renderEvidenceReport(selection,evidence,endDate,summary,opts);
      assertConsumerReportQuality(report,endDate,Math.max(0,Math.round((Date.parse(endDate)-Date.parse(startDate))/86400000)));
    }
    const packet={version:REPORT_VERSION,createdAt:this.now(),startDate,endDate,isRange,report,selection,summary,items,rejected,duplicates,supplemented,supplementError,noNewItems};
    if(contentWritesAllowed())atomicJson(this.file(request),packet);
    trace('report_ready',{selected:items.map(i=>i.sourceId)});
    this.log('evidence_report_complete',{startDate,endDate,selected:items.length,duplicates:duplicates.length,supplemented});
    return isRange||!contentWritesAllowed()?packet:this.editions.publish(request,packet,{replace:refresh});
  }
}
export function dailyRequest(date,options={}) {return {startDate:shiftDate(date,-3),endDate:date,isRange:false,...options};}
