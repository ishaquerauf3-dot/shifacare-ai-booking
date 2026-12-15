'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { longDate, shortStart, shortDate, splitStart } from '@/lib/dates';

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const when = (st) => { const { date, time } = splitStart(st); return `${longDate(date)}, ${time}`; };
const stamp = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export default function Home() {
  const [me, setMe] = useState(undefined);
  const [clinic, setClinic] = useState(null);
  const [fatal, setFatal] = useState('');
  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/me', { cache: 'no-store' });
      const d = await r.json();
      setClinic(d.clinic); setMe(d.user); if (d.error) setFatal(d.error);
    } catch { setFatal('Cannot reach the server.'); setMe(null); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const logout = async () => { await post('/api/logout'); setMe(null); };

  if (me === undefined) return <div className="empty">Loading...</div>;
  if (!me) return <Login clinic={clinic} onDone={load} fatal={fatal} />;
  return (
    <>
      <header className="top">
        <div><h1>ShifaCare Family Clinic</h1><div className="sub">Islamabad &middot; {me.role === 'patient' ? 'AI booking assistant' : me.role === 'admin' ? 'Reception' : 'Doctor view'}</div></div>
        <div className="right">
          {clinic && <span className="datepill" title="Fixed demo date">Clinic date: {clinic.label}</span>}
          <span>{me.name}</span>
          <button className="linkbtn" onClick={logout}>Log out</button>
        </div>
      </header>
      <main className="wrap">{me.role === 'patient' ? <Patient /> : <Staff role={me.role} />}</main>
    </>
  );
}

function Login({ clinic, onDone, fatal }) {
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [err, setErr] = useState(fatal); const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      const r = await post('/api/login', { email, password });
      if (!r.ok) setErr((await r.json()).error || 'Login failed.'); else await onDone();
    } catch { setErr('Cannot reach the server. Check your connection and try again.'); }
    setBusy(false);
  };
  const demo = [['Bilal', 'bilal'], ['Usama', 'usama'], ['Rabia', 'rabia'], ['Hira', 'hira'], ['Reception', 'reception']];
  return (
    <div className="login">
      <div className="panel">
        <h1>ShifaCare Family Clinic</h1>
        <p>Chat to book, move or cancel your appointment.{clinic ? ` Clinic date: ${clinic.label}.` : ''}</p>
        <form onSubmit={submit}>
          <label htmlFor="em">Email</label>
          <input id="em" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <label htmlFor="pw">Password</label>
          <input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          {err && <div className="err" role="alert">{err}</div>}
          <p style={{ marginTop: 16, marginBottom: 0 }}><button className="btn" disabled={busy} style={{ width: '100%' }}>{busy ? 'Signing in...' : 'Log in'}</button></p>
        </form>
        <div className="demo">Demo accounts (password <b>Demo123!</b>):<br />
          {demo.map(([n, u]) => <button key={u} type="button" onClick={() => { setEmail(`${u}@shifacare.example`); setPassword('Demo123!'); }}>{n}</button>)}
        </div>
      </div>
    </div>
  );
}

function Patient() {
  const [msgs, setMsgs] = useState([]);
  const [appts, setAppts] = useState(null);
  const [input, setInput] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState('');
  const end = useRef(null);

  const loadAppts = useCallback(async () => { const r = await fetch('/api/appointments', { cache: 'no-store' }); if (r.ok) setAppts((await r.json()).appointments); }, []);
  const loadHist = useCallback(async () => { const r = await fetch('/api/chat/history', { cache: 'no-store' }); if (r.ok) setMsgs((await r.json()).messages); }, []);
  useEffect(() => { loadAppts(); loadHist(); }, [loadAppts, loadHist]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs, status]);

  const bad = (text) => setMsgs((m) => [...m, { id: 'e' + Date.now(), role: 'assistant', text, bad: true }]);

  async function send(text, chip = false) {
    text = text.trim(); if (!text || busy) return;
    setBusy(true); setInput(''); setStatus('Reading your message...');
    setMsgs((m) => [...m, { id: 'u' + Date.now(), role: 'user', text }]);
    try {
      const res = await post('/api/chat', { message: text, chip });
      if (res.status === 401) { location.reload(); return; }
      if (!res.ok || !res.body) throw new Error('bad response');
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
          const ev = JSON.parse(line);
          if (ev.type === 'status') setStatus(ev.text);
          else if (ev.type === 'error') bad(ev.text);
          else if (ev.type === 'final') { setMsgs((m) => [...m, { id: 'a' + Date.now(), role: 'assistant', text: ev.text, card: ev.card, chips: ev.chips, note: ev.note, actionStatus: ev.card ? 'PENDING' : null }]); if (ev.appointmentsChanged) { loadAppts(); setFlash('Your appointments were updated.'); } }
        }
      }
    } catch { bad('I could not reach the server. Nothing was changed. Please check your connection and try again.'); }
    setStatus(''); setBusy(false);
  }

  async function act(card, decision) {
    if (busy) return;
    setBusy(true); setStatus(decision === 'confirm' ? 'Saving your change and checking the slot is still free...' : 'Cancelling this request...');
    try {
      const r = await post('/api/action', { actionId: card.actionId, decision });
      const d = await r.json();
      if (!r.ok) bad(d.error || 'Could not complete that. Nothing was changed.');
      await loadHist(); await loadAppts();
      if (d.changed) setFlash('Your appointments were updated.');
    } catch { bad('I could not reach the server. Nothing was changed. Please try again.'); }
    setStatus(''); setBusy(false);
  }

  const lastBot = [...msgs].reverse().find((m) => m.role === 'assistant');
  const welcome = (
    <div className="bubble bot">Hello! I can book, move or cancel your appointment. Try: &ldquo;Book me with the dentist on Wednesday at 4&rdquo; or &ldquo;Move my appointment to Friday, same time&rdquo;. Roman Urdu works too.</div>
  );
  const quick = [['My appointments', 'Show my appointments'], ['Our doctors', 'Which doctors are available?'], ['Book a visit', 'I want to book an appointment']];

  return (
    <div className="grid">
      <section className="panel chat" aria-label="Chat assistant">
        <h2>Chat with the booking assistant</h2>
        <div className="msgs" aria-live="polite">
          {welcome}
          {!msgs.length && <div className="chips">{quick.map(([l, t]) => <button key={l} className="chip" disabled={busy} onClick={() => send(t, true)}>{l}</button>)}</div>}
          {msgs.map((m) => (
            <Message key={m.id} m={m} busy={busy} isLast={m === lastBot} onChip={(t) => send(t, true)} onAct={act} />
          ))}
          {status && <div className="status" role="status"><span className="dots"><i /><i /><i /></span>{status}</div>}
          <div ref={end} />
        </div>
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
          <input type="text" aria-label="Message" placeholder="Type your request..." value={input} onChange={(e) => setInput(e.target.value)} disabled={busy} maxLength={500} autoComplete="off" />
          <button className="btn" disabled={busy || !input.trim()}>Send</button>
        </form>
      </section>
      <section className="panel" aria-label="My appointments">
        <h2>My appointments</h2>
        {flash && <div className="flash" role="status">{flash}</div>}
        {appts === null ? <div className="empty">Loading...</div> : !appts.length ? <div className="empty">No appointments yet. Ask the assistant to book one.</div> : (
          <div className="appts">
            {appts.map((a) => (
              <div key={a.id} className={`appt ${a.status === 'CANCELLED' ? 'cancelled' : ''}`}>
                <div className="when">{when(a.start)}</div>
                <div>{a.doctorName} <span className="who">&middot; {a.speciality}</span></div>
                <div style={{ marginTop: 6 }}><span className={`badge ${a.status === 'CANCELLED' ? 'cancelled' : ''}`}>{a.status === 'BOOKED' ? 'Booked' : 'Cancelled'}</span>{a.reason && a.status === 'BOOKED' ? <span className="who"> &nbsp;{a.reason}</span> : null}</div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

const SLIP = { book: 'New booking', reschedule: 'Reschedule', cancel: 'Cancel appointment' };
const STATE = { CONFIRMED: 'Confirmed', CANCELLED: 'Declined. Nothing was changed.', SUPERSEDED: 'Replaced by a newer request.', FAILED: 'Not saved. Nothing was changed.' };

function Message({ m, busy, isLast, onChip, onAct }) {
  const c = m.card;
  return (
    <>
      <div className={`bubble ${m.role === 'user' ? 'user' : m.bad ? 'bot bad' : 'bot'}`}>{m.text}</div>
      {m.note && <div className="note">{m.note}</div>}
      {c && (
        <div className={`slip ${m.actionStatus === 'PENDING' ? '' : 'done'}`}>
          <div className="head"><span>{SLIP[c.kind]}</span><span>Please confirm</span></div>
          <div className="body">
            <div className="row"><span className="k">Doctor</span><span>{c.doctorName} &middot; {c.speciality}</span></div>
            {c.from && <div className="row"><span className="k">{c.kind === 'cancel' ? 'Slot' : 'Was'}</span><span className={c.kind === 'cancel' ? 'new' : 'old'}>{when(c.from)}</span></div>}
            {c.to && <div className="row"><span className="k">{c.kind === 'book' ? 'When' : 'Now'}</span><span className="new">{when(c.to)}</span></div>}
          </div>
          <div className="tear" />
          <div className="acts">
            {m.actionStatus === 'PENDING' ? (
              <>
                <button className={`btn ${c.kind === 'cancel' ? 'danger' : ''}`} disabled={busy} onClick={() => onAct(c, 'confirm')}>{c.kind === 'cancel' ? 'Yes, cancel it' : 'Confirm'}</button>
                <button className="btn ghost" disabled={busy} onClick={() => onAct(c, 'cancel')}>{c.kind === 'cancel' ? 'Keep it' : 'Cancel'}</button>
              </>
            ) : <span className="state">{STATE[m.actionStatus] || 'Closed'}</span>}
          </div>
        </div>
      )}
      {isLast && m.chips?.length > 0 && <div className="chips">{m.chips.map((ch) => <button key={ch.text} className="chip" disabled={busy} onClick={() => onChip(ch.text)}>{ch.label}</button>)}</div>}
    </>
  );
}

function histLine(h) {
  const by = `patient (${h.byName})`;
  if (h.action === 'RESCHEDULED') return `Rescheduled from ${shortStart(h.oldStart)} to ${shortStart(h.newStart)} by ${by}`;
  if (h.action === 'BOOKED') return `Booked for ${shortStart(h.newStart)} by ${by}`;
  return `Cancelled (was ${shortStart(h.oldStart)}) by ${by}`;
}

function Staff({ role }) {
  const [rows, setRows] = useState(null); const [docs, setDocs] = useState([]);
  const [doctor, setDoctor] = useState(''); const [date, setDate] = useState(''); const [status, setStatus] = useState('');
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const load = useCallback(async () => {
    const p = new URLSearchParams(); if (doctor) p.set('doctor', doctor); if (date) p.set('date', date); if (status) p.set('status', status);
    try { const r = await fetch('/api/admin/appointments?' + p, { cache: 'no-store' }); if (!r.ok) throw new Error(); const d = await r.json(); setRows(d.appointments); setDocs(d.doctors); setErr(''); } catch { setErr('Could not load appointments. Retrying...'); }
  }, [doctor, date, status]);
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);
  const reset = async () => {
    if (!confirm('Delete all appointments and chats and restore the original demo data?')) return;
    const r = await post('/api/admin/reset'); setMsg(r.ok ? 'Demo data restored.' : 'Reset failed.'); load();
  };
  return (
    <>
      <div className="toolbar">
        <h2 style={{ margin: 0, fontSize: 18 }}>{role === 'admin' ? 'All appointments' : 'Your appointments'}</h2>
        <span className="spacer" />
        {msg && <span className="badge">{msg}</span>}
        {role === 'admin' && <button className="btn danger" onClick={reset}>Reset demo data</button>}
      </div>
      <div className="panel">
        <div className="filters">
          {role === 'admin' && <div><label htmlFor="fd">Doctor</label><select id="fd" value={doctor} onChange={(e) => setDoctor(e.target.value)}><option value="">All doctors</option>{docs.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>}
          <div><label htmlFor="fdate">Date</label><input id="fdate" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
          <div><label htmlFor="fs">Status</label><select id="fs" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option><option value="BOOKED">Booked</option><option value="CANCELLED">Cancelled</option></select></div>
          <button className="btn ghost" onClick={() => { setDoctor(''); setDate(''); setStatus(''); }}>Clear filters</button>
        </div>
        {err && <div className="err" style={{ margin: 12 }}>{err}</div>}
        <div className="tablewrap">
          <table>
            <thead><tr><th>Date</th><th>Time</th><th>Patient</th><th>Doctor</th><th>Status</th><th>Change history</th></tr></thead>
            <tbody>
              {rows === null && <tr><td colSpan={6} className="empty">Loading...</td></tr>}
              {rows && !rows.length && <tr><td colSpan={6} className="empty">No appointments match these filters.</td></tr>}
              {rows && rows.map((a) => {
                const { date: d, time } = splitStart(a.start);
                return (
                  <tr key={a.id} className={a.status === 'CANCELLED' ? 'cancelled' : ''}>
                    <td>{shortDate(d)} {d.slice(0, 4)}</td><td><b>{time}</b></td>
                    <td>{a.patient}{a.reason ? <div className="who" style={{ color: 'var(--muted)', fontSize: 12 }}>{a.reason}</div> : null}</td>
                    <td>{a.doctor}</td>
                    <td><span className={`badge ${a.status === 'CANCELLED' ? 'cancelled' : ''}`}>{a.status === 'BOOKED' ? 'Booked' : 'Cancelled'}</span></td>
                    <td className="hist">{a.history.length ? a.history.map((h, i) => <div key={i}>{histLine(h)} &middot; {stamp(h.at)}</div>) : <span>Original booking</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
