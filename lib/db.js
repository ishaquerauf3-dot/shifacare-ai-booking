import pg from 'pg';
import bcrypt from 'bcryptjs';

const g = globalThis;

function pool() {
  if (!g.__pool) {
    let url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    const local = /localhost|127\.0\.0\.1/.test(url);
    // strip sslmode so our explicit ssl option is used (hosted DBs use self-signed chains)
    url = url.replace(/([?&])sslmode=[^&]*&?/, '$1').replace(/[?&]$/, '');
    g.__pool = new pg.Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false }, max: 5 });
  }
  return g.__pool;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS doctors(
  id SERIAL PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, speciality TEXT NOT NULL,
  days INT[] NOT NULL, start_min INT NOT NULL, end_min INT NOT NULL);
CREATE TABLE IF NOT EXISTS users(
  id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL, doctor_id INT REFERENCES doctors(id), state JSONB NOT NULL DEFAULT '{}'::jsonb);
CREATE TABLE IF NOT EXISTS appointments(
  id SERIAL PRIMARY KEY, doctor_id INT NOT NULL REFERENCES doctors(id), patient_id INT NOT NULL REFERENCES users(id),
  start_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'BOOKED', reason TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS uq_doctor_slot_booked ON appointments(doctor_id, start_at) WHERE status = 'BOOKED';
CREATE TABLE IF NOT EXISTS changelog(
  id SERIAL PRIMARY KEY, appointment_id INT NOT NULL, action TEXT NOT NULL, old_start TEXT, new_start TEXT,
  by_role TEXT NOT NULL, by_name TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS pending_actions(
  id TEXT PRIMARY KEY, user_id INT NOT NULL, kind TEXT NOT NULL, payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING', created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS messages(
  id SERIAL PRIMARY KEY, user_id INT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
  card JSONB, chips JSONB, action_id TEXT, note TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS idx_messages_user ON messages(user_id, id);
`;

const DOCTORS = [
  ['nadia', 'Dr. Nadia Rehman', 'General Physician', [1, 2, 3, 4, 5], 600, 780],
  ['kashif', 'Dr. Kashif Mir', 'Dentist', [1, 3, 5], 900, 1080],
  ['amna', 'Dr. Amna Farooq', 'Paediatrician', [2, 4], 660, 840],
];
const USERS = [
  ['reception@shifacare.example', 'Reception', 'admin', null],
  ['bilal@shifacare.example', 'Bilal Hassan', 'patient', null],
  ['usama@shifacare.example', 'Usama Tariq', 'patient', null],
  ['rabia@shifacare.example', 'Rabia Anwar', 'patient', null],
  ['hira@shifacare.example', 'Hira Siddiqui', 'patient', null],
  ['nadia@shifacare.example', 'Dr. Nadia Rehman', 'doctor', 'nadia'],
  ['kashif@shifacare.example', 'Dr. Kashif Mir', 'doctor', 'kashif'],
  ['amna@shifacare.example', 'Dr. Amna Farooq', 'doctor', 'amna'],
];
const SEED_APPTS = [
  ['bilal@shifacare.example', 'nadia', '2026-12-17 11:00', 'General check-up'],
  ['usama@shifacare.example', 'kashif', '2026-12-16 16:00', 'Dental check-up'],
  ['rabia@shifacare.example', 'amna', '2026-12-17 11:00', 'For her child'],
];

async function seedAppointments(c) {
  for (const [email, slug, start, reason] of SEED_APPTS) {
    await c.query(
      `INSERT INTO appointments(doctor_id, patient_id, start_at, reason)
       VALUES ((SELECT id FROM doctors WHERE slug=$1), (SELECT id FROM users WHERE email=$2), $3, $4)`,
      [slug, email, start, reason]);
  }
}

async function seedAll(c) {
  for (const [slug, name, spec, days, s, e] of DOCTORS) {
    await c.query('INSERT INTO doctors(slug,name,speciality,days,start_min,end_min) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (slug) DO NOTHING', [slug, name, spec, days, s, e]);
  }
  const hash = bcrypt.hashSync('Demo123!', 8);
  for (const [email, name, role, slug] of USERS) {
    await c.query(
      `INSERT INTO users(email,password_hash,name,role,doctor_id)
       VALUES ($1,$2,$3,$4,(SELECT id FROM doctors WHERE slug=$5)) ON CONFLICT (email) DO NOTHING`,
      [email, hash, name, role, slug]);
  }
  await seedAppointments(c);
}

async function init() {
  const c = await pool().connect();
  try {
    await c.query('SELECT pg_advisory_lock(727001)');
    await c.query(SCHEMA);
    const r = await c.query('SELECT count(*)::int AS n FROM users');
    if (r.rows[0].n === 0) await seedAll(c);
  } finally {
    try { await c.query('SELECT pg_advisory_unlock(727001)'); } catch {}
    c.release();
  }
}

export function ready() {
  if (!g.__ready) g.__ready = init().catch((e) => { g.__ready = null; throw e; });
  return g.__ready;
}

export async function q(text, params) { await ready(); return pool().query(text, params); }

export async function tx(fn) {
  await ready();
  const c = await pool().connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch {}
    throw e;
  } finally { c.release(); }
}

// Deletes all appointments, chats and change history; restores exactly the 3 seed appointments.
export async function resetDemo() {
  await tx(async (c) => {
    await c.query('TRUNCATE appointments, changelog, pending_actions, messages RESTART IDENTITY');
    await c.query("UPDATE users SET state='{}'::jsonb");
    await seedAppointments(c);
  });
}
