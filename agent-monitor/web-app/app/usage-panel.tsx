import type {Usage} from '../shared/usage';
import type {UsageHistoryResult} from '../shared/usage-history-client';
import {usageAmount,pricingCoverage} from '../shared/usage';
import {Disclosure} from './components/motion-ui';
import {coverageIssues} from '../shared/monitor-view';
type Range={from?:string|null;to?:string};
type Archive=UsageHistoryResult["agents"]["consumer"];
const number=(n:number|undefined)=>n===undefined?'—':n.toLocaleString('zh-CN');

export default function UsagePanel({usage:u,kind,stale=false,archive,range,loading=false,error=false}:{usage?:Usage|null;kind:string;stale?:boolean;archive?:Archive;range?:Range;loading?:boolean;error?:boolean}){
 if(!u)return <section className="usage usageEmpty" aria-label="API 费用">
  <h4>API 费用</h4>
  <p className="usageBig muted">{loading?'正在读取…':error?'读取失败':'等待同步'}</p>
  <p className="muted">还没读到费用记录。没读到不代表没有消耗。</p>
 </section>;
 const d=u.details,priced=u.calls-u.unpriced;
 const warnings=coverageIssues(archive,range,error);
 return <section aria-busy={loading} className="usage" aria-label="API 费用">
  <div className="usageTop">
   <h4>API 费用</h4>
   {(stale||warnings.length>0)&&<span className="flag">{stale?'上次记录':'计量提示'}</span>}
  </div>
  <p className="usageBig">{u.calls?u.unpriced===u.calls?'全部未计价':usageAmount(u):'这段时间没有记录'}</p>
  <p className="muted">{d?`${d.from} 至 ${d.to}`:''}</p>{archive&&<p className="muted">计量始于 {archive.availableFrom}，已归档到 {archive.through}</p>}
  {warnings.map(w=><p key={w} className="warnLine" role="status">{w}</p>)}
  <dl className="usageNums">
   <div><dt>调用</dt><dd>{number(u.calls)}</dd></div>
   <div><dt>输入 Token</dt><dd>{number(d?.inputTokens)}</dd></div>
   <div><dt>输出 Token</dt><dd>{number(d?.outputTokens)}</dd></div>
   <div><dt>失败或不确定</dt><dd>{number(u.failures)}</dd></div>
  </dl>
  {u.calls>0&&<div className="priced">
   <div className="pricedText"><span>已计价 {priced} / {u.calls}</span>{u.unpriced>0&&<span className="warnText">{u.unpriced} 次没有价格，不计入金额</span>}</div>
   {u.unpriced>0&&<p className="warnText">{pricingCoverage(u)}</p>}
   <div className="track" aria-hidden="true"><i style={{width:priced/u.calls*100+'%'}}/></div>
  </div>}
  <Disclosure title="明细与统计口径" storeKey={kind+'.details'}>
   {d&&<p>模型调用 {number(d.modelCalls)}，搜索 {number(d.searchCalls)}，抓取 {number(d.fetchCalls)}，输入缓存命中 {number(d.cacheHitTokens)} Token。</p>}
   <p>每次调用都按当时保存的价格估算，不按今天的价格重算历史；峰谷价格或缓存明细不全时显示区间。</p>
   {u.meteredSince&&<p>计量开始于 {new Date(u.meteredSince).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}（北京时间），之前没有保存 Token，历史费用无法补算。</p>}
   <p>只统计这个 Agent 记录到的 API 调用，不含订阅、云服务，或共享 Key 在其他程序里的消耗。最终扣费以服务商账单为准。</p>
  </Disclosure>
  {archive&&archive.days.length>0&&<Disclosure title={'逐日用量（'+archive.days.length+' 天）'} storeKey={kind+'.days'}>
   <div className="dayScroll"><table><thead><tr><th scope="col">日期</th><th scope="col">调用</th><th scope="col">估算</th></tr></thead><tbody>{archive.days.map(row=><tr key={row.date}><td>{row.date}</td><td>{row.usage.calls}</td><td>{usageAmount(row.usage)}</td></tr>)}</tbody></table></div>
  </Disclosure>}
 </section>;
}
