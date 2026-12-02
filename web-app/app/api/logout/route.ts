import {clearSession} from '../../../lib/auth';
import {validOrigin} from '../../../lib/auth-core';
export async function POST(request:Request){
 const origin=process.env.MONITOR_ORIGIN||'https://monitor.auspex-ai.cn';
 if(!validOrigin(request.headers.get('origin'),process.env.NODE_ENV==='production',origin))return new Response('Forbidden',{status:403});
 await clearSession();return Response.redirect(new URL('/login',process.env.NODE_ENV==='production'?origin:'http://127.0.0.1:3218'),303);
}
