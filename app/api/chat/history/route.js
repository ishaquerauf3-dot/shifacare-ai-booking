import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { q } from '@/lib/db';
export const dynamic = 'force-dynamic';

export async function GET() {
  const u = await currentUser();
  if (!u || u.role !== 'patient') return NextResponse.json({ error: 'Not allowed' }, { status: 401 });
  const r = await q(
    `SELECT m.id,m.role,m.content,m.card,m.chips,m.note,p.status AS action_status
     FROM messages m LEFT JOIN pending_actions p ON p.id=m.action_id
     WHERE m.user_id=$1 ORDER BY m.id DESC LIMIT 60`, [u.id]);
  return NextResponse.json({ messages: r.rows.reverse().map((m) => ({ id: m.id, role: m.role, text: m.content, card: m.card, chips: m.chips || [], note: m.note, actionStatus: m.action_status })) });
}
