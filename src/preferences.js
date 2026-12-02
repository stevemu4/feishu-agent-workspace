import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicJson } from './job-ledger.js';
export const scopeKey = value => createHash('sha256').update(String(value)).digest('hex').slice(0,24);
export const emptyPreferences = () => ({ brands:[], preferredSources:[], blockedSources:[] });
export function parsePreferenceCommand(text) {
  if (/^(查看偏好|我的关注|关注列表)$/.test(text)) return { action:'show' };
  if (text === '清空偏好') return { action:'clear' };
  const match = text.match(/^(取消关注品牌|关注品牌|取消偏好来源|偏好来源|取消屏蔽来源|屏蔽来源)\s+(.+)$/);
  if (!match) return null;
  const names = match[2].split(/[,，、\n]/).map(s=>s.trim()).filter(Boolean);
  const field = /品牌/.test(match[1]) ? 'brands' : /屏蔽/.test(match[1]) ? 'blockedSources' : 'preferredSources';
  if (!names.length || names.length>20 || names.some(s=>s.length>60 || /[<>\[\]{}\r\n]/.test(s))) return {error:'一次填写1至20个名称，用逗号分隔；品牌名不超过60字。'};
  if (field !== 'brands' && names.some(s=>! /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(s) || /(?:localhost|local|internal)$/i.test(s))) return {error:'来源请填公开媒体域名，例如 foodaily.com，不要填网址路径或IP。'};
  return {action:match[1].startsWith('取消')?'remove':'add', field, names:field==='brands'?names:names.map(s=>s.toLowerCase())};
}
export class PreferenceStore {
  constructor(dir) { this.dir=dir; }
  file(scope) { return path.join(this.dir,scopeKey(scope)+'.json'); }
  get(scope) { try { const data=JSON.parse(fs.readFileSync(this.file(scope),'utf8')); return {...emptyPreferences(), ...data}; } catch(error) { if(error.code==='ENOENT')return emptyPreferences(); throw new Error('偏好文件无法读取，请先检查本地文件，未覆盖旧设置。'); } }
  apply(scope, command) {
    const data=this.get(scope);
    if (command.error) throw new Error(command.error);
    if (command.action==='show') return data;
    if (command.action==='clear') { atomicJson(this.file(scope),emptyPreferences());return emptyPreferences(); }
    const updated=command.action==='add' ? [...new Set([...data[command.field],...command.names])] : data[command.field].filter(x=>!command.names.includes(x));
    if(updated.length>50)throw new Error('每类偏好最多50项，请先取消不再需要的项目。');
    data[command.field]=updated;
    atomicJson(this.file(scope),data); return data;
  }
}
export const preferenceFingerprint = prefs => scopeKey(JSON.stringify(prefs || emptyPreferences()));
export function sourceMatches(url, domains=[]) { try { const host=new URL(url).hostname; return domains.some(d=>host===d || host.endsWith('.'+d)); }catch{return false;} }
export function prioritizeEvidence(evidence,prefs=emptyPreferences()) {
  const score=e=> (sourceMatches(e.url,prefs.preferredSources)?2:0) + (prefs.brands.some(b=>(e.title+' '+e.body).includes(b))?3:0);
  return evidence.filter(e=>!sourceMatches(e.url,prefs.blockedSources)).sort((a,b)=>score(b)-score(a));
}
export function describePreferences(p) { return `本会话偏好\n关注品牌：${p.brands.join('、')||'未设置，保持广泛采集'}\n偏好来源：${p.preferredSources.join('、')||'未设置'}\n屏蔽来源：${p.blockedSources.join('、')||'未设置'}\n优先关注不等于只搜索这些品牌；所有候选仍需原文核验。`; }
