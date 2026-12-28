import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {parseReportCommand,parseDateRange,isValidDateRange} from '../src/commands.js';
import {PreferenceStore,parsePreferenceCommand,prioritizeEvidence,emptyPreferences} from '../src/preferences.js';
import {sameNews,newsFromReport,deliveredHistory} from '../src/report-history.js';
import {JobLedger} from '../src/job-ledger.js';
import {estimateUsage,UsageMeter} from '../src/usage.js';
import {deepseekQueries,buildDeepseekCandidates} from '../src/deepseek-discovery.js';
import {EvidenceReports,dailyRequest,CURRENT_REPORT_TTL} from '../src/evidence-reports.js';
import {validateSelection} from '../src/evidence-editor.js';
import {ConversationStore,selectConversationSources,messageInput,canManagePreferences,downloadMessageImage,answerFromSources} from '../src/conversation.js';
const temporary=fn=>async()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'daily-v20-'));try{return await fn(dir);}finally{fs.rmSync(dir,{recursive:true,force:true});}};
const monday=new Date('2026-10-19T01:00:00Z');
test('dates reject 30/zero/oversized days, Monday single-day week, previous week and explicit ranges win',()=>{
 assert.match(parseReportCommand('最近30天',monday).error,/1至14/);
 assert.match(parseReportCommand('最近0天',monday).error,/1至14/);
 assert.match(parseReportCommand('最近999999999999天',monday).error,/1至14/);
 assert.deepEqual(parseReportCommand('本周周报',monday),{kind:'range',startDate:'2026-10-19',endDate:'2026-10-19'});
 assert.deepEqual(parseReportCommand('上周周报',monday),{kind:'range',startDate:'2026-10-12',endDate:'2026-10-18'});
 assert.deepEqual(parseReportCommand('2026-10-01到2026-10-07周报',monday),{kind:'range',startDate:'2026-10-01',endDate:'2026-10-07'});
 assert.equal(parseReportCommand('来一份日报',monday).targetDate,'2026-10-18');
 assert.equal(parseReportCommand('今天日报',new Date('2026-10-19T16:01:00Z')).targetDate,'2026-10-20');
 assert.ok(parseReportCommand('2026-02-30日报',monday).error);
 assert.ok(parseReportCommand('2026-10-10到2026-10-01简报',monday).error);
 assert.equal(isValidDateRange(parseDateRange('最近1天',monday)),true);
});
test('preferences isolated by conversation and blocked domains excluded before reading',temporary(dir=>{
 const store=new PreferenceStore(dir);store.apply('private',parsePreferenceCommand('关注品牌 喜茶、瑞幸'));
 assert.deepEqual(store.get('group').brands,[]);
 assert.deepEqual(store.get('private').brands,['喜茶','瑞幸']);
 store.apply('private',parsePreferenceCommand('取消关注品牌 喜茶'));assert.deepEqual(store.get('private').brands,['瑞幸']);
 assert.ok(parsePreferenceCommand('屏蔽来源 https://foo.com/path').error);
 const preferences={...emptyPreferences(),blockedSources:['example.com']};
 assert.equal(buildDeepseekCandidates([{category:'tea',results:[{title:'新闻标题内容',url:'https://www.example.com/news/a'}]}],'2026-10-19',{preferences}).records.length,0);
 assert.deepEqual(prioritizeEvidence([{url:'https://example.com/a'},{url:'https://safe.com/a',title:'news',body:'body'}],preferences).map(x=>x.url),['https://safe.com/a']);
}));
test('group settings require verifiable administrator, private settings stay self managed',async()=>{
 const client={im:{v1:{chat:{get:async()=>({code:0,data:{owner_id:'owner',user_manager_id_list:['manager']}})}}}};
 assert.equal(await canManagePreferences(client,{chat_type:'group'},'visitor'),false);
 assert.equal(await canManagePreferences(client,{chat_type:'group'},'manager'),true);
 assert.equal(await canManagePreferences(client,{chat_type:'p2p'},'visitor'),true);
 client.im.v1.chat.get=async()=>{throw Error('missing permission');};assert.equal(await canManagePreferences(client,{chat_type:'group'},'manager'),false);
});
test('cross-day history only uses confirmed sends before requested day and preserves changed numeric facts',temporary(dir=>{
 const ledger=new JobLedger(path.join(dir,'jobs.json'));
 const report='消费日报｜2026-10-18\n🥤 茶饮行业上新动态\n①【喜茶】新品上新：喜茶推出新口味产品，本次售价19元，门店限量供应。｜[来源](https://example.com/news/a)';
 ledger.update('daily:2026-10-18:target',{kind:'daily',date:'2026-10-18',status:'sending',report});
 assert.equal(deliveredHistory(ledger,'target','2026-10-19').items.length,0);
 ledger.update('daily:2026-10-18:target',{status:'sent'});
 const history=deliveredHistory(ledger,'target','2026-10-19');assert.equal(history.items.length,1);
 assert.equal(deliveredHistory(ledger,'other','2026-10-19').items.length,0);
 assert.equal(deliveredHistory(ledger,'target','2026-10-18').items.length,0);
 const item=newsFromReport(report)[0];assert.equal(sameNews(item,item),true);assert.equal(sameNews(item,{...item,fact:item.fact.replace('19元','29元')}),false);
}));
test('pricing records actual local tokens, unknown usage unpriced, failures and expired prices not zeroed',temporary(dir=>{
 assert.equal(estimateUsage({kind:'chat',model:'deepseek-flash',ok:true}).lower,null);
 assert.equal(estimateUsage({kind:'chat',model:'deepseek-flash',ok:true,at:Date.parse('2026-12-01'),usage:{prompt_tokens:100,completion_tokens:20}}).lower,null);
 assert.equal(estimateUsage({kind:'search',ok:true,at:Date.parse('2026-10-20T12:00:00Z')}).lower,.005);
 const meter=new UsageMeter(dir);meter.record({kind:'chat',model:'deepseek-flash',ok:true,at:Date.parse('2026-10-20'),usage:{prompt_tokens:1000,prompt_cache_hit_tokens:200,completion_tokens:100}});meter.record({kind:'search',ok:false,at:Date.parse('2026-10-20')});
 const result=meter.summary('2026-10-20','2026-10-20');assert.equal(result.calls,2);assert.equal(result.unpriced,1);assert.equal(result.inputTokens,1000);assert.ok(result.upperCny>result.lowerCny);assert.ok(result.lowerCny>0);
 assert.doesNotMatch(fs.readFileSync(path.join(dir,'2026-10-20.jsonl'),'utf8'),/api_key|Bearer/);
}));
const article={id:'E1',title:'喜茶新品',url:'https://example.com/news/1',publishedAt:'2026-10-12',body:'10月12日，喜茶推出桂花新品饮料，覆盖指定门店并提供清晰的菜单说明。'};
const selection={items:[{sourceId:'E1',brand:'喜茶',category:'tea',action:'新品上新',productName:'桂花新品饮料',quoteIds:['Q1']}],focusId:'E1'};
const summary=Object.fromEntries(Object.entries({focus:'喜茶推出桂花新品饮料，可关注菜单说明对消费者选择的帮助。',observation:'本期仅收录一项产品动态，不能据此推断整个行业的变化。',idea:'可尝试比较不同菜单信息写法，观察消费者是否容易理解产品。',followup:'继续核实新品供应期限、适用门店与实际菜单价格。'}).map(([key,text])=>[key,{text,sources:['E1']}]))
test('range uses full requested window; only one supplementary search; report TTL and refresh propagate',temporary(async dir=>{
 let now=Date.parse('2026-10-19T02:00:00Z');let discovers=0,collects=[];
 const service=new EvidenceReports({dir,profile:'test',now:()=>now,log:()=>{},discover:async(date,options)=>{discovers++;assert.equal(options.startDate,'2026-10-12');return {context:'x'};},collect:async(_,date,options)=>{collects.push(options);return [article];},edit:async(prompt,validate,stage)=>validate(JSON.stringify(stage==='summary'?summary:selection))});
 const request={startDate:'2026-10-12',endDate:'2026-10-19',isRange:true};
 const packet=await service.get(request);assert.match(packet.report,/消费简报｜2026-10-12 至 2026-10-19/);assert.match(packet.report,/【本期观察】/);assert.equal(packet.supplemented,true);assert.equal(discovers,2);
 await service.get(request);assert.equal(discovers,2);
 now+=CURRENT_REPORT_TTL+1;await service.get(request);assert.equal(discovers,4);
 await service.get({...request,refresh:true});assert.equal(discovers,6);assert.equal(collects.at(-1).refresh,true);
 assert.throws(()=>validateSelection(selection,[article],'2026-10-19'),/窗口/);
 assert.equal(validateSelection(selection,[article],'2026-10-19',{startDate:'2026-10-12'}).items.length,1);
 assert.ok(deepseekQueries('2026-10-19',{startDate:'2026-10-12'}).every(q=>q.query.includes('after:2026-10-11')));
}));
test('all repeated scheduled news produces a no-new-items notice and never invents a summary',temporary(async dir=>{
 const recent={...article,publishedAt:'2026-10-18',body:article.body.replace('12日','18日')};
 let summaries=0;
 const service=new EvidenceReports({dir,profile:'x',log:()=>{},discover:async()=>({context:'x'}),collect:async()=>[recent],edit:async(prompt,validate,stage)=>{if(stage==='summary')summaries++;return validate(JSON.stringify(selection));}});
 const validated=validateSelection(selection,[recent],'2026-10-19').items;
 const packet=await service.get(dailyRequest('2026-10-19',{history:{items:validated,fingerprint:'confirmed'}}));
 assert.equal(packet.noNewItems,true);assert.match(packet.report,/暂无新增/);assert.equal(summaries,0);
}));
test('sessions expire, cannot cross users, numbered followup selects correct section',temporary(dir=>{
 let now=1;const store=new ConversationStore(dir,{now:()=>now});store.put('user1',{items:[{category:'tea',fact:'A'},{category:'fmcg',fact:'B'}]});assert.equal(store.get('user2'),null);assert.equal(selectConversationSources(store.get('user1'),'追问 快消第1条').at(0).fact,'B');assert.throws(()=>selectConversationSources(store.get('user1'),'追问 茶饮第9条'),/不存在/);now+=8*86400000;assert.equal(store.get('user1'),null);
}));
test('rich text extracts image and link; image resources have a hard size/type limit',async()=>{
 assert.deepEqual(messageInput({message_type:'post',content:JSON.stringify({zh_cn:{content:[[{tag:'text',text:'看看'},{tag:'img',image_key:'img1'}]]}})}),{text:'看看',images:['img1']});
 const bytes=Buffer.from([137,80,78,71,13,10,26,10,1]);const client={im:{v1:{messageResource:{get:async()=>({getReadableStream:()=>Readable.from([bytes])})}}}};
 assert.match(await downloadMessageImage(client,'m','k'),/^data:image\/png;base64,/);
 await assert.rejects(()=>downloadMessageImage(client,'m','k',{maxBytes:4}),/8MB/);
 client.im.v1.messageResource.get=async()=>({getReadableStream:()=>Readable.from([Buffer.from('<svg>not a raster</svg>')])});await assert.rejects(()=>downloadMessageImage(client,'m','k'),/PNG/);
});
test('followup answers cannot cite invented URLs and one repair is allowed',async()=>{
 let calls=0;const answer=await answerFromSources('分析',[{url:'https://example.com/news/a',body:'喜茶推出新品饮料，实际销售表现需要核实。'}],async()=>{calls++;return JSON.stringify(calls===1?{answer:'虚构新闻 https://fake.com',sources:['fake'],uncertain:[]}:{answer:'材料中只有新品推出信息，尚不能判断销量。',sources:['S1'],uncertain:['销售表现']});});assert.equal(calls,2);assert.match(answer,/example.com/);assert.doesNotMatch(answer,/fake.com/);
});
test('aggregated news picture credits and markdown furniture never reach selected quotes',async()=>{
 const {articleQuotes}=await import('../src/evidence-editor.js');const quotes=articleQuotes('（新巨丰） △图片来源：纷美包装公众号 ### 安井食品拟投入超2亿，控股新加坡冷冻烘焙企业 近日，安井食品公告称，拟收购新加坡冷冻食品企业的多数股权。');
 assert.ok(quotes.length);assert.ok(quotes.every(q=>!q.text.includes('图片来源')&&!q.text.includes('###')&&!q.text.includes('新巨丰')));
});
test('shopping-mall operator opening a tea shop is classified by the current business, not owner type',()=>{
 const source={id:'E2',publishedAt:'2026-10-19',url:'https://example.com/news/tea',body:'最近，德基广场开了一家名为公元前香饮的茶饮店，提供现制茶饮产品。'};
 const item={sourceId:'E2',brand:'德基广场',category:'fmcg',action:'门店布局',quoteIds:['Q1']};
 assert.throws(()=>validateSelection({items:[item]},[source],'2026-10-19'),/茶饮开店/);
 assert.equal(validateSelection({items:[{...item,category:'tea'}]},[source],'2026-10-19').items.length,1);
});
