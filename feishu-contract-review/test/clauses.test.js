import test from 'node:test';
import assert from 'node:assert/strict';
import {clauseScan,compareVersions} from '../src/util/clauses.js';
test('flags include context and do not claim missing clauses are absent',()=>{
  const text=clauseScan('本合同不自动续约。乙方负责全部损失。');
  assert.match(text,/不自动续约/);assert.match(text,/责任上限/);assert.match(text,/争议解决/);
  assert.doesNotMatch(text,/违法|缺少条款/);
});
test('comparison preserves amounts, repeated clauses and direction',()=>{
  const s=compareVersions({title:'旧合同',content:'付款10元。验收。验收。'},{title:'新合同',content:'付款20元。验收。'});
  assert.match(s,/旧版独有 2 段[\s\S]*付款10元[\s\S]*新版独有 1 段[\s\S]*付款20元/);
});
