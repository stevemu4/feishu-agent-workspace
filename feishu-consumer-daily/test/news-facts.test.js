import test from 'node:test';
import assert from 'node:assert/strict';
import {articleQuotes, filterSelection, parseSelection, renderEvidenceReport, validateSelection} from '../src/evidence-editor.js';
import {assertConsumerReportQuality} from '../src/safety.js';
import {brandAnnouncements} from '../src/brand-announcements.js';

const date='2026-12-27';
const tags='#1点点# #一点点# #大橘大绿# #1点点新品#';
const good='1点点推出「大橘大绿」，仅限上海部分门店试销。';
const source=(body,id='E1')=>({body,id,publishedAt:date,url:'https://example.com/news/'+id});
const item={sourceId:'E1',brand:'1点点',category:'tea',action:'新品上新',productName:'大橘大绿'};
const line=(text,action='新品上新')=>'①【1点点】'+action+'：'+text+'｜[来源](https://example.com/news/1)';
const check=(fact,patch={})=>validateSelection(parseSelection(JSON.stringify({items:[{...item,fact,...patch}]})),[source(fact)],date);

test('topic strings never become quotes, legacy facts or publishable rows',()=>{
  for(const noise of [tags,tags.replaceAll('#','＃'),tags.replaceAll(' ',''),'🍊 '+tags+' 🎉',' #1点点 #一点点 #大橘大绿 #1点点新品']) {
    assert.deepEqual(articleQuotes(noise),[]);
    assert.throws(()=>check(noise,{action:'品牌动态'}));
    for(const action of ['新品上新','品牌动态']) assert.throws(()=>assertConsumerReportQuality(line(noise+'。',action),date),/话题|标签/);
  }
  assert.throws(()=>assertConsumerReportQuality(line('2026-12-26报道，'+tags+'。'),date));
  assert.throws(()=>assertConsumerReportQuality(line(tags).replace('新品上新：',''),date));
  assert.throws(()=>assertConsumerReportQuality(line(tags+' 暂无可靠数据'),date));
  assert.doesNotThrow(()=>assertConsumerReportQuality(line(good).replace('/1)', '/1#article)'),date));
});

test('extract a contiguous sentence beside tags and keep scope, date and qualifiers intact',()=>{
  for(const body of [tags+'\n'+good,good+' '+tags,tags+' '+good]) {
    const quotes=articleQuotes(body);
    assert.deepEqual(quotes,[{quoteId:'Q1',text:good}]);
    assert.ok(body.includes(quotes[0].text));
    const selection={items:[{...item,excerpts:quotes}]};
    assert.match(renderEvidenceReport(selection,[source(body)],date),/仅限上海部分门店试销/);
    assert.throws(()=>validateSelection({items:[{...item,excerpts:[{quoteId:'Q1',text:'1点点推出「大橘大绿」'}]}]},[source(body)],date),/限定词/);
  }
});

test('new product needs explicit launch and a concrete name in the retained text',()=>{
  for(const productName of [undefined,'','新品','1点点','另一款','仅限上海'])assert.throws(()=>check(good,{productName}),/产品名/);
  for(const fact of ['1点点「大橘大绿」参加全国门店本周抽奖活动。','1点点「大橘大绿」尚未上市，具体日期待定。','1点点「大橘大绿」上新了吗？快来猜一猜吧！','1点点「大橘大绿」新品福利上线，参与转发抽奖。']) {
    assert.throws(()=>check(fact),/上新/);
    assert.throws(()=>assertConsumerReportQuality(line(fact),date));
  }
  assert.throws(()=>check('1点点推出新品，全国各大门店同步上市。',{productName:'新品'}));
  assert.throws(()=>check('1点点推出新品，全国各大门店同步上市。'+tags));
  assert.doesNotThrow(()=>check(good));
  assert.doesNotThrow(()=>check('1点点「大橘大绿」回归，仅限上海部分门店供应。'));
});

test('reject a bad tea item without losing real FMCG news or leaving it in focus',()=>{
  const text='益禾堂零食铺新品「海苔豆腐脆」上新啦，限部分门店销售。';
  const evidence=[source(tags),source(text,'E2')];
  const result=filterSelection({items:[{...item,fact:tags},{...item,sourceId:'E2',brand:'益禾堂',productName:'海苔豆腐脆',category:'fmcg',fact:text}],focusId:'E1',followupIds:['E1']},evidence,date);
  assert.equal(result.selection.focusId,'E2');
  assert.deepEqual(result.selection.followupIds,[]);
  const report=renderEvidenceReport(result.selection,evidence,date);
  assert.match(report,/茶饮行业上新动态\n① 暂无可靠数据/);
  assert.match(report,/海苔豆腐脆/);
  assert.doesNotMatch(report,/1点点/);
  assertConsumerReportQuality(report,date);
});

test('account discovery ignores a launch keyword present only in a topic',async()=>{
  const card=(id,text)=>'<a class="post-link" href="/news/detail/'+id+'.html"><article><div class="uname">官方</div><div class="time">'+date+' 12:00</div><div class="post-text">'+text+'</div></article></a>';
  const page='<div class="profile"><span class="verify blue-v"></span><span class="name">官方</span></div><div class="feed">'+card(1,tags)+card(2,tags+' 1点点新品「大橘大绿」上市。');
  const results=await brandAnnouncements(date,{accounts:[{brand:'1点点',account:'官方',uid:'123'}],startDate:date,today:date,preferences:{blockedSources:[]},excludeUrls:[],trace:()=>{},read:async()=>({text:page})});
  assert.deepEqual(results.map(x=>x.url),['https://sina.cn/news/detail/2.html']);
});

test('short teaser without verified account or announcement cannot leave a topic list as the only evidence',()=>{
  const body=['还是那个熟悉的香气、','1点点【大橘大绿】🍊','📅 12月28日',tags+' #点门人集合# #1点点好喝好喝1点点#'].join('\n');
  assert.deepEqual(articleQuotes(body),[]);
  assert.throws(()=>filterSelection({items:[{...item,excerpts:[{quoteId:'Q1',text:tags}]}]},[source(body)],date),/没有通过/);
  assert.throws(()=>check('1点点推出「新品」，全国各大门店同步上市。',{productName:'「新品」'}),/产品名/);
});
