import {redirect} from 'next/navigation';
import {monitorRole} from '../../lib/auth';
import Dashboard from '../dashboard';
export const dynamic='force-dynamic';
export default async function Page(){if(!await monitorRole())redirect('/login');return <Dashboard/>}
