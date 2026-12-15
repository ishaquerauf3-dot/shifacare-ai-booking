import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { decide } from '@/lib/clinic';
import { saveAssistant } from '@/lib/assistant';
import { q } from '@/lib/db';
export const dynamic = 'force-dynamic';

// Confirm / Cancel buttons on a confirmation card. The only way (besides typing "yes") data changes.
export async function POST(req) {
  const u = await currentUser();
  if (!u || u.role !== 'patient') return NextResponse.json({ error: 'Not allowed' }, { status: 401 });
  const { actionId, decision } = await req.json().catch(() => ({}));
  if (!actionId || !['confirm', 'cancel'].includes(decision)) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  try {
    const r = await decide(u, actionId, decision);
    await q("UPDATE users SET state='{}'::jsonb WHERE id=$1", [u.id]);
    let text = r.text; let chips = [];
    if (r.conflict) {
      chips = r.alts.map((a) => ({ label: a.date.slice(5) + ' ' + a.time, text: `${a.date} at ${a.time}` }));
      await q('UPDATE users SET state=$2::jsonb WHERE id=$1', [u.id, JSON.stringify({ intent: r.kind === 'reschedule' ? 'reschedule' : 'book', doctorId: r.doctorId, appointmentId: r.appointmentId })]);
      text += '\n\nNearest free slots:';
    }
    await saveAssistant(u.id, { text, chips });
    return NextResponse.json({ ok: !!r.ok, text, chips, changed: !!r.changed });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: 'Could not save the change. Nothing was changed. Please try again.' }, { status: 500 });
  }
}
