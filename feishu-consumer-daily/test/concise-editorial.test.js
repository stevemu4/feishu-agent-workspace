import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { articleQuotes, validateSelection, renderEvidenceReport, compactExcerpts } from '../src/evidence-editor.js';
import { validateSummary } from '../src/daily-summary.js';
import { EvidenceReports, dailyRequest } from '../src/evidence-reports.js';
import { generateValidatedJson } from '../src/validated-json.js';
import { sameNews } from '../src/report-history.js';

const date = '2026-11-04';
const source = body => ({id:'E1',body,publishedAt:date,url:'https://example.com/news/1'});
const select = (body, excerpts) => ({items:[{sourceId:'E1',brand:'香飘飘',category:'fmcg',action:'新品上新',productName:body.match(/古方玉灵|古方饮品|桂花拿铁/)?.[0],excerpts:excerpts.map(text=>({quoteId:articleQuotes(body).find(q=>q.text.includes(text))?.quoteId,text}))}]});

test('shortening a delivered article does not resend it, but new prices are still new facts', () => {
  const old={brand:'星巴克',action:'新品上新',url:'https://example.com/news/1',fact:'星巴克推出5款太妃饮品，高蛋白版含20g乳蛋白，售价29元。'};
  const current={brand:'星巴克',action:'新品上新',source:{url:old.url},fact:'星巴克推出太妃高蛋白拿铁，含20g乳蛋白。'};
  assert.equal(sameNews(current,old),true);
  assert.equal(sameNews({...current,fact:current.fact+'售价19元。'},old),false);
  assert.equal(sameNews({...current,source:{url:'https://example.com/news/2'}},old),false);
});

test('财经网 controls are removed before quotes while the trial-sale limitation survives', () => {
  const body='香飘飘旧标题 * 正文 本文来源于财经网2026-11-02 17:45:03 打印| 字号： 香飘飘推出古方玉灵、古方六润两款新品，分别采用黑参玉灵膏、化橘红秋梨膏，目前整体仍处于试销阶段。';
  const quotes=articleQuotes(body);
  assert.equal(quotes.length,1);
  assert.ok(body.includes(quotes[0].text));
  assert.doesNotMatch(quotes[0].text,/打印|正文|本文来源/);
  const chosen=select(body,['香飘飘推出古方玉灵、古方六润两款新品','目前整体仍处于试销阶段。']);
  const report=renderEvidenceReport(chosen,[source(body)],date);
  assert.match(report,/两款新品；目前整体仍处于试销阶段/);
  assert.throws(()=>validateSelection(select(body,['香飘飘推出古方玉灵、古方六润两款新品']),[source(body)],date),/限定词/);
});

test('extractive compression rejects invented text, mid-word edits and lost qualifiers', () => {
  const body='香飘飘计划推出桂花拿铁等两款咖啡新品，目前仍处于试销阶段，不含额外糖浆。';
  const valid=select(body,['香飘飘计划推出桂花拿铁等两款咖啡新品，目前仍处于试销阶段，不含额外糖浆。']);
  assert.equal(validateSelection(valid,[source(body)],date).items.length,1);
  for(const text of ['香飘飘已推出桂花拿铁等两款咖啡新品。','推出桂花拿铁等两款咖啡新品','香飘飘计划推出桂花拿铁等两款咖啡新品']) {
    const invalid=structuredClone(valid);invalid.items[0].excerpts[0].text=text;
    assert.throws(()=>validateSelection(invalid,[source(body)],date));
  }
});

test('promotion can be omitted without losing price and stage, but cannot pass unchanged', () => {
  const body='香飘飘推出古方饮品，获得超高人气，售价12元，目前处于试销阶段。';
  const chosen=select(body,['香飘飘推出古方饮品','售价12元，目前处于试销阶段。']);
  const fact=validateSelection(chosen,[source(body)],date).items[0].fact;
  assert.match(fact,/售价12元/);assert.doesNotMatch(fact,/超高人气/);
  assert.throws(()=>validateSelection(select(body,[body]),[source(body)],date),/宣传话术/);
});

test('compression still checks the full source quote for old or future event dates', () => {
  const body='11月10日，香飘飘计划推出桂花拿铁等两款咖啡新品，目前仍处于试销阶段。';
  const chosen=select(body,['香飘飘计划推出桂花拿铁等两款咖啡新品，目前仍处于试销阶段。']);
  assert.throws(()=>validateSelection(chosen,[source(body)],date),/日期窗口/);
});

test('deletion-only model edits become exact spans without accepting invented words or losing trial status', () => {
  const body='香飘飘推出古方玉灵新品，分别采用黑参玉灵膏，对应温补的功效，目前整体仍处于试销阶段。';
  const item={sourceId:'E1',brand:'香飘飘',category:'fmcg',action:'新品上新',productName:'古方玉灵',excerpts:[{quoteId:'Q1',text:'香飘飘推出古方玉灵新品，分别采用黑参玉灵膏，目前整体仍处于试销阶段。'}]};
  const fixed=compactExcerpts(item,[source(body)],date);
  assert.equal(fixed.excerpts.length,2);
  for(const e of fixed.excerpts)assert.ok(body.includes(e.text));
  const fact=validateSelection({items:[fixed]},[source(body)],date).items[0].fact;
  assert.match(fact,/试销/);assert.doesNotMatch(fact,/功效/);
  const invented=structuredClone(item);invented.excerpts[0].text=invented.excerpts[0].text.replace('黑参','人参');
  assert.throws(()=>validateSelection({items:[compactExcerpts(invented,[source(body)],date)]},[source(body)],date),/连续原文/);
});

test('four summary fields remain mandatory and short with no routine sample disclaimer', () => {
  const items=[{sourceId:'E1',fact:'香飘飘推出古方饮品，目前处于试销阶段。'}];
  const row=text=>({text,sources:['E1']});
  const summary={focus:row('香飘飘先试销再推广，产品尚未进入大规模投放。'),observation:row('本期古方饮品仍在试销，销售反馈尚待确认。'),idea:row('可尝试先在少量门店测试新口味。'),followup:row('核实古方饮品何时扩大销售范围。')};
  assert.equal(Object.keys(validateSummary(summary,items)).length,4);
  assert.throws(()=>validateSummary({...summary,idea:undefined},items),/缺少/);
  assert.throws(()=>validateSummary({...summary,focus:row('产品情况'.repeat(20))},items),/45字/);
  assert.throws(()=>validateSummary({...summary,observation:row('本期样本有限，不宜外推到整个行业。')},items),/免责声明/);
  assert.throws(()=>validateSummary({...summary,focus:row('香飘飘以低价新品拉动到店，扩大销售规模。')},items),/推断到店/);
  assert.throws(()=>validateSummary({...summary,observation:row('香飘飘以冲调新品进入试销阶段，丰富产品选择。')},items),/未支持/);
});

test('report editing repairs a promotional excerpt once while keeping already valid news', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'concise-edit-'));
  try {
    const a=source('香飘飘推出古方饮品，目前整体仍处于试销阶段。');
    const b={...source('星巴克推出太妃榛果拿铁，获得超高人气，每杯含20g乳蛋白。'),id:'E2',url:'https://example.com/news/2'};
    const first={items:[{sourceId:'E1',brand:'香飘飘',category:'fmcg',action:'新品上新',productName:'古方饮品',quoteIds:['Q1']},{sourceId:'E2',brand:'星巴克',category:'tea',action:'新品上新',productName:'太妃榛果拿铁',quoteIds:['Q1']}]};
    const fixed=structuredClone(first);
    delete fixed.items[1].quoteIds;
    fixed.items[1].excerpts=[{quoteId:'Q1',text:'星巴克推出太妃榛果拿铁'},{quoteId:'Q1',text:'每杯含20g乳蛋白。'}];
    const summary=Object.fromEntries(Object.entries({focus:'星巴克在太妃口味中增加乳蛋白，延续原有风味。',observation:'星巴克推出新配方，香飘飘仍处试销阶段。',idea:'可尝试先在少量门店测试新品口味。',followup:'核实香飘飘何时扩大新品销售范围。'}).map(([key,text])=>[key,{text,sources:['E1','E2']}]))
    let attempts=0;
    const service=new EvidenceReports({dir,profile:'test',log:()=>{},discover:async()=>({context:''}),collect:async()=>[a,b],edit:async(prompt,validate,stage)=>generateValidatedJson(prompt,async current=>{
      if(stage==='summary')return JSON.stringify(summary);
      attempts++;
      if(attempts===2)assert.match(current,/E2.*宣传话术/);
      return JSON.stringify(attempts===1?first:fixed);
    },validate,{log:()=>{}})});
    const result=await service.get(dailyRequest(date));
    assert.equal(attempts,2);
    assert.equal(result.items.length,2);
    assert.doesNotMatch(result.report,/超高人气/);
    assert.match(result.report,/20g/);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('syndicated launches ignore punctuation, keep changed prices and release dates',()=>{
  const a={brand:'品牌甲',action:'新品上新',fact:'品牌甲推出「新品苹果茶」，12月26日全国上市，售价19元。'};
  const b={...a,fact:'品牌甲推出新品苹果茶，12月26日全国上市，售价19元'};
  assert.equal(sameNews(a,b),true);
  for(const fact of [b.fact.replace('19','29'),b.fact.replace('26日','27日')])assert.equal(sameNews(a,{...b,fact}),false);
});
test('coverage supplement targets watched brands and both launch actions',async()=>{
  const {deepseekQueries,coverageGap}=await import('../src/deepseek-discovery.js');
  const preferences={brands:['甲茶','乙茶'],preferredSources:[]};
  const gap=coverageGap([{brand:'甲茶',action:'新品上新'}],preferences);
  assert.deepEqual(gap.brands,['乙茶']);
  const queries=deepseekQueries(date,{supplemental:true,preferences,gap});
  assert.ok(queries.length<=4 && queries.some(q=>q.query.includes('乙茶')&&q.query.includes('联名')));
});

test('one article may launch distinct products with identical prices',()=>{
  const base={url:'https://example.com/p',brand:'品牌',action:'上新',fact:'上新「桃子茶」售价19元'};
  assert.equal(sameNews({...base,fact:'上新「苹果茶」售价19元'},base),false);
});
