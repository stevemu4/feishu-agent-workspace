import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {deepseekQueries,discoverDailyDeepseek} from '../src/deepseek-discovery.js';
import {collectEvidence} from '../src/article-evidence.js';
import {createDiscoveryTrace} from '../src/discovery-trace.js';
import {withoutContentWrites} from '../src/content-context.js';

test('targeted launch discovery runs before supplementation and records all search decisions and article failures', async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'launch-trace-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const date='2026-11-24', trace=createDiscoveryTrace(dir,date,()=>{});
  const url='https://example.com/news/fruit';
  const queries=deepseekQueries(date);
  assert.ok(queries.some(q=>q.query.includes('喜茶') && q.query.includes('回归') && !q.query.includes('酷黑')));
  const result=await discoverDailyDeepseek(date,{trace,apiKey:'fixture',baseUrl:'https://api.deepseek.com',
    log:()=>{},generate:async()=>'{"items":[{"id":"R1","category":"tea"}]}',
    fetchImpl:async(_,opts)=>({ok:true,json:async()=>({results:JSON.parse(opts.body).query.startsWith('喜茶')?[
      {title:'喜茶酷黑莓桑回归',url:url+'?token=hidden'},
      {title:'重复报道',url},{title:'其他报道',url:url+'2'},
      {title:'首页',url:'https://example.com/'}
    ]:[]})})});
  assert.equal(result.candidates[0].title,'喜茶酷黑莓桑回归');
  await collectEvidence(result.context,date,{trace,allowEmpty:true,fetchArticleImpl:async()=>{throw Error('原文 HTTP 502')}});
  const traces=path.join(dir,'discovery-traces');
  const [file]=fs.readdirSync(traces);
  const text=fs.readFileSync(path.join(traces,file),'utf8');
  assert.doesNotMatch(text,/hidden/);
  const events=text.trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.find(e=>e.stage==='search_results').leads.map(l=>l.status),['submitted','duplicate_url','submitted','invalid_source']);
  assert.deepEqual(events.find(e=>e.stage==='shortlist').decisions.map(d=>d.status),['selected','not_selected_by_model']);
  assert.equal(events.at(-1).reason,'原文 HTTP 502');
  assert.equal(events.at(-1).url,url);
  withoutContentWrites(()=>createDiscoveryTrace(dir,date,()=>{})('start',{}));
  assert.equal(fs.readdirSync(traces).length,1);
});

test('a dated and attributed product card cannot lend its event date to other stories', async()=>{
  const {parseArticle}=await import('../src/article-evidence.js');
  const raw='Title: 成都门店活动汇总\nMarkdown Content:\n# 成都门店活动汇总\n喜茶测试果茶买一送一\n活动时间：2026年11月24日\n喜茶小程序购买「测试果茶」可参与该活动。\n该产品当季回归，门店使用鲜果制作。\n图源：喜茶\n另一品牌推出旧产品。';
  const url='https://mp.weixin.qq.com/s/shop';
  const card=parseArticle(raw,url);
  assert.equal(card.verifiedEventDate,'2026-11-24');
  assert.equal(card.publishedAt,'');
  assert.doesNotMatch(card.body,/另一品牌/);
  for(const broken of [raw.replace('图源：喜茶','图源：网友'),raw.replace('当季回归','正在销售'),raw.replace('2026年11月24日','11月24日')]){
    assert.equal(parseArticle(broken,url).verifiedEventDate,undefined);
    assert.equal(parseArticle(broken,url).publishedAt,'');
  }
});

test('an empty model shortlist still sends a brand relaunch lead to the evidence reader',async()=>{
  const entries=[];
  const result=await discoverDailyDeepseek('2026-11-24',{
    apiKey:'fixture',baseUrl:'https://api.deepseek.com',generate:async()=>'{"items":[]}',log:()=>{},
    trace:(stage,data)=>entries.push({stage,...data}),
    fetchImpl:async(_,opts)=>({ok:true,json:async()=>({results:JSON.parse(opts.body).query.startsWith('喜茶')?[
      {title:'门店活动汇总',snippet:'喜茶测试果茶当季回归',url:'https://example.com/merchant/launch'},
      {title:'喜茶门店买一送一',snippet:'今日领券',url:'https://example.com/offers/coupon'}
    ]:[]})})});
  assert.deepEqual(result.candidates.map(x=>x.url),['https://example.com/merchant/launch']);
  assert.deepEqual(entries.find(e=>e.stage==='shortlist').decisions.map(r=>r.status),['brand_lead_for_verification','not_selected_by_model']);
});
