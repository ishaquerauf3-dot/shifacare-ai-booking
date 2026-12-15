// Business rules: availability, validation, double-booking protection, confirmed changes.
// The AI never touches this logic's decisions: it only picks WHAT to ask for.
import crypto from 'crypto';
import { q, tx } from './db';
import { addDays, dow, toMin, toHHMM, longDate, fullStart, splitStart, clinicToday, clinicNowTime, DAYS, DAY_SHORT } from './dates';

let DOCS = null;
export async function getDoctors() {
  if (DOCS) return DOCS;
  const r = await q('SELECT * FROM doctors ORDER BY id');
  DOCS = r.rows.map((d) => ({ id: d.id, slug: d.slug, name: d.name, speciality: d.speciality, days: d.days, startMin: d.start_min, endMin: d.end_min }));
  return DOCS;
}
export const hoursText = (d) => `${toHHMM(d.startMin)}-${toHHMM(d.endMin)}`;
export const daysText = (d) => d.days.map((x) => DAY_SHORT[x]).join(', ');
export const lastSlot = (d) => toHHMM(d.endMin - 30);
export const slotTimes = (d) => { const o = []; for (let m = d.startMin; m + 30 <= d.endMin; m += 30) o.push(toHHMM(m)); return o; };

export function validateSlot(doc, date, time) {
  const today = clinicToday();
  if (!/^\d{2}:\d{2}$/.test(time || '')) return { ok: false, code: 'BAD_TIME' };
  if (date < today) return { ok: false, code: 'PAST' };
  const d = dow(date);
  if (d === 0 || d === 6) return { ok: false, code: 'CLOSED' };
  if (!doc.days.includes(d)) return { ok: false, code: 'NOT_WORKING' };
  const m = toMin(time);
  if (m < doc.startMin || m + 30 > doc.endMin) return { ok: false, code: 'OUTSIDE_HOURS' };
  if (m % 30 !== 0) return { ok: false, code: 'NOT_ON_GRID' };
  if (date === today && m <= toMin(clinicNowTime())) return { ok: false, code: 'PAST_TIME' };
  return { ok: true };
}

export function explainInvalid(doc, date, time, code) {
  const today = clinicToday();
  const dn = DAYS[dow(date)];
  switch (code) {
    case 'PAST': return `${longDate(date)} has already passed. The clinic date today is ${longDate(today)}.`;
    case 'PAST_TIME': return `${time} has already passed today (${longDate(today)}).`;
    case 'CLOSED': return `ShifaCare is closed on ${dn}s. We are open Monday to Friday only.`;
    case 'NOT_WORKING': return `${doc.name} does not work on ${dn}s. ${doc.name} sees patients on ${daysText(doc)} (${hoursText(doc)}).`;
    case 'OUTSIDE_HOURS': return `${time} is outside ${doc.name}'s hours. ${doc.name} sees patients ${hoursText(doc)} and the last bookable slot is ${lastSlot(doc)}.`;
    case 'NOT_ON_GRID': return `Appointments are in 30-minute slots (for example ${toHHMM(doc.startMin)}, ${toHHMM(doc.startMin + 30)}), so ${time} is not a valid start time.`;
    default: return `I could not understand that time. Please give a time like 11:00 or 4 pm.`;
  }
}

export async function isFree(doc, date, time) {
  const r = await q("SELECT 1 FROM appointments WHERE doctor_id=$1 AND start_at=$2 AND status='BOOKED'", [doc.id, `${date} ${time}`]);
  return r.rowCount === 0;
}

export async function freeSlots(doc, date) {
  const today = clinicToday();
  const d = dow(date);
  if (date < today || d === 0 || d === 6 || !doc.days.includes(d)) return [];
  const r = await q("SELECT start_at FROM appointments WHERE doctor_id=$1 AND status='BOOKED' AND start_at LIKE $2", [doc.id, `${date} %`]);
  const taken = new Set(r.rows.map((x) => x.start_at.slice(11, 16)));
  const now = toMin(clinicNowTime());
  return slotTimes(doc).filter((t) => !taken.has(t) && !(date === today && toMin(t) <= now));
}

const byCloseness = (target) => (a, b) => Math.abs(toMin(a) - target) - Math.abs(toMin(b) - target) || toMin(a) - toMin(b);

// One nearest free slot on each of the next working days.
export async function nextDaysOptions(doc, fromDate, time, n = 3) {
  const target = time ? toMin(time) : doc.startMin;
  const out = [];
  for (let i = 0; i <= 30 && out.length < n; i++) {
    const date = addDays(fromDate, i);
    const fs = await freeSlots(doc, date);
    if (fs.length) out.push({ date, time: [...fs].sort(byCloseness(target))[0] });
  }
  return out;
}

// Nearest free slots: same day first (closest to the wanted time), topped up from the following days.
export async function nearestFree(doc, date, time, n = 3) {
  const today = clinicToday();
  const start = date < today ? today : date;
  const target = time ? toMin(time) : doc.startMin;
  const same = (await freeSlots(doc, start)).sort(byCloseness(target)).slice(0, n).map((t) => ({ date: start, time: t }));
  let out = same;
  if (out.length < n) {
    const more = await nextDaysOptions(doc, addDays(start, 1), time, n - out.length);
    out = out.concat(more);
  }
  return out.sort((a, b) => (a.date + a.time < b.date + b.time ? -1 : 1));
}

const mapAppt = (r) => ({ id: r.id, doctorId: r.doctor_id, doctorName: r.doctor_name, speciality: r.speciality, start: r.start_at, status: r.status, reason: r.reason });

export async function myAppointments(userId) {
  const r = await q(
    `SELECT a.*, d.name AS doctor_name, d.speciality FROM appointments a JOIN doctors d ON d.id=a.doctor_id
     WHERE a.patient_id=$1 ORDER BY (a.status='BOOKED') DESC, a.start_at`, [userId]);
  return r.rows.map(mapAppt);
}
export async function upcomingBooked(userId) {
  const today = clinicToday();
  return (await myAppointments(userId)).filter((a) => a.status === 'BOOKED' && a.start.slice(0, 10) >= today).sort((a, b) => (a.start < b.start ? -1 : 1));
}

// ---------- pending actions (confirmation cards) ----------
async function createPending(userId, kind, payload) {
  await q("UPDATE pending_actions SET status='SUPERSEDED' WHERE user_id=$1 AND status='PENDING'", [userId]);
  const id = crypto.randomUUID();
  await q('INSERT INTO pending_actions(id,user_id,kind,payload) VALUES($1,$2,$3,$4::jsonb)', [id, userId, kind, JSON.stringify(payload)]);
  return id;
}
export async function getPending(userId) {
  const r = await q("SELECT id,kind,payload FROM pending_actions WHERE user_id=$1 AND status='PENDING' ORDER BY created_at DESC LIMIT 1", [userId]);
  return r.rows[0] || null;
}

async function checkNew(doc, date, time) {
  const v = validateSlot(doc, date, time);
  if (!v.ok) return { ok: false, code: v.code, text: explainInvalid(doc, date, time, v.code), alts: await nearestFree(doc, date, time) };
  if (!(await isFree(doc, date, time))) {
    return { ok: false, code: 'TAKEN', text: `Sorry, that slot is already booked: ${doc.name} on ${fullStart(`${date} ${time}`)}.`, alts: await nearestFree(doc, date, time) };
  }
  return { ok: true };
}

export async function proposeBook(user, doc, date, time, reason) {
  const c = await checkNew(doc, date, time);
  if (!c.ok) return c;
  const id = await createPending(user.id, 'book', { doctorId: doc.id, date, time, reason });
  return { ok: true, card: { actionId: id, kind: 'book', doctorName: doc.name, speciality: doc.speciality, to: `${date} ${time}` } };
}

export async function proposeReschedule(user, appt, doc, date, time) {
  if (appt.start === `${date} ${time}`) return { ok: false, code: 'SAME', text: `Your appointment is already at ${fullStart(appt.start)}.`, alts: await nearestFree(doc, date, time) };
  const c = await checkNew(doc, date, time);
  if (!c.ok) return c;
  const id = await createPending(user.id, 'reschedule', { appointmentId: appt.id, doctorId: doc.id, date, time });
  return { ok: true, card: { actionId: id, kind: 'reschedule', doctorName: doc.name, speciality: doc.speciality, from: appt.start, to: `${date} ${time}` } };
}

export async function proposeCancel(user, appt, doc) {
  const id = await createPending(user.id, 'cancel', { appointmentId: appt.id, doctorId: doc.id });
  return { ok: true, card: { actionId: id, kind: 'cancel', doctorName: doc.name, speciality: doc.speciality, from: appt.start } };
}

const bizErr = (code) => Object.assign(new Error(code), { biz: code });

// The ONLY place data changes, and only after the patient pressed Confirm (or said "yes").
export async function decide(user, actionId, decision) {
  const r = await q('SELECT * FROM pending_actions WHERE id=$1 AND user_id=$2', [actionId, user.id]);
  const p = r.rows[0];
  if (!p) return { ok: false, text: 'I could not find that request.' };
  if (p.status !== 'PENDING') return { ok: false, stale: true, text: 'That request is no longer active, so nothing was changed. Tell me what you would like to do.' };
  if (decision !== 'confirm') {
    await q("UPDATE pending_actions SET status='CANCELLED' WHERE id=$1", [actionId]);
    return { ok: true, declined: true, text: 'No problem. Nothing was changed.' };
  }
  const docs = await getDoctors();
  const doc = docs.find((d) => d.id === p.payload.doctorId);
  const pl = p.payload;
  try {
    const out = await tx(async (c) => {
      const claim = await c.query("UPDATE pending_actions SET status='CONFIRMED' WHERE id=$1 AND status='PENDING'", [actionId]);
      if (!claim.rowCount) throw bizErr('STALE');
      if (p.kind === 'book') {
        const v = validateSlot(doc, pl.date, pl.time);
        if (!v.ok) throw bizErr(v.code);
        const ins = await c.query('INSERT INTO appointments(doctor_id,patient_id,start_at,reason) VALUES($1,$2,$3,$4) RETURNING id', [doc.id, user.id, `${pl.date} ${pl.time}`, pl.reason || null]);
        await c.query("INSERT INTO changelog(appointment_id,action,new_start,by_role,by_name) VALUES($1,'BOOKED',$2,'patient',$3)", [ins.rows[0].id, `${pl.date} ${pl.time}`, user.name]);
        return { text: `Done! Your appointment with ${doc.name} (${doc.speciality}) is booked for ${fullStart(`${pl.date} ${pl.time}`)}.` };
      }
      const cur = await c.query("SELECT * FROM appointments WHERE id=$1 AND patient_id=$2 AND status='BOOKED' FOR UPDATE", [pl.appointmentId, user.id]);
      if (!cur.rowCount) throw bizErr('GONE');
      const old = cur.rows[0].start_at;
      if (p.kind === 'reschedule') {
        const v = validateSlot(doc, pl.date, pl.time);
        if (!v.ok) throw bizErr(v.code);
        await c.query('UPDATE appointments SET start_at=$1 WHERE id=$2', [`${pl.date} ${pl.time}`, pl.appointmentId]);
        await c.query("INSERT INTO changelog(appointment_id,action,old_start,new_start,by_role,by_name) VALUES($1,'RESCHEDULED',$2,$3,'patient',$4)", [pl.appointmentId, old, `${pl.date} ${pl.time}`, user.name]);
        return { text: `Done! Your appointment with ${doc.name} has moved from ${fullStart(old)} to ${fullStart(`${pl.date} ${pl.time}`)}. Reception can see the change.` };
      }
      await c.query("UPDATE appointments SET status='CANCELLED' WHERE id=$1", [pl.appointmentId]);
      await c.query("INSERT INTO changelog(appointment_id,action,old_start,by_role,by_name) VALUES($1,'CANCELLED',$2,'patient',$3)", [pl.appointmentId, old, user.name]);
      return { text: `Your appointment with ${doc.name} on ${fullStart(old)} has been cancelled. The slot is free again.` };
    });
    return { ok: true, changed: true, ...out };
  } catch (e) {
    if (e.biz === 'STALE') return { ok: false, stale: true, text: 'That request was already handled, so nothing was changed.' };
    const conflict = e.code === '23505' || ['PAST', 'CLOSED', 'NOT_WORKING', 'OUTSIDE_HOURS', 'NOT_ON_GRID', 'PAST_TIME'].includes(e.biz);
    if (conflict) {
      await q("UPDATE pending_actions SET status='FAILED' WHERE id=$1", [actionId]);
      const alts = await nearestFree(doc, pl.date, pl.time);
      return { ok: false, conflict: true, alts, doctorId: doc.id, appointmentId: pl.appointmentId, kind: p.kind,
        text: 'Sorry, that slot was just taken by someone else, so nothing was changed.' };
    }
    if (e.biz === 'GONE') {
      await q("UPDATE pending_actions SET status='FAILED' WHERE id=$1", [actionId]);
      return { ok: false, text: 'That appointment is no longer active, so nothing was changed.' };
    }
    throw e;
  }
}

// ---------- reception / doctor views ----------
export async function adminAppointments({ doctorId, date, status } = {}) {
  const where = []; const params = [];
  if (doctorId) { params.push(doctorId); where.push(`a.doctor_id=$${params.length}`); }
  if (date) { params.push(`${date} %`); where.push(`a.start_at LIKE $${params.length}`); }
  if (status) { params.push(status); where.push(`a.status=$${params.length}`); }
  const r = await q(
    `SELECT a.id,a.start_at,a.status,a.reason,a.doctor_id,d.name AS doctor_name,u.name AS patient_name
     FROM appointments a JOIN doctors d ON d.id=a.doctor_id JOIN users u ON u.id=a.patient_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.start_at, d.id`, params);
  const ids = r.rows.map((x) => x.id);
  const logs = ids.length ? (await q('SELECT * FROM changelog WHERE appointment_id = ANY($1::int[]) ORDER BY id', [ids])).rows : [];
  return r.rows.map((x) => ({
    id: x.id, start: x.start_at, status: x.status, reason: x.reason, doctorId: x.doctor_id, doctor: x.doctor_name, patient: x.patient_name,
    history: logs.filter((l) => l.appointment_id === x.id).map((l) => ({ action: l.action, oldStart: l.old_start, newStart: l.new_start, by: l.by_role, byName: l.by_name, at: l.created_at })),
  }));
}
export { splitStart };
