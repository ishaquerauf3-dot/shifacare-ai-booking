export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DAY_SHORT = DAYS.map((d) => d.slice(0, 3));
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const p2 = (n) => String(n).padStart(2, '0');

export const isISO = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const ms = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
export const addDays = (s, n) => { const d = new Date(ms(s) + n * 864e5); return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`; };
export const dow = (s) => new Date(ms(s)).getUTCDay();
export const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
export const toHHMM = (m) => `${p2(Math.floor(m / 60))}:${p2(m % 60)}`;
export const longDate = (s) => { const d = new Date(ms(s)); return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
export const shortDate = (s) => { const d = new Date(ms(s)); return `${DAY_SHORT[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)}`; };
export const splitStart = (st) => ({ date: st.slice(0, 10), time: st.slice(11, 16) });
export const fullStart = (st) => { const { date, time } = splitStart(st); return `${longDate(date)} at ${time}`; };
export const shortStart = (st) => { const { date, time } = splitStart(st); return `${shortDate(date)} ${time}`; };

// The ONE place "today" comes from. Change CLINIC_TODAY in .env.
export function clinicToday() { const v = process.env.CLINIC_TODAY; return isISO(v) ? v : '2026-12-15'; }
export function clinicNowTime() { const v = process.env.CLINIC_NOW; return /^\d{2}:\d{2}$/.test(v || '') ? v : '09:00'; }
