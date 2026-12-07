import test from 'node:test';
import assert from 'node:assert/strict';
import {brandAccounts} from '../src/brand-accounts.js';
import {brandAnnouncements} from '../src/brand-announcements.js';
import {parseArticle} from '../src/article-evidence.js';
import {articleQuotes,validateSelection} from '../src/evidence-editor.js';

const profileHeader=name=>'<div class="profile"><span class="verify blue-v"></span><span class="name">'+name+'</span></div><div class="feed">';
const url='https://sina.cn/news/detail/123456789.html';
const date='2026-11-28';
const announcement='@爷爷不泡茶官方微博 x @以闪亮之名 联名草莓新品上线！';
const launch='⏰12月4日起，全国门店陆续上新，详情请见各店菜单。';
const body=announcement+'\n'+launch;
const post='<html><head><meta property="published_time" content="2026-11-28 10:35"/><title>草莓新品</title></head><body><div class="user-info"><span class="verified-badge blue-v"></span><div class="username"><span>爷爷不泡茶官方微博</span></div>微博认证：品牌公司</div><article>'+body.replace('\n','<br/>')+'</article><aside>其他品牌12月的资讯</aside></body></html>';
const source={...parseArticle(post,url),id:'s'};
const item={sourceId:'s',category:'tea',brand:'爷爷不泡茶',action:'品牌联名',quoteIds:['Q1','Q2']};
const validate=(i=item,s=source,d=date)=>validateSelection({items:[i]},[s],d);
test('official collab announcement and future launch survive together with the original date and scope',()=>{
  assert.equal(source.publishedAt,date);
  assert.equal(source.officialAccount,'爷爷不泡茶官方微博');
  assert.equal(articleQuotes(source.body).length,2);
  assert.doesNotMatch(source.body,/其他品牌/);
  assert.match(validate().items[0].fact,/12月4日起，全国门店陆续上新/);
  assert.throws(()=>validate({...item,eventDate:'2026-12-04'}),/事件日期超出窗口/);
  assert.throws(()=>validate({...item,action:'新品上新'}),/日期窗口/);
  assert.throws(()=>validate(item,{...source,officialAccount:''}),/日期窗口/);
  assert.throws(()=>validate(item,{...source,body:body.replace('12月4日','10月4日')}),/日期窗口/);
  assert.throws(()=>validate({...item,excerpts:[{quoteId:'Q1',text:announcement},{quoteId:'Q2',text:'全国门店陆续上新'}]}),/日期窗口/);
  assert.match(validate(item,{...source,publishedAt:'2026-12-28',body:body.replace('12月4日','1月4日')},'2026-12-28').items[0].fact,/1月4日起/);
});
test('read only matching dated account posts, exclude blocked sources and discarded results',async()=>{
  const card=(id,day,author)=>'<a class="post-link" href="/news/detail/'+id+'.html"><article class="post"><div class="uname">'+author+'</div><div class="time">'+day+' 10:35</div><div class="post-text">'+announcement+'</div></article></a>';
  const official='爷爷不泡茶官方微博';
  const page=profileHeader(official)+card('123456789',date,official)+card('1','2026-11-29',official)+card('2',date,'读者')+card('3','2026-11-20',official);
  const opts={accounts:[brandAccounts.find(p=>p.brand==='爷爷不泡茶')],startDate:'2026-11-25',today:date,preferences:{},excludeUrls:[],trace:()=>{},read:async()=>({text:page})};
  assert.deepEqual((await brandAnnouncements(date,opts)).map(row=>row.url),[url]);
  assert.deepEqual(await brandAnnouncements(date,{...opts,excludeUrls:[url]}),[]);
  assert.deepEqual(await brandAnnouncements(date,{...opts,read:async()=>({text:page.replace('verify blue-v','verify yellow-v')})}),[]);
  assert.deepEqual(await brandAnnouncements(date,{...opts,preferences:{blockedSources:['sina.cn']}}),[]);
  assert.deepEqual(await brandAnnouncements(date,{...opts,read:async()=>{throw Error('offline')}}),[]);
  let attempts = 0;
  const unstable = async()=>{if (++attempts === 1) throw Error('socket hang up'); return {text:page};};
  assert.deepEqual((await brandAnnouncements(date,{...opts,read:unstable})).map(row=>row.url),[url]);
  assert.equal(attempts,2);
});

test('official links still reach verification after a failed search ranking',async()=>{
  const {discoverDailyDeepseek}=await import('../src/deepseek-discovery.js');
  const lead={title:announcement,category:'tea',publishedAt:date,url};
  const result=await discoverDailyDeepseek(date,{
    apiKey:'fixture',baseUrl:'https://api.deepseek.com',log:()=>{},
    readAccountFeed:async()=>[lead],
    fetchImpl:async()=>({ok:true,json:async()=>({results:[{title:'其他新闻',url:'https://example.com/news/story'}]})}),
    generate:async()=>{throw Error('incomplete response')}
  });
  assert.deepEqual(result.candidates,[lead]);assert.ok(result.context.includes(url));
});

test('official product announcements use verified spans when the editor omits or paraphrases the quote',async()=>{
  const {filterSelection}=await import('../src/evidence-editor.js');
  const postSource={...source,title:'爷爷不泡茶 x 以闪亮之名联名草莓新品'};
  for(const items of [[],[{...item,excerpts:[{quoteId:'Q1',text:'虚构的新品名称'}]}]]){
    const filtered=filterSelection({items},[postSource],date);
    const {fact}=validateSelection(filtered.selection,[postSource],date).items[0];
    assert.match(fact,/以闪亮之名/);assert.match(fact,/12月4日起，全国门店陆续上新/);
    assert.doesNotMatch(fact,/虚构|详情请见/);
  }
  assert.throws(()=>filterSelection({items:[]},[{...postSource,officialAccount:''}],date));
});

test('all configured publishers are checked, brand slots alternate and parent accounts only contribute coffee news',async()=>{
  const accounts=brandAccounts.filter(p=>['古茗','瑞幸咖啡','麦咖啡','林里','LINLEE林里'].includes(p.brand));
  const calls=[];
  const opts={accounts,today:date,startDate:'2026-11-25',preferences:{},excludeUrls:[],trace:()=>{},read:async feed=>{
    const a=accounts.find(a=>feed.endsWith('/'+a.uid));calls.push(a.brand);
    if(a.brand==='LINLEE林里')throw Error('offline');
    const card=(id,news)=>'<a class="post-link" href="/news/detail/'+id+'.html"><article><div class="uname">'+a.account+'</div><div class="time">'+date+' 10:35</div><div class="post-text">'+news+'</div></article></a>';
    if(a.brand==='麦咖啡')return {text:profileHeader(a.account)+card(31,'新品汉堡')+card(32,'McCafé联名新品12月4日开售')};
    const base=a.brand==='古茗'?10:20;
    return {text:profileHeader(a.account)+card(base+1,'新品联名12月4日开售')+card(base+2,'新品返场')};
  }};
  const leads=await brandAnnouncements(date,opts);
  assert.equal(new Set(calls).size,accounts.length);
  assert.deepEqual(leads.slice(0,3).map(p=>p.url.match(/(\d+)\.html/)[1]).sort(),['11','21','32']);
  assert.ok(!leads.some(p=>p.url.endsWith('/31.html')));
  assert.equal(brandAccounts.length,new Set(brandAccounts.map(p=>p.uid)).size);
});

test('verified account names without the 官方微博 suffix can substantiate a dated launch',async()=>{
  const {filterSelection}=await import('../src/evidence-editor.js');
  const body='@楽楽茶LELECHA x @合作方 联名草莓新品上线！\n'+launch;
  const source={id:'s',title:'乐乐茶联名新品',publishedAt:date,body,officialAccount:'楽楽茶LELECHA'};
  const {selection}=filterSelection({items:[]},[source],date);
  assert.equal(selection.items[0].brand,'乐乐茶');
});

test('large official feeds leave room for independent industry and FMCG sources',async()=>{
  const {discoverDailyDeepseek}=await import('../src/deepseek-discovery.js');
  const official=Array.from({length:38},(_,i)=>({title:'官宣',url:'https://sina.cn/news/detail/'+i+'.html',category:'tea'}));
  const other='https://example.com/news/market';
  const result=await discoverDailyDeepseek(date,{
    apiKey:'fixture',baseUrl:'https://api.deepseek.com',log:()=>{},readAccountFeed:async()=>official,
    fetchImpl:async()=>({ok:true,json:async()=>({results:[{title:'快消新品',url:other}]})}),
    generate:async()=>'{"items":[{"id":"R1","category":"fmcg"}]}'
  });
  assert.equal(result.candidates[1].url,other);
  assert.equal(result.candidates.length,39);
});
