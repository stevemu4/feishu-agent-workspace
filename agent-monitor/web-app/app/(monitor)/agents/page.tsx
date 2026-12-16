import {loginPath,type Query} from '../../../shared/navigation';
import {redirect} from 'next/navigation';
import {monitorRole} from '../../../lib/auth';
import Dashboard from '../../dashboard';
export const dynamic='force-dynamic';
export default async function Agents({searchParams}:{searchParams:Promise<Query>}){if(!await monitorRole())redirect(loginPath('/agents',await searchParams));return <Dashboard view="agents"/>}
