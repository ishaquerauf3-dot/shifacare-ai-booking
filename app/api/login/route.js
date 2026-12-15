import bcrypt from 'bcryptjs';
import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { COOKIE, signSession } from '@/lib/auth';
export const dynamic = 'force-dynamic';

export async function POST(req) {
  try {
    const { email, password } = await req.json();
    const r = await q('SELECT id,password_hash FROM users WHERE email=$1', [String(email || '').trim().toLowerCase()]);
    const u = r.rows[0];
    if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) {
      return NextResponse.json({ error: 'Wrong email or password.' }, { status: 401 });
    }
    const res = NextResponse.json({ ok: true });
    const https = (req.headers.get('x-forwarded-proto') || '').includes('https');
    res.cookies.set(COOKIE, signSession(u.id), { httpOnly: true, sameSite: 'lax', secure: https, path: '/', maxAge: 7 * 86400 });
    return res;
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: 'Server error. Please try again.' }, { status: 500 });
  }
}
