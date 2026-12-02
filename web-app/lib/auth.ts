import {cookies} from 'next/headers';
import {randomBytes} from 'node:crypto';
import {read,write,remove} from './store';
import {hash,sessionActive} from './auth-core';
export type Admin={email:string;passwordHash:string;passwordSalt:string;credentialVersion:string};
type Session={expiresAt:number;credentialVersion:string};
const COOKIE='agent_monitor_session';
export const admin=()=>read<Admin>('auth/admin.json');
export async function authenticated(){
 const token=(await cookies()).get(COOKIE)?.value;if(!token||!/^[A-Za-z0-9_-]{43}$/.test(token))return false;
 const [a,s]=await Promise.all([admin(),read<Session>('auth/sessions/'+hash(token)+'.json')]);
 return !!a&&sessionActive(s,a.credentialVersion);
}
export async function createSession(a:Admin){
 const token=randomBytes(32).toString('base64url');const expiresAt=Date.now()+30*86400000;
 await write('auth/sessions/'+hash(token)+'.json',{expiresAt,credentialVersion:a.credentialVersion});
 (await cookies()).set(COOKIE,token,{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'strict',path:'/',expires:new Date(expiresAt)});
}
export async function clearSession(){const c=await cookies();const token=c.get(COOKIE)?.value;if(token)await remove('auth/sessions/'+hash(token)+'.json');c.set(COOKIE,'',{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'strict',path:'/',maxAge:0});}
