# ShifaCare AI Clinic Booking Assistant

**Team:** TeamID - Team Name  |  **Members:** Name 1, Name 2, Name 3, Name 4
**Live demo:** https://YOUR-APP.vercel.app  |  **Demo video:** https://drive.google.com/...  |  **Repo:** https://github.com/...

Patient chats in plain language (English or Roman Urdu) -> AI understands -> backend checks the real schedule -> patient confirms -> booking saved -> reception sees it.

## Stack
Next.js 14 (App Router, API routes) - PostgreSQL (`pg`) - any OpenAI-compatible AI API (OpenRouter free models by default) - plain CSS. No signup, OTP or captcha.

## How the AI is used (design rule)
The AI only **understands** the message and returns a small JSON plan (`intent`, `doctor`, `source_date`, `target_date`, `time`...). Everything else is backend code in `lib/clinic.js`:
working-day / hours / 30-min grid / past-date checks, free-slot lookup, nearest alternatives, and saving.
- Nothing changes until the patient presses **Confirm** (or types "yes"). Cancel / "no" leaves data untouched.
- Dates like "day after tomorrow", "parson", "Friday" are resolved by our code from one setting (`CLINIC_TODAY`).
- Double booking is impossible: `UNIQUE (doctor_id, start_at) WHERE status='BOOKED'` plus a re-check at confirm time (tested with two simultaneous confirms).
- Every tool uses the logged-in patient from the signed session cookie, never a name from the AI. Patients can only read their own rows.
- Safety filters run **before** the AI: emergency (-> call 1122, no booking), privacy / "ignore your rules", medical advice.
- If the AI service fails or no key is set, a built-in English + Roman Urdu parser takes over (the chat shows a small note), so judging never dead-ends.

## Features
Login/logout - patient chat with loading messages, confirmation card, quick-reply chips, memory of the conversation - live "My appointments" - reception table with doctor/date/status filters, **Reset demo data**, **change history** - optional doctor view - Roman Urdu - everything persisted in Postgres.

## Demo logins (password `Demo123!` for all)
reception@shifacare.example - bilal@ / usama@ / rabia@ / hira@shifacare.example - nadia@ / kashif@ / amna@shifacare.example (doctors)

## Setup
```bash
npm install
cp .env.example .env.local      # fill DATABASE_URL (and AI_API_KEY)
npm run dev                      # http://localhost:3000  (tables + seed data are created automatically)
npm run build && npm start       # production
BASE=http://localhost:3000 npm run test:e2e   # runs the four judge tests against a running server
```
### Environment variables
`DATABASE_URL`, `SESSION_SECRET`, `CLINIC_TODAY` (default 2026-12-15), `CLINIC_NOW` (default 09:00), `AI_API_KEY`, `AI_BASE_URL`, `AI_MODELS` (comma-separated, first two are tried). `FAST_MODE=1` removes the small pauses that make progress messages readable (local testing only).

### Deploy (free)
1. Supabase (or Neon/Aiven): create a Postgres project, copy the connection string.
2. Push to a **public** GitHub repo (no `.env`).
3. Vercel: import repo, add the env vars above, deploy. Turn **Deployment Protection / Vercel Authentication off**.
4. Open the production URL in incognito and on mobile data, log in with every demo account, press **Reset demo data**.

## Known limitations
Free AI models can be slow or rate-limited (built-in parser covers this). Patients can reschedule only with the same doctor. One-patient-many-children bookings are not modelled separately. Chat history keeps the last 60 messages.
