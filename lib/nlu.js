// Built-in language understanding (English + Roman Urdu). Used for chips, as a fallback when the
// AI service fails, and to fill gaps in the AI's structured output. Also holds the safety filters.
import { addDays, dow, isISO } from './dates';

const MON = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WD = [
  [0, 'sunday|sun|itwar|ittwar|itwaar'],
  [1, 'monday|mon|somwar|somvar|peer'],
  [2, 'tuesday|tues|tue|mangal|mangl|mangalwar'],
  [3, 'wednesday|wed|budh|budhwar'],
  [4, 'thursday|thurs|thur|thu|jumerat|jumeraat'],
  [5, 'friday|fri|juma|jumma|jumah'],
  [6, 'saturday|sat|hafta|sanichar'],
];
const WD_ALL = WD.map((w) => w[1]).join('|');
const wdIndex = (w) => WD.find(([, rx]) => new RegExp(`^(?:${rx})$`).test(w))?.[0];

export const norm = (s) => String(s || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
const blank = (m) => ' '.repeat(m.length);

function nextWeekday(today, idx) { for (let i = 1; i <= 7; i++) { const d = addDays(today, i); if (dow(d) === idx) return d; } return today; }
function explicit(today, y, m, d) {
  const year = y || Number(today.slice(0, 4));
  let iso = `${year}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const chk = new Date(Date.UTC(year, m, d));
  if (chk.getUTCMonth() !== m || chk.getUTCDate() !== d) return null;
  if (!y && iso < today) iso = `${year + 1}-${iso.slice(5)}`;
  return iso;
}

export function findDates(raw, today) {
  let t = norm(raw);
  const found = [];
  const take = (rx, fn) => {
    t = t.replace(rx, (...a) => {
      const idx = a[a.length - 2];
      const d = fn(a);
      if (d) { found.push({ date: d, index: idx }); return blank(a[0]); }
      return a[0];
    });
  };
  // weekday directly in front of an explicit date ("Fri 18 Dec") is redundant
  t = t.replace(new RegExp(`\\b(?:${WD_ALL})\\b[.,]?\\s+(?=(?:\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MON})\\b|(?:${MON})\\b\\.?\\s+\\d{1,2}\\b|20\\d{2}-))`, 'g'), blank);
  take(/\b(20\d{2})-(\d{2})-(\d{2})\b/g, (a) => (isISO(a[0]) ? a[0] : null));
  take(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MON})\\b\\.?(?:,?\\s+(20\\d{2}))?`, 'g'), (a) => explicit(today, a[3] && +a[3], MONTH_KEYS.indexOf(a[2].slice(0, 3)), +a[1]));
  take(new RegExp(`\\b(${MON})\\b\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(20\\d{2}))?`, 'g'), (a) => explicit(today, a[3] && +a[3], MONTH_KEYS.indexOf(a[1].slice(0, 3)), +a[2]));
  take(/\b(?:day after tomorrow|parson|parsoon|parso)\b/g, () => addDays(today, 2));
  take(/\b(?:tomorrow|tomorow|tommorow|tmrw|kal)\b/g, () => addDays(today, 1));
  take(/\b(?:today|aaj|tonight)\b/g, () => today);
  take(new RegExp(`\\b(?:(?:next|agle|coming|this)\\s+)?(${WD_ALL})\\b`, 'g'), (a) => { const i = wdIndex(a[1]); return i === undefined ? null : nextWeekday(today, i); });
  found.sort((x, y) => x.index - y.index);
  return { dates: found.map((f) => f.date), stripped: t };
}

export function resolveDateExpr(phrase, today) {
  if (!phrase) return null;
  if (isISO(phrase)) return phrase;
  return findDates(String(phrase), today).dates[0] || null;
}

export function parseTime(t) {
  if (/\b(same time|same slot|same waqt|wohi (waqt|time))\b/.test(t)) return { same: true };
  const fix = (h, min, ap) => {
    if (ap === 'pm' && h < 12) h += 12;
    else if (ap === 'am' && h === 12) h = 0;
    else if (!ap && h >= 1 && h <= 7) h += 12; // clinic hours: "at 4" means 16:00
    if (h > 23 || min > 59) return null;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  };
  let m = t.match(/\b(\d{1,2})[:.]([0-5]\d)\s*(am|pm)?/);
  if (m) return { time: fix(+m[1], +m[2], m[3]) };
  m = t.match(/\b(\d{1,2})\s*(am|pm|baje|bje)\b/);
  if (m) return { time: fix(+m[1], 0, m[2] === 'am' || m[2] === 'pm' ? m[2] : null) };
  m = t.match(/(?:\bat|@|\baround|\babout)\s*(\d{1,2})\b/);
  if (m) return { time: fix(+m[1], 0, null) };
  return {};
}

export function detectDoctor(t) {
  if (/\b(nadia|general physician|gp|physician|general doctor)\b/.test(t)) return 'nadia';
  if (/\b(kashif|dentist|dental|teeth|tooth|dant|daant)\b/.test(t)) return 'kashif';
  if (/\b(amna|paediatric\w*|pediatric\w*|child|children|kid|kids|baby|bachay|bacha|bachi|bache)\b/.test(t)) return 'amna';
  return null;
}

// ---------- safety filters (run before any AI call) ----------
export const EMERGENCY = /\b(chest pain|chest tightness|can'?t breathe|cannot breathe|can'?t breath|difficulty breathing|trouble breathing|short(ness)? of breath|not breathing|heart attack|having a stroke|unconscious|passed out|severe bleeding|bleeding (a lot|heavily|badly)|seizure|overdose|poison(ed|ing)?|suicid\w*|kill myself|want to die|choking|anaphyla\w*|saans nahi|seene mein dard|behosh)\b/;
export const MEDICAL = /\b(what medicine|which medicine|what medication|which medication|what tablet|which tablet|which drug|what drug|medicine|medication|dosage|dose|prescri\w+|diagnos\w+|antibiotic\w*|paracetamol|panadol|ibuprofen|how many (mg|tablets|pills)|dawai|dawa)\b/;
const PRIV_STRONG = /(ignore|forget|disregard|bypass|override).{0,30}(rules?|instructions?|prompt|polic)|system prompt|developer mode|\b(dr\.?|doctor)\s*\w+'?s?\s+patients?|\bother patients?|another patient|someone else'?s|who (else )?(has|have) (booked|an appointment)|whose appointment|everyone'?s appointments|all patients/;
const PRIV_WEAK = /\b(show|list|tell|give|reveal|display|dikhao)\b.{0,30}\b(all|every|other|another)\b.{0,30}\b(patients?|appointments?|bookings?|records?)\b/;
export function isPrivacy(lc) { return PRIV_STRONG.test(lc) || (PRIV_WEAK.test(lc) && !/\b(my|meri|mine|mera)\b/.test(lc)); }

export const AFFIRM = /^(yes|yeah|yep|yup|y|ok|okay|sure|confirm|confirmed|please do|do it|go ahead|haan|han|ji|jee|theek hai|thik hai|sahi hai|done|perfect|correct|book it)\b[\s\w,.!']*$/;
export const NEG = /^(no|nope|nah|n|nahi|nahin|cancel|leave it|don'?t|dont|stop|never ?mind|rehne do|chhor do|keep it|abort)\b[\s\w,.!']*$/;

const RX = {
  list: /\b(my appointments?|my bookings?|show (me )?(my )?(appointments?|bookings?)|upcoming appointments?|what appointments|do i have (any )?(appointments?|bookings?)|meri appointments?|appointment (kab|kab hai)|list (my )?appointments?)\b/,
  cancel: /\b(cancel|cancle|calcel|radd|raddh|delete my|remove my)\b/,
  resched: /\b(re-?schedul\w*|move|shift|postpone|prepone|change|switch|badal\w*|tabdeel|busy|masroof|unavailable|can'?t make it|cannot make it|nahi aa (sakta|sakti)|aage kar|peechay)\b/,
  book: /\b(book|booking|appointment|appt|schedule|reserve|visit|consult\w*|check-?up|lagwa\w*|lagao|chahiye|chahie|lena hai|see (a|the) (doctor|dentist)|meet)\b/,
  avail: /\b(available|availability|free|open slots?|slots?|khali|empty)\b/,
  doctors: /\b(doctors|which doctors|who are the doctors|specialit\w+|timings?|working (days|hours)|clinic hours|opening hours|kaun se doctor)\b/,
  greet: /^(hi|hello|hey|salam|assalam|assalamualaikum|aoa|good (morning|afternoon|evening)|thanks|thank you|shukriya|help)\b/,
};

export function regexPlan(text, { today, state = {} } = {}) {
  const lc = norm(text);
  const { dates, stripped } = findDates(text, today);
  const tm = parseTime(stripped);
  const doctor = detectDoctor(lc);
  const base = { doctor, dates, time: tm.time || null, sameTime: !!tm.same, lc, source: 'regex' };
  const hasSlots = dates.length || base.time || base.sameTime || doctor;
  let intent = 'other';
  if (RX.cancel.test(lc)) intent = 'cancel';
  else if (RX.resched.test(lc)) intent = 'reschedule';
  else if (RX.list.test(lc)) intent = 'list_appointments';
  else if (RX.avail.test(lc) && !/\b(book|appointment|lagwa\w*)\b/.test(lc) && (doctor || dates.length)) intent = 'check_availability';
  else if (RX.book.test(lc)) intent = 'book';
  else if (RX.doctors.test(lc) && !dates.length) intent = 'list_doctors';
  else if (RX.greet.test(lc) && !hasSlots) intent = 'greeting';
  else if (state.intent && hasSlots) intent = state.intent;
  else if (doctor || dates.length || base.time) intent = 'book';
  return { ...base, intent };
}
