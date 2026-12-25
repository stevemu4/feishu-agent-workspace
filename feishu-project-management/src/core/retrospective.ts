import type { ProjectRecord, DailySummaryRun } from "./types.ts";
import { bindingKey, validConfirmationDate } from "./confirmation.ts";

export function progressSnapshot(project: ProjectRecord) {
  return {binding:bindingKey(project),nodes:project.milestones.map(m=>({
    id:m.id,owner:m.ownerId,due:m.plannedFinishAt,done:Boolean(m.actualFinishAt || m.status==="已完成"),
    blocked:m.status==="已阻塞",unverified:Boolean(m.reminderSkipReason)
  }))};
}
const safe=(s:string)=>s.replace(/[<>\r\n*\[\]@]/g," ").trim().slice(0,40);
export function retrospective(p:ProjectRecord,today:string,previous?:DailySummaryRun["progress"],members:{id:string;name:string}[]=[]) {
  if(p.collaboration || !p.milestones.length)return "";
  const current=progressSnapshot(p);
  const old=new Map((previous?.binding===current.binding?previous.nodes:[]).map(n=>[n.id,n]));
  const lines:string[]=[], changes:string[]=[];
  const owner=(id:string)=>safe(members.find(m=>m.id===id)?.name||"待核对");
  let done=0,late=0,soon=0,blocked=0,unknown=0,newDone=0;
  current.nodes.forEach((n,i)=>{
    const prior=old.get(n.id),name=safe(p.milestones[i].name);
    if(n.unverified){unknown++;return;}
    if(n.done){done++;if(prior&&!prior.done&&!prior.unverified)newDone++;return;}
    const valid=validConfirmationDate(n.due)&&!n.due.startsWith("2099");
    const days=valid?(Date.parse(n.due)-Date.parse(today))/86400000:Infinity;
    if(days<0)late++;else if(days<=2)soon++;
    if(n.blocked)blocked++;
    if(days<=2 || n.blocked) lines.push(name+" · "+[n.blocked?"阻塞":"",days<0?"已逾期 "+(-days)+" 天":days===0?"今日到期":days<=2?days+" 天后到期":""].filter(Boolean).join("，")+" · "+owner(n.owner));
    if(prior&&!prior.unverified){
      if(n.owner!==prior.owner)changes.push(name+" 换负责人 · "+owner(prior.owner)+" → "+owner(n.owner));
      if(valid&&validConfirmationDate(prior.due)&&!prior.due.startsWith("2099")&&n.due>prior.due)
        changes.push(name+" 延期 · "+prior.due+" → "+n.due);
    }
  });
  const result=["节点复盘（按最近同步记录）", "完成 "+done+"/"+current.nodes.length+(old.size?"，新增完成 "+newDone:"")+"，逾期 "+late+"，两天内到期 "+soon+"，阻塞 "+blocked+(unknown?"，待核对 "+unknown:"")];
  const details=[...changes,...lines];
  return [...result,...details.slice(0,8),...(details.length>8?["另有 "+(details.length-8)+" 项，请查看项目表。"]:[])].join("\n");
}
