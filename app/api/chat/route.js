import { currentUser } from '@/lib/auth';
import { handleChat } from '@/lib/assistant';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req) {
  const user = await currentUser();
  if (!user || user.role !== 'patient') return new Response(JSON.stringify({ error: 'Please log in as a patient.' }), { status: 401 });
  const body = await req.json().catch(() => ({}));
  const message = String(body.message || '').trim();
  if (!message) return new Response(JSON.stringify({ error: 'Empty message.' }), { status: 400 });
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (o) => controller.enqueue(enc.encode(JSON.stringify(o) + '\n'));
      try {
        const out = await handleChat(user, message, send, { chip: !!body.chip });
        send({ type: 'final', ...out });
      } catch (e) {
        console.error(e);
        send({ type: 'error', text: 'Something went wrong on our side. Nothing was changed. Please try again.' });
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform' } });
}
