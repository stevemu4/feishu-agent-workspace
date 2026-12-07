import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validUsage,usageAmount} from '../shared/usage.ts';
const usage=()=>({calls:108,failures:10,unpriced:10,lowerCny:.93650556,upperCny:1.48301112,details:{from:'2026-10-01',to:'2026-10-22',pricingSnapshot:'2026-10-20',inputTokens:144023,outputTokens:117116,cacheHitTokens:67328,modelCalls:20,searchCalls:66,fetchCalls:22,otherCalls:0}});
test('legacy heartbeats stay valid, detailed usage is strictly bounded',()=>{
 const legacy=usage();delete legacy.details;assert.equal(validUsage(legacy),true);assert.equal(validUsage(usage()),true);
 for(const mutate of [u=>u.unpriced=109,u=>u.failures=-1,u=>u.calls=1.5,u=>u.upperCny=.1,u=>u.details.apiKey='secret',u=>u.details.cacheHitTokens=999999,u=>u.details.from='2026-02-30',u=>u.details.to='2026-09-30',u=>u.details.modelCalls=30]){const u=usage();mutate(u);assert.equal(validUsage(u),false);}
});
test('unpriced and empty periods never look like zero charges; tiny cost remains visible',()=>{
 const u=usage();assert.equal(usageAmount(u),'¥0.94 – ¥1.48');
 assert.equal(usageAmount({...u,unpriced:108,lowerCny:0,upperCny:0}),'—');
 assert.equal(usageAmount({...u,calls:0,unpriced:0,lowerCny:0,upperCny:0}),'—');
 assert.equal(usageAmount({...u,lowerCny:.0000004,upperCny:.0000004}),'< ¥0.01');
});
