import {cookies} from 'next/headers';
import {randomBytes} from 'node:crypto';
import {read,write,remove} from './store';
import {hash,sessionActive} from './auth-core';

type Role = 'admin' | 'viewer';
type Account = {email: string; passwordHash: string; passwordSalt: string; credentialVersion: string};
type Session = {expiresAt: number; credentialVersion: string; email?: string};
const sessions = {
  admin: {cookie: 'agent_monitor_session', directory: 'auth/sessions/'},
  viewer: {cookie: 'agent_monitor_viewer', directory: 'auth/viewer-sessions/'},
} as const;
const cookieOptions = {httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict' as const, path: '/'};

export const admin = () => read<Account>('auth/admin.json');
export const viewer = (email: string) => read<Account>('auth/viewers/' + hash(email) + '.json');

async function active(role: Role) {
  const {cookie, directory} = sessions[role];
  const token = (await cookies()).get(cookie)?.value;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const session = await read<Session>(directory + hash(token) + '.json');
  if (!session) return false;
  if (role === 'admin') {
    const account = await admin();
    return !!account && sessionActive(session, account.credentialVersion);
  }
  if (!session.email) return false;
  const account = await viewer(session.email);
  return !!account && account.email === session.email && sessionActive(session, account.credentialVersion);
}

export const authenticated = () => active('admin');
export async function monitorRole(): Promise<Role | null> {
  if (await authenticated()) return 'admin';
  return await active('viewer') ? 'viewer' : null;
}

export async function clearSession() {
  const jar = await cookies();
  for (const {cookie, directory} of Object.values(sessions)) {
    const token = jar.get(cookie)?.value;
    if (!token) continue;
    if (/^[A-Za-z0-9_-]{43}$/.test(token)) await remove(directory + hash(token) + '.json');
    jar.set(cookie, '', {...cookieOptions, maxAge: 0});
  }
}

export async function createSession(account: Account, role: Role) {
  await clearSession();
  const token = randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + 30 * 86400000;
  const {cookie, directory} = sessions[role];
  const session: Session = {expiresAt, credentialVersion: account.credentialVersion};
  if (role === 'viewer') session.email = account.email;
  await write(directory + hash(token) + '.json', session);
  (await cookies()).set(cookie, token, {...cookieOptions, expires: new Date(expiresAt)});
}
