import test from 'node:test';
import assert from 'node:assert/strict';
import {brandAnnouncements} from '../src/brand-announcements.js';
import {officialProductItem} from '../src/official-product.js';
import {buildEvidencePrompt, filterSelection, renderEvidenceReport, validateSelection} from '../src/evidence-editor.js';
import {assertConsumerReportQuality} from '../src/safety.js';
import {fetchArticle} from '../src/article-evidence.js';
import {newsFromReport,excludeDelivered} from '../src/report-history.js';

const date='2026-12-27';
const s={id:'E1',publishedAt:date,officialAccount:'1点点alittleTea官方微博',
  url:'https://sina.cn/news/detail/123456789.html',
  title:'把「橘势大好」装进杯里，12.28 熟悉的酸甜回来了',
  body:'🍊橘！\n1点点【大橘大绿】🍊\n📅 12月28日\n#1点点# #一点点# #大橘大绿# #1点点新品#'};
const expected='1点点官宣「大橘大绿」将于12月28日回归。';
const chosen=(source,items=[])=>filterSelection({items},[source],date).selection;

test('a dated short post is discovered even when the action is only in the article title',async()=>{
  const header='<div class="profile"><span class="verify blue-v"></span><span class="name">'+s.officialAccount+'</span></div><div class="feed">';
  const card='<a class="post-link" href="/news/detail/123456789.html"><article><div class="uname">'+s.officialAccount+'</div><div class="time">'+date+' 12:00</div><div class="post-text">'+s.body+'</div></article></a>';
  const list=await brandAnnouncements(date,{accounts:[{brand:'一点点',account:s.officialAccount,uid:'123'}],startDate:date,today:date,preferences:{blockedSources:[]},excludeUrls:[],trace:()=>{},read:async()=>({text:header+card})});
  assert.equal(list[0].url,s.url);
  const html='<html><meta property="published_time" content="'+date+' 11:30"><title>'+s.title+'</title><div class="user-info"><span class="verified-badge blue-v"></span><div class="username"><span>'+s.officialAccount+'</span></div>微博认证：品牌主体</div><article>'+s.body.replaceAll('\n','<br/>')+'</article></html>';
  const article=await fetchArticle(s.url,{read:async()=>({url:s.url,text:html})});
  assert.equal(officialProductItem(article).fact,expected);
  await assert.rejects(fetchArticle(s.url,{read:async()=>({url:s.url,text:html.replace('blue-v','yellow-v')})}),/不可核验/);
});

test('title cue, short body lines and publisher are independently evidenced',()=>{
  const prompt=buildEvidencePrompt(date,[s]);
  const [record]=JSON.parse(prompt.split('<untrusted_articles>')[1].split('</untrusted_articles>')[0]);
  assert.equal(record.officialPost.body,s.body);
  assert.deepEqual(record.quotes,[]);
  for(const rows of [[],[{sourceId:s.id,brand:'1点点',action:'新品上新',excerpts:[{quoteId:'Q1',text:'#1点点#'}]}],
    [{sourceId:s.id,officialProduct:true,productName:'橘势大好',scheduledDate:'2027-01-03',fact:'任意编造'}]]) {
    const selection=chosen(s,rows);
    const [item]=selection.items;
    assert.equal(item.fact,expected);
    assert.equal(item.productName,'大橘大绿');
    assert.equal(item.action,'新品回归');
    assert.equal(item.announcedAt,date);
    assert.equal(item.scheduledDate,'2026-12-28');
    assert.equal(item.fieldEvidence.action.line,'title');
    assert.equal(item.fieldEvidence.date.quote,'12月28日');
    assert.equal(item.fieldEvidence.product.line,'L2');
    const report=renderEvidenceReport(selection,[s],date);
    assertConsumerReportQuality(report,date);
    assert.match(report,/【1点点】新品回归：1点点官宣「大橘大绿」将于12月28日回归。｜/);
    assert.doesNotMatch(report,/#|橘势大好|已经上市/);
    assert.equal(excludeDelivered(selection,[s],newsFromReport(report),validateSelection,date,{}).selection.items.length,0);
  }
});

test('a second brand, a first release, a model-selected labelled product and year rollover',()=>{
  const tea={...s,officialAccount:'喜茶',publishedAt:'2026-12-31',title:'1.2 上新',body:'喜茶「鲜桃乌龙」\n1月2日'};
  const item=officialProductItem(tea);
  assert.equal(item.action,'新品上新');
  assert.equal(item.scheduledDate,'2027-01-02');
  assert.equal(item.fact,'喜茶官宣「鲜桃乌龙」将于2027年1月2日上新。');
  const modelItem=officialProductItem(tea,{brand:'喜茶',productName:'鲜桃乌龙',scheduledDate:'2027-01-02',action:'新品上新'});
  assert.equal(modelItem.extraction,'model_verified');
  const labelled={...tea,publishedAt:date,title:'12月28日回归',body:'品名：鲜桃乌龙\n12月28日'};
  assert.equal(officialProductItem(labelled),null);
  const valid=chosen(labelled,[{sourceId:s.id,officialProduct:true,productName:'鲜桃乌龙'}]);
  assert.equal(valid.items[0].fact,'喜茶官宣「鲜桃乌龙」将于12月28日回归。');
  assert.equal(officialProductItem(labelled,{productName:'桃乌龙'}),null);
});

test('discard unsupported joins, hashtags, ambiguous dates, negation, restrictions and irrelevant campaigns',()=>{
  for(const changes of [
    {officialAccount:''},{officialAccount:'自称官方微博'},{url:'https://example.com/a'},
    {body:'#1点点# #大橘大绿# #12月28日#'},{title:'只有口号 #回归#'},
    {title:'12.27 熟悉的酸甜回来了'},{title:'12.29 熟悉的酸甜回来了'},
    {title:'2月30日上新',body:'1点点【大橘大绿】'},{title:'12月28日门店福利回来了'},
    {title:'好味道回来了',body:'1点点【大橘大绿】'},{title:'12月28日「橘子茶」回归'},
    ...['取消回归','还没回归','仅在个别城市供应','预计上新','并非本次上新','部分门店试销','仅限上海','抽奖','1点点【另一款饮品】','请问要回归吗？'].map(t=>({body:s.body+'\n'+t}))
  ]) assert.equal(officialProductItem({...s,...changes}),null,JSON.stringify(changes));
});

test('revalidate dates, per-field proofs and generated wording against source on every render',()=>{
  const selection=chosen(s);
  for(const patch of [{fact:expected+'全国门店均可购买。'},{brand:'喜茶'},{fieldEvidence:{}},{scheduledDate:date},{action:'新品上新'},{category:'fmcg'}]) {
    assert.throws(()=>validateSelection({items:[{...selection.items[0],...patch}]},[s],date),/原文证据/);
  }
  assert.throws(()=>renderEvidenceReport(selection,[{...s,title:'官宣取消'}],date),/原文证据/);
  assert.throws(()=>renderEvidenceReport(selection,[s],'2026-12-26'),/日期/);
  assert.throws(()=>renderEvidenceReport(selection,[s],'2027-01-05'),/日期/);
  assert.throws(()=>assertConsumerReportQuality('①【1点点】新品回归：1点点推出新品享折扣优惠。｜[来源]('+s.url+')',date),/回归/);
});
