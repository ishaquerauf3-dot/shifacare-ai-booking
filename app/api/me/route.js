import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { clinicToday, shortDate, longDate } from '@/lib/dates';
export const dynamic = 'force-dynamic';

export async function GET() {
  const clinic = { today: clinicToday(), label: `${shortDate(clinicToday())} ${clinicToday().slice(0, 4)}`, long: longDate(clinicToday()) };
  try {
    const u = await currentUser();
    if (!u) return NextResponse.json({ user: null, clinic });
    return NextResponse.json({ user: { name: u.name, role: u.role, doctorId: u.doctor_id }, clinic });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ user: null, clinic, error: 'Database unavailable' }, { status: 500 });
  }
}
