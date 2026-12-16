import type {Usage} from '../shared/usage';
import {usageAmount,pricingCoverage} from '../shared/usage';
import {coverageIssues} from '../shared/monitor-view';
import type {Costs} from './monitor-provider';
import type {AgentMeta} from './agent-card';
const n=(v:number|undefined)=>v===undefined?'—':v.toLocaleString('zh-CN');

export default function CostTable({meta,costs}:{meta:AgentMeta[];costs:Costs}){
 const rows=meta.map(m=>{const archive=costs.result?.agents[m.id as keyof typeof costs.result.agents]??undefined;return{m,archive,u:archive?.usage,warnings:coverageIssues(archive,costs.result,costs.error)}});
 const withUsage=rows.filter(r=>r.u);
 const total:Usage={calls:0,failures:0,unpriced:0,lowerCny:0,upperCny:0};let input=0,output=0;
 for(const {u} of withUsage){for(const k of ['calls','failures','unpriced','lowerCny','upperCny'] as const)total[k]+=u![k];input+=u!.details?.inputTokens??0;output+=u!.details?.outputTokens??0;}
 const hasTokens=withUsage.length>0&&withUsage.every(r=>r.u?.details);
 const incomplete=rows.some(r=>!r.u||r.warnings.length);
 let coverage='—';
 if(costs.result){
   if(!withUsage.length) coverage='还没有任何归档，无法合计';
   else if(withUsage.length<meta.length) coverage=`仅合计 ${withUsage.length} / ${meta.length} 个 Agent 的现存记录`;
   else if(incomplete) coverage='部分记录有计量提示，合计仅含已记录金额';
   else coverage=`${meta.length} 个 Agent 的现存记录已汇总`;
 }
 return <div className="costTableWrap" aria-busy={costs.busy}>
  <table className="costTable">
   <thead><tr><th scope="col">Agent</th><th scope="col" className="num">调用</th><th scope="col" className="num">输入 / 输出 Token</th><th scope="col" className="num">估算金额</th><th scope="col">数据覆盖</th></tr></thead>
   <tbody>{rows.map(({m,u,archive,warnings})=><tr key={m.id}>
    <th scope="row">{m.name}</th>
    <td className="num" data-label="调用">{u?n(u.calls):'—'}</td>
    <td className="num" data-label="Token">{u?.details?`${n(u.details.inputTokens)} / ${n(u.details.outputTokens)}`:'—'}</td>
    <td className="num amount" data-label="金额">{u?usageAmount(u):'—'}{u&&u.unpriced>0&&<small>已估 {n(u.calls-u.unpriced)} / {n(u.calls)}</small>}</td>
    <td data-label="覆盖" className={warnings.length||!u||u.unpriced?'warnText':''}>{!u?(costs.result?'还没有归档':'—'):warnings.length?warnings.join('；'):`已归档至 ${archive!.through.slice(5)}`}</td>
   </tr>)}</tbody>
   <tfoot><tr>
    <th scope="row">合计</th>
    <td className="num" data-label="调用">{withUsage.length?n(total.calls):'—'}</td>
    <td className="num" data-label="Token">{hasTokens?n(input)+' / '+n(output):'—'}</td>
    <td className="num amount" data-label="金额">{withUsage.length?usageAmount(total):'—'}</td>
    <td data-label="覆盖" className={costs.result&&incomplete?'warnText':''}>{coverage}{total.unpriced>0&&<><br/>{`另有 ${n(total.unpriced)} 次调用没有价格，合计不含这部分`}</>}</td>
   </tr></tfoot>
  </table>
  <p className="tableNote muted">仅汇总已保存记录，完整性未核实。未计价调用不计入估算金额，最终结算以服务商账单为准。</p>
 </div>;
}
