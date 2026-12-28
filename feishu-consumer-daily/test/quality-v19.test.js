import test from 'node:test';
import assert from 'node:assert/strict';
import { articleQuotes, validateSelection } from '../src/evidence-editor.js';
import { validateSummary } from '../src/daily-summary.js';
import { buildDeepseekCandidates, resolveDeepseekCandidates, discoverDailyDeepseek, DISCOVERY_PROMPT_LIMIT } from '../src/deepseek-discovery.js';
import { generateValidatedJson } from '../src/validated-json.js';
const date = '2026-10-19';
const validate = (body, brand, category = 'tea', productName = body.match(/藏茶咸酪牛乳茶|即享咖啡到店服务|桂花乌龙茶/)?.[0]) => validateSelection({ items: [{sourceId:'E1',brand,category,productName,action:'新品上新',quoteIds:['Q1']} ] }, [{id:'E1',body,publishedAt:date}], date);

test('flattened site furniture is removed without changing contiguous facts or prices', () => {
  const fixtures = [
    ['首页 导航 # 标题 2026-10-19 10:53 来源: 茗边 链接复制成功 发布于：浙江省 ', '近日，味全和喜茶推出藏茶咸酪牛乳茶，在超市发售。'],
    ['广告大会再度来袭。诺奖得主到场。 【点击报名】 出品 /联商网 撰文 /蔡建桢 ', '近日，瑞幸咖啡在杭州、广州推出即享咖啡到店服务，首批覆盖近500家门店。'],
    ['第一财经 听新闻 AI帮你提炼 请用户注意甄别。如您有疑问或需要更多信息，可以联系我们 yonghu@yicai.com ', '10月19日，汇源集团发布声明，全面启用咱家果源作为替代品牌。'],
    ['* 首页 * 关于红餐 ### 新闻 红餐编辑部 · 2026-10-19 17:57:39 来源：红餐网 _1071_ ', '近日，茉莉奶白3000店庆买一送一活动开启线下核销。'],
  ];
  for (const [prefix, fact] of fixtures) assert.deepEqual(articleQuotes(prefix + fact), [{quoteId:'Q1',text:fact}]);
  const source = '喜茶联名新品芒椰糯米饭在全国门店上架，价格为20元。 打开网易新闻 查看精彩图片 这款新品的灵感来自泰国街头甜品芒果糯米饭。 ◎ 图源：小红书用户@食光觅食机 返回搜狐，查看更多 无关新闻来了。';
  const quotes = articleQuotes(source);
  assert.equal(quotes.length, 2);
  for (const q of quotes) assert.ok(source.includes(q.text));
  assert.match(quotes[0].text,/20元/);
});

test('historical background cannot supply the current actor; packaged coffee stays FMCG even at stores', () => {
  const mixed = '超市货架上的牛乳茶 继霸王茶姬上线雅安藏茶之后，近日，味全和喜茶推出藏茶咸酪牛乳茶，消费者可在超市购买。';
  assert.throws(() => validate(mixed,'霸王茶姬'), /主体/);
  assert.doesNotThrow(() => validate(mixed,'味全','fmcg'));
  assert.match(articleQuotes(mixed)[0].text,/^近日，味全/);
  assert.ok(mixed.includes(articleQuotes(mixed)[0].text));
  const coffee = '近日，瑞幸咖啡在杭州、广州推出即享咖啡到店服务，首批覆盖近500家门店。';
  assert.throws(() => validate(coffee,'瑞幸咖啡'), /包装饮料/);
  assert.doesNotThrow(() => validate(coffee,'瑞幸咖啡','fmcg'));
  assert.doesNotThrow(() => validate('喜茶推出一款门店现制茶饮桂花乌龙茶，口味区别于市场上常见的瓶装饮料。','喜茶'));
});

test('future dates after reporting prefixes and personal feed aggregates are rejected', () => {
  assert.throws(() => validate('记者获悉，10月23日，古德墨柠广州新店将正式开门迎客。','古德墨柠'), /日期窗口/);
  assert.equal(articleQuotes('茉莉奶白店庆福利上线，我将连喝三天，大家一起试试看。').length,0);
  assert.equal(articleQuotes('帖子一 转发(85)评论(291) 茉莉奶白商标旧闻。帖子二 转发(3)评论(4) 旧日期的新品上市。').length,0);
  assert.doesNotThrow(() => validate('喜茶在10月19日推出新款现制茶饮桂花乌龙茶，这是品牌在去年活动后的又一次上新。','喜茶'));
});

test('a collaboration cannot become an endorsement in the summary', () => {
  const items=[{sourceId:'E1',fact:'喜茶和Lisa推出联名新品芒椰糯米饭，灵感来自泰国街头甜品。'}];
  const summary={ focus:{text:'喜茶联名新品结合泰国甜品风味，可关注产品信息如何表达。',sources:['E1']}, observation:{text:'本期联名产品将泰国甜品口味引入门店现制饮品。',sources:['E1']}, idea:{text:'可尝试将风味灵感放进菜单，比较顾客对产品信息的理解。',sources:['E1']}, followup:{text:'继续核实联名周边的供应范围和活动持续时间。',sources:['E1']} };
  assert.doesNotThrow(()=>validateSummary(summary,items));
  summary.focus.text='喜茶利用代言人Lisa的泰国背景推出联名新品，可关注风味表达。';
  assert.throws(()=>validateSummary(summary,items),/身份或关系/);
  summary.focus.text='喜茶为联名渠道推出专供新品，可关注风味表达和渠道变化。';
  assert.throws(()=>validateSummary(summary,items),/独家或限定/);
  summary.focus.text='喜茶联名新品结合泰国甜品风味，可关注产品信息如何表达。';
  summary.followup.text='待核实：该联名产品是否为渠道专供，以及活动持续时间。';
  assert.doesNotThrow(()=>validateSummary(summary,items));
});

test('candidate material is bounded before prompting; IDs preserve original titles and URLs', () => {
  const searches=Array.from({length:8},(_,i)=>({category:i%2?'fmcg':'tea',results:Array.from({length:8},(_,j)=>({title:`标题${i}-${j} `+'超长'.repeat(5000),url:`https://example.com/news/${i}-${j}`,content:'长'.repeat(90000),summary:'长'.repeat(90000)}))}));
  const {records,prompt}=buildDeepseekCandidates(searches,date);
  assert.ok(prompt.length<=DISCOVERY_PROMPT_LIMIT);
  assert.ok(records.some(r=>r.candidate.category==='tea')&&records.some(r=>r.candidate.category==='fmcg'));
  const chosen=resolveDeepseekCandidates(JSON.stringify({items:[{id:'R1',category:'fmcg',title:'伪造标题',url:'https://evil.example/x',publishedAt:date}]}),records);
  assert.equal(chosen[0].title,records[0].candidate.title);
  assert.equal(chosen[0].url,records[0].candidate.url);
  assert.equal(chosen[0].publishedAt,'');
  assert.throws(()=>resolveDeepseekCandidates('{"items":[{"id":"R999","category":"tea"}]}',records),/ID/);
});

test('DeepSeek discovery is bounded, independent, and aborts without a second paid stage', async () => {
  let calls=0,gen=0,active=0,peak=0;
  const opts={apiKey:'test-only',baseUrl:'https://api.deepseek.com',log:()=>{},generate:async()=>{gen++;return '{"items":[{"id":"R1","category":"tea"}]}';},fetchImpl:async(url,opts)=>{
    assert.equal(url,'https://api.deepseek.com/v1/tools/search');assert.equal(JSON.parse(opts.body).count,8);
    calls++;active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,5));active--;
    return {ok:true,json:async()=>({results:[{title:'瑞幸新品上市',url:'https://example.com/news/launch'}]})};
  }};
  const result=await discoverDailyDeepseek(date,opts);
  assert.equal(calls,18);assert.ok(peak<=3);assert.equal(gen,1);assert.equal(result.provider,'deepseek');
  await assert.rejects(discoverDailyDeepseek(date,{...opts,baseUrl:'https://another-provider.example'}),/官方/);
  const controller=new AbortController();controller.abort();
  await assert.rejects(discoverDailyDeepseek(date,{...opts,signal:controller.signal}),/abort/i);
  assert.equal(calls,18);
  gen=0;
  await assert.rejects(discoverDailyDeepseek(date,{...opts,fetchImpl:async()=>({ok:false,status:401})}),/全部/);
  assert.equal(gen,0);
});

test('JSON repair only retries a validation failure once; transport and cancellation propagate', async () => {
  let count=0;
  const output=await generateValidatedJson('原材料',async p=>{count++;return count===1?'bad':'{"ok":true}';},JSON.parse,{log:()=>{}});
  assert.equal(output.ok,true);assert.equal(count,2);
  count=0;
  await assert.rejects(generateValidatedJson('x',async()=>{count++;throw new Error('HTTP 401');},JSON.parse),/401/);
  assert.equal(count,1);
  count=0;
  await assert.rejects(generateValidatedJson('x',async()=>{count++;return 'bad';},JSON.parse,{log:()=>{}}));assert.equal(count,2);
  const controller=new AbortController();count=0;
  await assert.rejects(generateValidatedJson('x',async()=>{count++;controller.abort();return 'bad';},JSON.parse,{signal:controller.signal,log:()=>{}}),/abort/i);assert.equal(count,1);
});
