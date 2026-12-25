import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {visibleText, withEvidence, locateEvidence} from '../src/util/coverage.js';

test('coverage reports exact retained and missing intervals at each boundary',()=>{
  for (const n of [999,1000,1001,50000]) {
    const text='甲'.repeat(n);
    const {content,coverage}=visibleText(text,1000);
    assert.ok(content.length<=1000);
    assert.equal(coverage.length,n);
    assert.equal(coverage.truncated,n>1000);
    assert.equal(coverage.segments.length,n>1000?2:1);
    assert.equal(coverage.segments.map(([a,b])=>text.slice(a,b)).join(''),content.replace(/\s*\[.*\]\s*/,''));
  }
  assert.throws(()=>visibleText('合同',NaN));
  const split=visibleText('🍋'.repeat(1000),1000);
  assert.equal(split.content.includes('�'),false);
  assert.equal(Buffer.from(split.content).toString(),split.content);
});

test('match whitespace and repeated titles, never accept gaps or marker text',()=>{
  const text='第 1 条\n付款　时间'+'甲'.repeat(600)+'虚构期限'+'乙'.repeat(600)+'付款时间';
  const {coverage}=visibleText(text,1000);
  const items=['付款。依据：付款时间','未知。依据：虚构期限','跨段。依据：甲乙','空。依据：省略中间部分'];
  const matches=locateEvidence(items,text,coverage);
  assert.deepEqual(matches[0],[[7,11],[text.length-3,text.length]]);
  assert.deepEqual(matches.slice(1),[[],[],[]]);
  const summary=withEvidence({title:'测试',items},text,coverage);
  assert.match(summary.items[0],/候选位置/);
  assert.match(summary.items[1],/待人工核对/);
  assert.doesNotMatch(summary.items[1],/虚构期限/);
});

test('contract pipelines disclose omissions and stop delivery for invalid evidence',async t=>{
  const cwd=process.cwd();
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'contract-flow-'));
  process.chdir(temp);
  Object.assign(process.env,{FEISHU_APP_ID:'test',FEISHU_APP_SECRET:'test',LLM_API_KEY:'test',MAX_CONTENT_CHARS:'1000',BITABLE_TABLE_ID:'', BITABLE_APP_TOKEN:''});
  const {getClient}=await import('../src/feishu/client.js');
  const {DeepSeekProvider}=await import('../src/llm/deepseek.js');
  const {onMessage,startReviewQueue,stopReviewQueue}=await import('../src/handlers/onMessage.js');
  t.after(()=>{stopReviewQueue();process.chdir(cwd);fs.rmSync(temp,{recursive:true,force:true});});
  const doc=getClient().docx.v1.document;
  t.mock.method(doc,'get',async()=>({code:0,data:{document:{title:'测试合同'}}}));
  const text='付款时间 合作期限 违约责任 终止条款'+'甲'.repeat(1000)+'不送模型'+'乙'.repeat(1000);
  t.mock.method(doc,'rawContent',async()=>({code:0,data:{content:text}}));
  const sent=[];
  t.mock.method(getClient().im.v1.message,'create',async({data})=>{
    sent.push(JSON.parse(data.content));
    return {code:0,data:{message_id:'om_mock'}};
  });
  let invalid=false;
  t.mock.method(DeepSeekProvider.prototype,'chat',async messages=>{
    assert.doesNotMatch(messages[1].content,/不送模型/);
    return JSON.stringify({title:'测试合同',items:['付款时间','合作期限','违约责任',invalid?'不送模型':'终止条款'].map(label=>'模拟。依据：'+label)});
  });
  const event={message:{message_id:'om_test',chat_id:'oc_test',chat_type:'p2p',message_type:'text',content:JSON.stringify({text:'https://test.feishu.cn/docx/mock'})}};
  const queue=startReviewQueue();
  const dispatch = async message_id=>{
    onMessage({message:{...event.message,message_id}});
    for(let i=0;queue.active.size&&i<200;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(queue.active.size,0);
  };
  await dispatch('om_chat');
  assert.equal(sent.length,1);
  for (const card of sent) {
    assert.ok(card.elements);
    assert.match(JSON.stringify(card),/未读/);
    assert.match(JSON.stringify(card),/引文位置/);
  }
  const records=fs.readFileSync('data/records.jsonl','utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(records.length,1);
  assert.equal(records[0].coverage.truncated,true);
  invalid=true;
  await dispatch('om_reject');
  assert.equal(sent.length,2);
  assert.match(JSON.stringify(sent[1]),/未发送摘要/);
  assert.equal(queue.jobs.get('om_reject').outcome,'failed_notified');
  assert.equal(queue.jobs.get('om_chat').outcome,'delivered');
  assert.equal(queue.jobs.get('om_chat').deliveryId,'om_mock');
  assert.equal(queue.jobs.get('om_chat').archive.backend,'jsonl');
  doc.rawContent.mock.mockImplementation(async()=>({code:0,data:{content:'空'}}));
  await dispatch('om_scan');
  assert.equal(queue.jobs.get('om_scan').outcome,'unparsed');
  assert.match(JSON.stringify(sent.at(-1)),/未解析/);
});

test('two links, replay, alias and explicit version comparison use independent receipts',async t=>{
  Object.assign(process.env,{FEISHU_APP_ID:'test',FEISHU_APP_SECRET:'test',LLM_API_KEY:'test',MAX_CONTENT_CHARS:'1000',BITABLE_TABLE_ID:'',BITABLE_APP_TOKEN:''});
  const cwd=process.cwd(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'compare-'));
  process.chdir(dir);
  const {getClient}=await import('../src/feishu/client.js');
  const {DeepSeekProvider}=await import('../src/llm/deepseek.js');
  const {onMessage,startReviewQueue,stopReviewQueue}=await import('../src/handlers/onMessage.js?batch');
  t.after(()=>{stopReviewQueue();process.chdir(cwd);fs.rmSync(dir,{recursive:true,force:true});});
  const doc=getClient().docx.v1.document,sent=[];
  t.mock.method(doc,'get',async({path})=>({code:0,data:{document:{title:'测试合同'+path.document_id}}}));
  t.mock.method(doc,'rawContent',async({path})=>({code:0,data:{content:'付款时间 合作期限 违约责任 终止条款 自动续约。付款'+path.document_id+'元。'}}));
  t.mock.method(getClient().im.v1.message,'create',async({data})=>{sent.push(data);return {code:0,data:{message_id:data.uuid}}});
  t.mock.method(DeepSeekProvider.prototype,'chat',async()=>JSON.stringify({title:'测试合同',items:['付款时间','合作期限','违约责任','终止条款'].map(label=>'模拟。依据：'+label)}));
  const queue=startReviewQueue(),a='https://test.feishu.cn/docx/11',b='https://test.feishu.cn/docx/22';
  const run=async(message_id,content,message_type='text')=>{
    onMessage({message:{message_id,chat_id:'oc',chat_type:'p2p',message_type,content:JSON.stringify(content)}});
    for(let i=0;queue.active.size&&i<300;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(queue.active.size,0);
  };
  await run('two',{text:[a,b,a].join(' ')});await run('two',{text:[a,b,a].join(' ')});
  assert.equal(sent.length,2);assert.notEqual(sent[0].uuid,sent[1].uuid);assert.match(sent[0].content,/续约与退出/);
  await run('alias',{content:[[{tag:'a',text:'点开查看',href:a}]]},'post');
  assert.equal(sent.length,3);assert.equal(queue.jobs.get('alias').outcome,'delivered');
  await run('diff',{text:'版本对比 '+b+' '+a});
  assert.match(sent[3].content,/付款22元.*付款11元/);
  await run('postdiff',{content:[[{tag:'text',text:'版本对比 '+a+' '},{tag:'a',text:'新版',href:b}]]},'post');
  assert.match(sent[4].content,/付款11元.*付款22元/);
  doc.get.mock.mockImplementation(async({path})=>path.document_id==='22'?{code:403}:{code:0,data:{document:{title:'测试合同'}}});
  const prior=new Set(queue.jobs.keys());
  await run('mixed',{text:a+' '+b});await run('mixed',{text:a+' '+b});
  assert.equal(sent.length,7);
  assert.ok(sent.slice(5).some(m=>m.content.includes('阅读权限')));
  assert.ok(sent.slice(5).some(m=>m.content.includes('续约与退出')));
  assert.deepEqual([...queue.jobs.values()].filter(j=>!prior.has(j.id)).map(j=>j.outcome).sort(),['delivered','failed_notified']);
});
