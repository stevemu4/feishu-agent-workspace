import {authenticated} from '../../../lib/auth';
import {read} from '../../../lib/store';
import {freshness,type MonitorState} from '../../../shared/agent-monitor';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function GET(){
 const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','Vary':'Cookie'}});
 try{
  if(!await authenticated())return reply({error:'login_required'},401);
  const state=await read<MonitorState>('monitor/v1/state.json');const now=Date.now();
  return reply({serverTime:now,receivedAt:state?.receivedAt??null,freshness:freshness(state?.receivedAt??null,now),packet:state?{observedAt:state.packet.observedAt,agents:state.packet.agents,...(state.packet.resources?{resources:state.packet.resources}:{})}:null,history:(state?.history??[]).filter(x=>x.at>now-86400000)});
 }catch{return reply({error:'status_storage_unavailable'},503)}
}
