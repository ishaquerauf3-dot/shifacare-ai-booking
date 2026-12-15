import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { myAppointments } from '@/lib/clinic';
export const dynamic = 'force-dynamic';

export async function GET() {
  const u = await currentUser();
  if (!u || u.role !== 'patient') return NextResponse.json({ error: 'Not allowed' }, { status: 401 });
  return NextResponse.json({ appointments: await myAppointments(u.id) });
}
