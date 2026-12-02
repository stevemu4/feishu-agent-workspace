import {parsePacket,validSignature,updateState,type MonitorState} from '../../../shared/agent-monitor';
import {MONITOR_PUBLIC_KEY} from '../../../shared/agent-monitor-public-key';
import {read,write} from '../../../lib/store';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function POST(request:Request){
 const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
 if(request.headers.has('origin')||request.headers.has('cookie'))return reply({error:'collector_only'},403);
 if(!request.headers.get('content-type')?.startsWith('application/json'))return reply({error:'json_required'},415);
 const reader=request.body?.getReader();if(!reader)return reply({error:'body_required'},400);
 let size=0;const chunks:Uint8Array[]=[];
 while(true){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>16000){await reader.cancel();return reply({error:'too_large'},413)}chunks.push(r.value)}
 const body=Buffer.concat(chunks).toString('utf8');
 if(!validSignature(body,request.headers.get('x-agent-signature'),MONITOR_PUBLIC_KEY))return reply({error:'invalid_signature'},401);
 let packet;try{packet=parsePacket(JSON.parse(body))}catch{return reply({error:'invalid_packet'},400)}
 try{const previous=await read<MonitorState>('monitor/v1/state.json');const state=updateState(previous,packet);if(state!==previous)await write('monitor/v1/state.json',state);return reply({ok:true,receivedAt:state.receivedAt,observedAt:state.packet.observedAt});}
 catch(e){if((e as Error).message==='clock_out_of_range')return reply({error:'clock_out_of_range'},422);return reply({error:'storage_unavailable'},503)}
}
