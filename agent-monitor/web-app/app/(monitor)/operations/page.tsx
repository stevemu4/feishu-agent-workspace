import {loginPath,type Query} from '../../../shared/navigation';
import {redirect} from 'next/navigation';
import {monitorRole} from '../../../lib/auth';
import Dashboard from '../../dashboard';
export const dynamic='force-dynamic';
export default async function Page({searchParams}:{searchParams:Promise<Query>}){if(!await monitorRole())redirect(loginPath('/operations',await searchParams));return <Dashboard/>}
