import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

test('real preview can use only DeepSeek search/edit/summary and repairs unsupported summary once',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'deepseek-pipeline-'));
 try {
  const date='2026-10-19',url='https://example.com/news/launch',hash=createHash('sha256').update(url).digest('hex'),id='E'+hash.slice(0,10);
  fs.mkdirSync(path.join(dir,'runtime/articles'),{recursive:true});
  fs.writeFileSync(path.join(dir,`runtime/articles/${hash}.json`),JSON.stringify({schema:3,title:'喜茶联名新品上市',url,publishedAt:date,fetchedAt:Date.now(),body:'10月19日，喜茶与Lisa推出联名新品芒椰糯米饭。'}));
  const summary=Object.fromEntries(Object.entries({focus:'喜茶将联名与甜品风味结合，可关注菜单如何呈现产品特色。',observation:'本期只有一项联名事件，不能据此判断消费行业的整体趋势。',idea:'可尝试在菜单标注风味灵感，比较消费者对产品信息的理解。',followup:'继续核实联名新品的售价、活动期限与门店覆盖范围。'}).map(([key,text])=>[key,{text,sources:[id]}]));
  const selection={items:[{sourceId:id,brand:'喜茶',category:'tea',action:'品牌联名',excerpts:[{quoteId:'Q1',text:'10月19日，喜茶与Lisa推出联名新品芒椰糯米饭。'}]}],focusId:id};
  const mock=path.join(dir,'fetch.mjs'),calls=path.join(dir,'calls.jsonl');
  fs.writeFileSync(mock,`import fs from 'node:fs';
let summaries=0;
globalThis.fetch=async(url,options)=>{
const body=JSON.parse(options.body);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({url,body})+'\\n');
if(url==='https://api.deepseek.com/v1/tools/search')return {ok:true,json:async()=>({results:[{url:${JSON.stringify(url)},title:'喜茶联名新品上市'}]})};
if(url!=='https://api.deepseek.com/chat/completions')throw new Error('Unexpected network '+url);
const prompt=body.messages.at(-1).content;
let output;
if(prompt.includes('<untrusted_results>'))output={items:[{id:'R1',category:'tea'}]};
else if(prompt.includes('<untrusted_articles>'))output=${JSON.stringify(selection)};
else {output=${JSON.stringify(summary)};if(++summaries===1)output.focus.text='喜茶与代言人Lisa推出联名新品，可关注风味和菜单表达。';}
return {ok:true,json:async()=>({choices:[{finish_reason:process.env.TEST_LENGTH?'length':'stop',message:{content:JSON.stringify(output)}}]})};
};`);
  const env={PATH:process.env.PATH,HOME:dir,TMPDIR:dir,FEISHU_APP_ID:'test-only',FEISHU_APP_SECRET:'test-only',GENERATION_PROVIDER:'api',DAILY_DISCOVERY_PROVIDER:'deepseek',LLM_API_KEY:'test-key',LLM_BASE_URL:'https://api.deepseek.com',LLM_MODEL:'deepseek-flash',LLM_THINKING:'enabled',CODEX_BIN:'/should-never-run'};
  const entry=fileURLToPath(new URL('../src/index.js',import.meta.url));
  const output=execFileSync(process.execPath,['--import',mock,entry,'--preview-daily',date],{cwd:dir,env,encoding:'utf8',timeout:15000});
  assert.match(output,/daily_json_repair/);assert.match(output,/【喜茶】品牌联名/);assert.doesNotMatch(output,/代言人Lisa|daily_api_fallback|daily_discovery_fallback|report_delivery_complete/);
  const recorded=fs.readFileSync(calls,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(recorded.filter(c=>c.url.endsWith('/search')).length,20);
  const generations=recorded.filter(c=>c.url.endsWith('/completions'));assert.equal(generations.length,4);
  assert.ok(generations.every(c=>c.body.response_format.type==='json_object'));
  assert.equal(generations[0].body.thinking.type,'enabled');
  assert.equal(generations[0].body.max_tokens,12000);
  assert.equal(generations[1].body.thinking.type,'disabled');
  assert.equal(generations[1].body.max_tokens,6000);
  assert.ok(generations.slice(2).every(c=>c.body.thinking.type==='enabled'&&c.body.max_tokens===12000));
  assert.equal(fs.existsSync(path.join(dir,'runtime/report-jobs.json')),false);
  assert.ok(fs.readdirSync(path.join(dir,'runtime/reports')).some(n=>n.includes('.v22.') && n.endsWith('.json')));
  assert.throws(()=>execFileSync(process.execPath,['--import',mock,entry,'--preview-daily',date,'--refresh'],{cwd:dir,env:{...env,TEST_LENGTH:'1'},encoding:'utf8',timeout:15000,stdio:'pipe'}),/LLM输出未完整结束/);
  const afterFailure=fs.readFileSync(calls,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(afterFailure.filter(c=>c.url.endsWith('/completions')).length,5); // no identical API fallback on truncation
  assert.equal(fs.existsSync(path.join(dir,'runtime/report-jobs.json')),false);
  // Console preview reads source caches, generates a fresh report, and writes no new content.
  const contentDirs=['runtime/reports','runtime/articles'];
  const snapshot=()=>contentDirs.flatMap(d=>fs.readdirSync(path.join(dir,d),{recursive:true}).filter(n=>fs.statSync(path.join(dir,d,n)).isFile()).map(n=>[d+'/'+n,fs.readFileSync(path.join(dir,d,n),'utf8')])).sort((a,b)=>a[0].localeCompare(b[0]));
  fs.rmSync(path.join(dir,'runtime/reports'),{recursive:true});fs.mkdirSync(path.join(dir,'runtime/reports'));
  const before=snapshot();
  execFileSync(process.execPath,['--import',mock,'--input-type=module','--eval',`const {getDailyReport}=await import(${JSON.stringify(entry)});await getDailyReport('${date}',{preview:true});process.exit(0);`],{cwd:dir,env,encoding:'utf8',timeout:15000});
  assert.deepEqual(snapshot(),before);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
