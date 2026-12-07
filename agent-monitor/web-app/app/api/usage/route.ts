import {authenticated} from '../../../lib/auth';
import {read,listKeys} from '../../../lib/store';
import {AGENT_IDS,selectRange,summarizeArchive,type UsageMonth} from '../../../shared/usage-history';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function GET(request:Request){
 const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','Vary':'Cookie'}});
 try{
  if(!await authenticated())return reply({error:'login_required'},401);
  let range;try{range=selectRange(new URL(request.url).searchParams)}catch{return reply({error:'invalid_date_range'},400)}
  const keys=(await listKeys('usage/v1/')).filter(k=>/^usage\/v1\/(consumer|project|contract|meeting)\/20\d{2}-\d{2}\.json$/.test(k));
  const rows:UsageMonth[]=[];
  // Bounded read concurrency. Months are permanent and include zero-call coverage.
  for(let i=0;i<keys.length;i+=12){const batch=await Promise.all(keys.slice(i,i+12).map(k=>read<UsageMonth>(k)));if(batch.some(x=>!x))throw Error('archive_incomplete');rows.push(...batch as UsageMonth[]);}
  return reply({...range,agents:Object.fromEntries(AGENT_IDS.map(id=>[id,summarizeArchive(rows.filter(m=>m.agent===id),range.from,range.to)]))});
 }catch{return reply({error:'usage_storage_unavailable'},503)}
}
