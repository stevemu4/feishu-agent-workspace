import Brand from '../components/brand';
import LoginForm from './login-form';
import {redirect} from 'next/navigation';
import {authenticated} from '../../lib/auth';
export const dynamic='force-dynamic';
const ERRORS:Record<string,string>={locked:'尝试次数太多，15 分钟后再试。',unavailable:'登录服务暂时不可用，稍后再试。',invalid:'邮箱或密码有误，请核对后重试。'};
export default async function Login({searchParams}:{searchParams:Promise<{error?:string}>}){
 if(await authenticated())redirect('/');const {error}=await searchParams;
 return <div className="agentOps loginPage"><main className="login">
  <p className="brand"><Brand/></p>
  <h1>登录 Agent OPS</h1>
  <p className="muted">仅供管理员查看运行状态与模型费用</p>
  <LoginForm error={error?(ERRORS[error]??ERRORS.invalid):null}/>
 </main></div>;
}
