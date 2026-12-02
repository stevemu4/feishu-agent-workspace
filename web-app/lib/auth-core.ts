import {createHash,pbkdf2,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
const derive=promisify(pbkdf2);
export const hash=(value:string)=>createHash('sha256').update(value).digest('base64url');
export const normalizeEmail=(email:string)=>email.trim().toLowerCase();
export async function passwordsMatch(password:string,salt:string,expectedHash:string){
 if(password.length<8||password.length>128)return false;
 const expected=Buffer.from(expectedHash,'base64url');
 const actual=await derive(password,Buffer.from(salt,'base64url'),100000,32,'sha256');
 return expected.length===actual.length&&timingSafeEqual(actual,expected);
}
export function validOrigin(origin:string|null,production:boolean,configured='https://monitor.auspex-ai.cn'){
 if(!origin)return false;
 return origin===configured||!production&&origin==='http://127.0.0.1:3218';
}
export function sessionActive(value:{expiresAt:number;credentialVersion?:string}|null,version:string,now=Date.now()){
 return !!value&&Number.isFinite(value.expiresAt)&&value.expiresAt>now&&value.credentialVersion===version;
}
