import {monitorPath} from '../../../shared/navigation';
import {admin,viewer,createSession} from '../../../lib/auth';
import {normalizeEmail,passwordsMatch,validOrigin,hash} from '../../../lib/auth-core';
import {read,write} from '../../../lib/store';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function POST(request:Request){
 const origin=process.env.MONITOR_ORIGIN||'https://monitor.auspex-ai.cn';
 if(!validOrigin(request.headers.get('origin'),process.env.NODE_ENV==='production',origin))return new Response('Forbidden',{status:403});
 const destination=process.env.NODE_ENV==='production'?origin:'http://127.0.0.1:3218';
 const go=(p:string)=>Response.redirect(new URL(p,destination),303);
 if(!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))return new Response('Form required',{status:415});
 const reader=request.body?.getReader();if(!reader)return new Response('Body required',{status:400});let size=0;const chunks:Uint8Array[]=[];
 while(true){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>4096){await reader.cancel();return new Response('Too large',{status:413})}chunks.push(r.value)}
 const form=new URLSearchParams(Buffer.concat(chunks).toString('utf8'));const email=normalizeEmail(form.get('email')??'');const password=form.get('password')??'';
 const next=monitorPath(form.get('next'));
 const problem=(code:string)=>go('/login?error='+code+'&next='+encodeURIComponent(next));
 if(email.length>254||password.length>128)return problem('invalid');
 try{
  const owner = await admin();
  if (!owner) return problem('unavailable');
  const role = email === owner.email ? 'admin' : 'viewer';
  const account = role === 'admin' ? owner : await viewer(email);
  // Keep the existing administrator budget and bound storage for unknown addresses.
  const key='auth/attempts/'+hash(account?.email ?? 'unknown addresses')+'.json';const now=Date.now();const previous=await read<{count:number;since:number}>(key);const attempt=previous&&now-previous.since<900000?previous:{count:0,since:now};
  if(attempt.count>=10)return problem('locked');
  await write(key,{...attempt,count:attempt.count+1});
  const credentials = account ?? owner;
  const match = await passwordsMatch(password, credentials.passwordSalt, credentials.passwordHash);
  if(!account||email!==account.email||!match)return problem('invalid');
  await createSession(account,role);await write(key,{count:0,since:now});return go(next);
 }catch{return problem('unavailable')}
}
