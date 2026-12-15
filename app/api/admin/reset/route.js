import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { resetDemo } from '@/lib/db';
export const dynamic = 'force-dynamic';

export async function POST() {
  const u = await currentUser();
  if (!u || u.role !== 'admin') return NextResponse.json({ error: 'Only reception can reset demo data.' }, { status: 403 });
  await resetDemo();
  return NextResponse.json({ ok: true });
}
