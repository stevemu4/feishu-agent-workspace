import {monitorRole} from '../../../lib/auth';
import {read,listKeys} from '../../../lib/store';
import {readArchiveRange} from '../../../lib/archive-reader';
import {selectRange,type UsageMonth,type Coverage} from '../../../shared/usage-history';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function GET(request:Request){
 const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','Vary':'Cookie'}});
 try{
  if(!await monitorRole())return reply({error:'login_required'},401);
  let range;try{range=selectRange(new URL(request.url).searchParams)}catch{return reply({error:'invalid_date_range'},400)}
  const keys=await listKeys('usage/v1/');
  const agents=await readArchiveRange(keys,range,key=>read<UsageMonth>(key),key=>read<Coverage>(key));
  return reply({...range,agents});
 }catch{return reply({error:'usage_storage_unavailable'},503)}
}
