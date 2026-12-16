import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assistantStatus,deliveries,filterDeliveries} from '../shared/delivery.ts';
const base={id:'consumer',running:true,health:'healthy',dataReadable:true,connection:'connected',attention:0};
test('recent activity uses each assistant ledger, not connectivity or client receipts',()=>{
 assert.deepEqual(deliveries([base]),[]);
 const rows=deliveries([{...base,attention:2,lastSuccessAt:10,lastSuccessDate:'2026-12-16'}]);
 assert.equal(filterDeliveries(rows,'attention','all','')[0].subject,'2 项待核对记录');
 assert.equal(filterDeliveries(rows,'archive','consumer','12-16')[0].reason,'最近一次发送');
 assert.equal(filterDeliveries(rows,'archive','meeting','').length,0);
 assert.equal(deliveries([{...base,lastSuccessAt:1e30}]).length,0);
});
test('a deferred issue resurfaces if its reason or update time changes',()=>{
 const make=(at,reason='daily_uncertain')=>({...base,attention:1,taskAlerts:[{reason,ref:'bdabed00',at,label:'日报'}]});
 const [entry]=deliveries([make(100)]);
 assert.equal(deliveries([make(100)],[entry.key])[0].queue,'later');
 assert.equal(deliveries([make(101)],[entry.key])[0].queue,'attention');
 assert.equal(deliveries([make(100,'daily_send')],[entry.key])[0].queue,'attention');
 assert.equal(deliveries([{...base,running:false}],['consumer-offline'])[0].queue,'attention');
});
test('closed history and pending work remain distinct from recent processing',()=>{
 const a={...base,id:'project',pending:1,lastSuccessAt:1,projectHistory:[{project:'春季',date:'2026-10-10',closedAt:3,reason:'delivery_unconfirmed'}]};
 assert.deepEqual(deliveries([a]).map(r=>r.queue),['archive','archive','running']);
 assert.match(deliveries([a])[0].guidance,/不代表/);
 assert.equal(deliveries([a])[1].reason,'最近一次处理');
});
test('new collector codes are visible',()=>{
 const mixed={...base,taskAlerts:[{reason:'new_v2',at:10,label:'日报'}]};
 assert.match(deliveries([mixed])[0].reason,/尚未识别/);
});
test('empty inbox still identifies stale, missing and unreadable assistants',()=>{
 assert.equal(assistantStatus(base,false),'已连接');
 assert.equal(assistantStatus(base,true),'等待更新');
 assert.equal(assistantStatus(undefined,false),'未收到心跳');
 assert.equal(assistantStatus({...base,dataReadable:false},false),'账本不完整');
 assert.equal(assistantStatus({...base,connection:'unknown'},false),'连接待验证');
 assert.equal(assistantStatus({...base,attention:1},false),'需核对');
});
