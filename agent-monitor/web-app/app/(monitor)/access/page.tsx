import {redirect} from 'next/navigation';
import {monitorRole} from '../../../lib/auth';
import Dashboard from '../../dashboard';

export const dynamic = 'force-dynamic';

export default async function Access() {
  const role = await monitorRole();
  if (!role) redirect('/login');
  if (role === 'admin') return <Dashboard view="access"/>;

  return <main className="monitorPage">
    <section className="verdict" aria-labelledby="access-notice">
      <h1 id="access-notice" className="verdictText">此内容仅超级管理员可以访问</h1>
    </section>
  </main>;
}
