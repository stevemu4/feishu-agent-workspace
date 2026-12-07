import {parseUsageMonth,mergeUsageMonth,archiveKey,validHistorySignature,type UsageMonth} from '../../../../shared/usage-history';
import {MONITOR_PUBLIC_KEY} from '../../../../shared/agent-monitor-public-key';
import {read,write} from '../../../../lib/store';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function POST(request:Request){
 const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
 if(request.headers.has('origin')||request.headers.has('cookie'))return reply({error:'collector_only'},403);
 if(!request.headers.get('content-type')?.startsWith('application/json'))return reply({error:'json_required'},415);
 const reader=request.body?.getReader();if(!reader)return reply({error:'body_required'},400);
 let size=0;const chunks:Uint8Array[]=[];while(true){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>64000){await reader.cancel();return reply({error:'too_large'},413)}chunks.push(r.value);}
 const body=Buffer.concat(chunks).toString('utf8');
 if(!validHistorySignature(body,request.headers.get('x-agent-signature'),MONITOR_PUBLIC_KEY))return reply({error:'invalid_signature'},401);
 let packet;try{packet=parseUsageMonth(JSON.parse(body));}catch(e){return reply({error:(e as Error).message==='clock_out_of_range'?'clock_out_of_range':'invalid_usage_archive'},400);}
 try{const key=archiveKey(packet.agent,packet.month),old=await read<UsageMonth>(key),next=mergeUsageMonth(old,packet);if(next!==old)await write(key,next);return reply({ok:true,agent:next.agent,month:next.month,days:next.days.length});}
 catch(e){return reply({error:(e as Error).message==='ledger_regression'?'ledger_regression':'storage_unavailable'},(e as Error).message==='ledger_regression'?409:503);}
}
