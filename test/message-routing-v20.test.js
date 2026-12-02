import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('real Feishu handler routes help, dates, preferences, image, followup and blocked non-admin mutations without sending',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v20-messages-'));
 try{
 const entry=fileURLToPath(new URL('../src/index.js',import.meta.url));
 const script=path.join(dir,'routing.mjs');
 fs.writeFileSync(script,`import assert from 'node:assert/strict';import {Readable} from 'node:stream';
let calls=0;globalThis.fetch=async(url,options)=>{calls++;assert.ok(String(url).endsWith('/chat/completions'));const body=JSON.parse(options.body);const p=body.messages.at(-1).content;const answer=Array.isArray(p)?{description:'图片包含红色测试色块和简短测试文字。',text:'TEST',uncertainties:[]}:{answer:'这张图片是测试素材，不能据此推断外部新闻事实。',sources:['S1'],uncertain:['图片来源']};return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}],usage:{prompt_tokens:80,completion_tokens:30,prompt_cache_hit_tokens:0}}),{status:200,headers:{'Content-Type':'application/json'}});};
const {handleMessage,client}=await import(${JSON.stringify(entry)});const replies=[];
client.im.v1.message.reply=async p=>{replies.push(JSON.parse(p.data.content));return {code:0,data:{message_id:'reply'}};};
client.im.v1.message.create=async()=>{throw Error('No group sends allowed');};
client.im.v1.chat.get=async()=>({code:0,data:{owner_id:'admin'}});
client.im.v1.messageResource.get=async()=>({getReadableStream:()=>Readable.from([Buffer.from([137,80,78,71,13,10,26,10,1])])});
let number=0;const send=(text,{type='text',chat='private',chatType='p2p',user='user'}={})=>handleMessage({sender:{sender_type:'user',sender_id:{open_id:user}},message:{message_id:'m'+(++number),chat_id:chat,chat_type:chatType,message_type:type,create_time:String(Date.now()),mentions:chatType==='group'?[{name:'品牌营销咨询收集',key:'@_user_1',id:{open_id:'bot'}}]:[],content:JSON.stringify(type==='image'?{image_key:'image'}:{text:chatType==='group'?'@_user_1 '+text:text})}});
await send('帮助');assert.match(replies.at(-1).text,/最近7天/);assert.doesNotMatch(replies.at(-1).text,/生成今天的自媒体/);
await send('最近30天简报');assert.match(replies.at(-1).text,/不会自动缩短/);assert.equal(calls,0);
await send('关注品牌 喜茶、瑞幸');assert.match(replies.at(-1).text,/喜茶、瑞幸/);
await send('关注品牌 农夫山泉',{chat:'group',chatType:'group'});assert.match(replies.at(-1).text,/群主、群管理员/);
await send('关注品牌 农夫山泉',{chat:'group',chatType:'group',user:'admin'});assert.match(replies.at(-1).text,/农夫山泉/);
await send('查看偏好');assert.doesNotMatch(replies.at(-1).text,/农夫山泉/);
await send('',{type:'image'});assert.match(replies.at(-1).text,/图片识别/);assert.equal(calls,1);
await send('追问 这是什么素材');assert.match(replies.at(-1).text,/测试素材/);assert.equal(calls,2);
await send('追问 图片内容',{user:'another'});assert.match(replies.at(-1).text,/还没有可追问/);assert.equal(calls,2);
await send('用量');assert.match(replies.at(-1).text,/总计2次/);assert.match(replies.at(-1).text,/输出60/);
console.log('routing acceptance passed: '+number+' events, zero external messages');process.exit(0);`);
 const output=execFileSync(process.execPath,[script],{cwd:dir,env:{PATH:process.env.PATH,HOME:dir,FEISHU_APP_ID:'test',FEISHU_APP_SECRET:'test',LLM_API_KEY:'test-key',GENERATION_PROVIDER:'api',DAILY_DISCOVERY_PROVIDER:'deepseek',SELF_MEDIA_ENABLED:'false'},encoding:'utf8',timeout:15000});
 assert.match(output,/routing acceptance passed/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
