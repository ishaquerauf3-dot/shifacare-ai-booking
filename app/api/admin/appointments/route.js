import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { adminAppointments, getDoctors } from '@/lib/clinic';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  const u = await currentUser();
  if (!u || !['admin', 'doctor'].includes(u.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 401 });
  const sp = new URL(req.url).searchParams;
  const doctorId = u.role === 'doctor' ? u.doctor_id : Number(sp.get('doctor')) || null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('date') || '') ? sp.get('date') : null;
  const status = ['BOOKED', 'CANCELLED'].includes(sp.get('status')) ? sp.get('status') : null;
  return NextResponse.json({ appointments: await adminAppointments({ doctorId, date, status }), doctors: await getDoctors() });
}
