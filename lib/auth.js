import crypto from 'crypto';
import { cookies } from 'next/headers';
import { q } from './db';

export const COOKIE = 'sc_session';
const secret = () => process.env.SESSION_SECRET || 'shifacare-dev-secret-change-me';
const mac = (body) => crypto.createHmac('sha256', secret()).update(body).digest('base64url');

export function signSession(uid) {
  const body = Buffer.from(JSON.stringify({ uid, exp: Date.now() + 7 * 864e5 })).toString('base64url');
  return `${body}.${mac(body)}`;
}

export function readSession(tok) {
  if (!tok || !tok.includes('.')) return null;
  const [body, sig] = tok.split('.');
  const good = mac(body);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}

export async function currentUser() {
  const s = readSession(cookies().get(COOKIE)?.value);
  if (!s) return null;
  const r = await q('SELECT id,email,name,role,doctor_id,state FROM users WHERE id=$1', [s.uid]);
  return r.rows[0] || null;
}
