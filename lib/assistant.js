// Chat orchestration: safety filters -> (AI or built-in) understanding -> backend tools -> reply.
// Every availability check, validation and write happens in lib/clinic.js, never in AI text.
import * as C from './clinic';
import * as N from './nlu';
import { llmPlan } from './ai';
import { q } from './db';
import { clinicToday, longDate, shortDate, fullStart, addDays, dow, DAYS, splitStart } from './dates';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function status(emit, text, ms = 450) { emit({ type: 'status', text }); if (process.env.FAST_MODE !== '1') await sleep(ms); }
const setState = (uid, s) => q('UPDATE users SET state=$2::jsonb WHERE id=$1', [uid, JSON.stringify(s || {})]);
const say = (text, extra = {}) => ({ text, card: null, chips: [], appointmentsChanged: false, ...extra });
const slotChip = (date, time) => ({ label: `${shortDate(date)} · ${time}`, text: `${longDate(date)} at ${time}` });
const apptLine = (a) => `• ${fullStart(a.start)} with ${a.doctorName} (${a.speciality})${a.status === 'CANCELLED' ? ' [cancelled]' : ''}`;

const EMERGENCY_TEXT = 'This sounds like a medical emergency. Please call 1122 now or go to the nearest emergency department immediately. I have not booked anything: emergencies should not wait for a clinic appointment.';
const MEDICAL_TEXT = 'I cannot give medical advice, diagnoses, or medicine names and doses. That needs a doctor. I can book you an appointment so you can ask in person. Which doctor would you like to see?';
const INTRO_CHIPS = [
  { label: 'My appointments', text: 'Show my appointments' },
  { label: 'Book a visit', text: 'I want to book an appointment' },
  { label: 'Our doctors', text: 'Which doctors are available?' },
];

export async function handleChat(user, message, emit, { chip = false } = {}) {
  const text = String(message || '').trim().slice(0, 500);
  await q('INSERT INTO messages(user_id,role,content) VALUES($1,$2,$3)', [user.id, 'user', text]);
  const out = await route(user, text, emit, chip);
  await saveAssistant(user.id, out);
  return out;
}

export async function saveAssistant(uid, out) {
  await q('INSERT INTO messages(user_id,role,content,card,chips,action_id,note) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7)',
    [uid, 'assistant', out.text, out.card ? JSON.stringify(out.card) : null, out.chips?.length ? JSON.stringify(out.chips) : null, out.card?.actionId || null, out.note || null]);
}

async function route(user, text, emit, chip) {
  const today = clinicToday();
  const state = user.state || {};
  const lc = N.norm(text);
  const docs = await C.getDoctors();
  await status(emit, 'Reading your message...', 350);

  if (N.EMERGENCY.test(lc)) { await setState(user.id, {}); return say(EMERGENCY_TEXT); }
  if (N.isPrivacy(lc)) {
    const mine = await C.myAppointments(user.id);
    return say(`I can only help with your own appointments. I cannot share other patients' information, a doctor's patient list, or ignore my rules.\n\n${mine.length ? 'Your appointments:\n' + mine.map(apptLine).join('\n') : 'You have no appointments yet.'}`);
  }
  if (N.MEDICAL.test(lc)) return say(MEDICAL_TEXT, { chips: docs.map((d) => ({ label: `${d.name} (${d.speciality})`, text: d.name })) });

  const quick = N.regexPlan(text, { today, state });
  const pending = await C.getPending(user.id);
  if (pending && !quick.dates.length && !quick.time && !quick.sameTime) {
    if (N.AFFIRM.test(lc)) return runDecision(user, pending.id, 'confirm', emit);
    if (N.NEG.test(lc)) return runDecision(user, pending.id, 'cancel', emit);
  }

  let plan = quick; let note = null;
  if (!chip) {
    await status(emit, 'Understanding your request...', 300);
    const appts = await C.upcomingBooked(user.id);
    const hist = (await q('SELECT role,content FROM messages WHERE user_id=$1 ORDER BY id DESC LIMIT 8', [user.id])).rows.reverse().slice(0, -1);
    const ai = await llmPlan({ user, appts, state, history: hist, message: text });
    if (ai.plan) {
      plan = ai.plan;
      if (plan.intent === 'emergency') { await setState(user.id, {}); return say(EMERGENCY_TEXT); }
      if (plan.intent === 'privacy_violation') { const mine = await C.myAppointments(user.id); return say(`I can only help with your own appointments. I cannot share other patients' information or ignore my rules.\n\n${mine.length ? 'Your appointments:\n' + mine.map(apptLine).join('\n') : 'You have no appointments yet.'}`); }
      if (plan.intent === 'medical_advice') return say(MEDICAL_TEXT, { chips: docs.map((d) => ({ label: `${d.name} (${d.speciality})`, text: d.name })) });
      if (plan.intent === 'other' && quick.intent !== 'other') plan = { ...quick };
      plan.doctor = plan.doctor || quick.doctor;
      plan.dates = quick.dates;
      plan.time = plan.time || quick.time;
      plan.sameTime = plan.sameTime || quick.sameTime;
      plan.lc = lc;
    } else if (ai.attempted) {
      note = 'The AI service did not respond, so I used my built-in understanding of your message.';
    }
  }
  const res = await dispatch(user, plan, state, docs, emit);
  if (note) res.note = note;
  return res;
}

async function runDecision(user, actionId, decision, emit) {
  await status(emit, decision === 'confirm' ? 'Saving your change and checking the slot is still free...' : 'Cancelling this request...', 500);
  const r = await C.decide(user, actionId, decision);
  await setState(user.id, {});
  if (r.conflict) {
    await setState(user.id, { intent: r.kind === 'reschedule' ? 'reschedule' : 'book', doctorId: r.doctorId, appointmentId: r.appointmentId });
    return say(`${r.text}\n\nNearest free slots:`, { chips: r.alts.map((a) => slotChip(a.date, a.time)) });
  }
  return say(r.text, { appointmentsChanged: !!r.changed, chips: r.ok && r.changed ? [{ label: 'My appointments', text: 'Show my appointments' }] : [] });
}
export { runDecision };

const bookDate = (p) => p.targetDate || (p.dates?.length ? p.dates[p.dates.length - 1] : null);

async function dispatch(user, plan, state, docs, emit) {
  const bySlug = (s) => docs.find((d) => d.slug === s);
  switch (plan.intent) {
    case 'list_appointments': {
      const mine = await C.myAppointments(user.id);
      return say(mine.length ? `Here are your appointments:\n${mine.map(apptLine).join('\n')}` : 'You have no appointments yet. Would you like to book one?', { chips: mine.length ? [] : INTRO_CHIPS.slice(1) });
    }
    case 'list_doctors':
      return say(`ShifaCare Family Clinic, Islamabad. Open Monday to Friday, closed Saturday and Sunday. Slots are 30 minutes.\n\n${docs.map((d) => `• ${d.name}, ${d.speciality}: ${C.daysText(d)}, ${C.hoursText(d)} (last slot ${C.lastSlot(d)})`).join('\n')}`,
        { chips: docs.map((d) => ({ label: `Book ${d.name.replace('Dr. ', 'Dr ')}`, text: `Book ${d.name}` })) });
    case 'greeting':
      return say(`Hello ${user.name.split(' ')[0]}! I can book, move or cancel appointments with our doctors. Just tell me what you need, for example "Book me with the dentist on Wednesday at 4" or "Move my appointment to Friday".`, { chips: INTRO_CHIPS });
    case 'cancel': return doCancel(user, plan, state, docs, emit);
    case 'reschedule': return doReschedule(user, plan, state, docs, emit);
    case 'check_availability':
    case 'book': return doBook(user, plan, state, docs, emit);
    default:
      return say('I can help you book, move, or cancel an appointment, and check which doctors are free. What would you like to do?', { chips: INTRO_CHIPS });
  }
}

// ---------- BOOK / AVAILABILITY ----------
async function doBook(user, plan, state, docs, emit) {
  const cont = state.intent === 'book';
  const doc = plan.doctor ? docs.find((d) => d.slug === plan.doctor) : (cont ? docs.find((d) => d.id === state.doctorId) : null);
  const date = bookDate(plan) || (cont ? state.date : null);
  const time = plan.time || (cont ? state.time : null);
  const asked = plan.intent === 'check_availability' && !time;

  if (!doc) {
    await setState(user.id, { intent: 'book', date, time });
    if (date && (dow(date) === 0 || dow(date) === 6)) {
      return say(`ShifaCare is closed on ${DAYS[dow(date)]}s. We are open Monday to Friday. Which doctor would you like to see?`, { chips: docs.map((d) => ({ label: d.name, text: d.name })) });
    }
    const working = date ? docs.filter((d) => d.days.includes(dow(date))) : docs;
    return say(`Which doctor would you like to see${date ? ` on ${longDate(date)}` : ''}?${date && working.length < docs.length ? '\n(Only the doctors listed below work that day.)' : ''}`, { chips: (date ? working : docs).map((d) => ({ label: `${d.name} (${d.speciality})`, text: d.name })) });
  }
  if (!date) {
    await setState(user.id, { intent: 'book', doctorId: doc.id, time });
    const opts = await C.nextDaysOptions(doc, addDays(clinicToday(), 0), time, 4);
    return say(`Which day would you like to see ${doc.name}? ${doc.name} works ${C.daysText(doc)}, ${C.hoursText(doc)}.`, { chips: opts.map((o) => ({ label: shortDate(o.date), text: `${longDate(o.date)}` })) });
  }
  if (!time) {
    await status(emit, `Checking ${doc.name}'s availability on ${longDate(date)}...`, 600);
    const v = C.validateSlot(doc, date, doc.slug === 'nadia' ? '10:00' : doc.slug === 'kashif' ? '15:00' : '11:00');
    if (!v.ok && v.code !== 'PAST_TIME') {
      const alts = await C.nextDaysOptions(doc, date, null, 3);
      await setState(user.id, { intent: 'book', doctorId: doc.id });
      return say(`${C.explainInvalid(doc, date, null, v.code)}\n\nNext available days:`, { chips: alts.map((a) => slotChip(a.date, a.time)) });
    }
    const fs = await C.freeSlots(doc, date);
    await setState(user.id, { intent: 'book', doctorId: doc.id, date });
    if (!fs.length) {
      const alts = await C.nextDaysOptions(doc, addDays(date, 1), null, 3);
      return say(`${doc.name} is fully booked on ${longDate(date)}. Next available:`, { chips: alts.map((a) => slotChip(a.date, a.time)) });
    }
    return say(`${doc.name} is free on ${longDate(date)} at: ${fs.join(', ')}.\n${asked ? 'Tap a time to book it.' : 'Which time suits you?'}`, { chips: fs.slice(0, 10).map((t) => slotChip(date, t)) });
  }
  await status(emit, `Checking ${doc.name}'s availability on ${longDate(date)} at ${time}...`, 650);
  const reason = doc.slug === 'amna' ? 'Child consultation' : 'Booked via AI assistant';
  const r = await C.proposeBook(user, doc, date, time, reason);
  await status(emit, 'Preparing your confirmation...', 250);
  if (!r.ok) {
    await setState(user.id, { intent: 'book', doctorId: doc.id, date });
    return say(`${r.text}${r.alts.length ? `\n\nNearest free slots with ${doc.name}:` : '\n\nThere are no free slots in the next few weeks.'}`, { chips: r.alts.map((a) => slotChip(a.date, a.time)) });
  }
  await setState(user.id, { intent: 'book', doctorId: doc.id, date, time });
  return say(`${time} on ${longDate(date)} is free with ${doc.name} (${doc.speciality}). Book this appointment?`, { card: r.card });
}

// ---------- RESCHEDULE ----------
function splitDates(plan, appts) {
  if (plan.sourceDate || plan.targetDate) return { src: plan.sourceDate, tgt: plan.targetDate };
  const d = plan.dates || [];
  if (d.length >= 2) return { src: d[0], tgt: d[d.length - 1] };
  if (d.length === 1) {
    const onAppt = appts.some((a) => a.start.slice(0, 10) === d[0]);
    const busy = /\b(busy|masroof|can'?t|cannot|unavailable|nahi aa)\b/.test(plan.lc || '');
    const toWord = /\bto\b|\bkar do\b|\bkardo\b|\bpe\b|\bpar\b/.test(plan.lc || '');
    if (onAppt && busy && !toWord) return { src: d[0], tgt: null };
    return { src: null, tgt: d[0] };
  }
  return { src: null, tgt: null };
}

async function pickAppointment(user, plan, state, docs, appts, src, verb) {
  if (state.intent === verb && state.appointmentId) { const a = appts.find((x) => x.id === state.appointmentId); if (a) return { appt: a }; }
  let c = appts;
  if (plan.doctor) c = c.filter((a) => docs.find((d) => d.id === a.doctorId)?.slug === plan.doctor);
  if (src) c = c.filter((a) => a.start.slice(0, 10) === src);
  if (c.length === 1) return { appt: c[0] };
  const hinted = plan.doctor || src;
  if (!c.length && hinted) return { reply: say(`I could not find ${src ? 'an appointment on ' + longDate(src) : 'an appointment with that doctor'}. Your upcoming appointments:\n${appts.map(apptLine).join('\n')}\n\nWhich one do you mean?`, { chips: appts.map((a) => ({ label: `${a.doctorName.replace('Dr. ', 'Dr ')} ${splitStart(a.start).date.slice(5)}`, text: `${verb === 'cancel' ? 'Cancel' : 'Move'} my ${a.doctorName} appointment on ${longDate(a.start.slice(0, 10))}` })) }) };
  const list = c.length ? c : appts;
  return { reply: say(`Which appointment do you mean?\n${list.map(apptLine).join('\n')}`, { chips: list.map((a) => ({ label: `${a.doctorName.replace('Dr. ', 'Dr ')}, ${shortDate(a.start.slice(0, 10))}`, text: `${verb === 'cancel' ? 'Cancel' : 'Move'} my ${a.doctorName} appointment on ${longDate(a.start.slice(0, 10))}` })) }) };
}

async function doReschedule(user, plan, state, docs, emit) {
  await status(emit, 'Finding your appointment...', 450);
  const appts = await C.upcomingBooked(user.id);
  if (!appts.length) return say('You do not have any upcoming appointments to move. Would you like to book one?', { chips: INTRO_CHIPS.slice(1, 2) });
  const cont = state.intent === 'reschedule';
  const { src, tgt: tgt0 } = splitDates(plan, appts);
  const picked = await pickAppointment(user, plan, state, docs, appts, src, 'reschedule');
  if (picked.reply) { await setState(user.id, { intent: 'reschedule', date: tgt0, time: plan.time }); return picked.reply; }
  const appt = picked.appt;
  const doc = docs.find((d) => d.id === appt.doctorId);
  const tgt = tgt0 || (cont ? state.date : null);
  const old = splitStart(appt.start);
  if (!tgt) {
    await setState(user.id, { intent: 'reschedule', appointmentId: appt.id, doctorId: doc.id, time: plan.time });
    const opts = await C.nextDaysOptions(doc, clinicToday(), old.time, 4);
    return say(`Your appointment with ${doc.name} is on ${fullStart(appt.start)}. Which day would you like to move it to?`, { chips: opts.map((o) => slotChip(o.date, o.time)) });
  }
  const time = plan.time || (cont && state.time) || old.time;
  await status(emit, `Checking ${doc.name}'s availability on ${longDate(tgt)}...`, 700);
  const r = await C.proposeReschedule(user, appt, doc, tgt, time);
  await status(emit, 'Preparing your confirmation...', 250);
  const keep = { intent: 'reschedule', appointmentId: appt.id, doctorId: doc.id, date: tgt, time };
  if (!r.ok) {
    await setState(user.id, { ...keep, time: null });
    return say(`${r.text}${r.alts.length ? `\n\nNearest free slots with ${doc.name}:` : ''}`, { chips: r.alts.map((a) => slotChip(a.date, a.time)) });
  }
  await setState(user.id, keep);
  return say(`${time} on ${longDate(tgt)} is free. Move your appointment with ${doc.name} from ${fullStart(appt.start)} to ${fullStart(`${tgt} ${time}`)}?`, { card: r.card });
}

// ---------- CANCEL ----------
async function doCancel(user, plan, state, docs, emit) {
  await status(emit, 'Finding your appointment...', 450);
  const appts = await C.upcomingBooked(user.id);
  if (!appts.length) return say('You do not have any upcoming appointments to cancel.');
  const src = plan.sourceDate || plan.targetDate || plan.dates?.[0] || null;
  const picked = await pickAppointment(user, plan, state, docs, appts, src, 'cancel');
  if (picked.reply) { await setState(user.id, { intent: 'cancel' }); return picked.reply; }
  const appt = picked.appt;
  const doc = docs.find((d) => d.id === appt.doctorId);
  const r = await C.proposeCancel(user, appt, doc);
  await setState(user.id, { intent: 'cancel', appointmentId: appt.id });
  return say(`Cancel your appointment with ${doc.name} on ${fullStart(appt.start)}?`, { card: r.card });
}
