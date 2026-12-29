# ClassHelper

Full-stack academic hub that tracks **Google Classroom** & **faculty Gmail** deadlines, manages a **Mon–Fri timetable & 75% attendance tracker**, extracts **holiday calendars via Gemini Vision OCR**, sends **smart daily push notifications**, exposes **signed `.ics` calendar feeds**, and ships with both an **installable PWA** and a **native Android app with 4 interactive home-screen widgets**.

---

## Key Capabilities

### 1. Calendar Home & RFC 5545 `.ics` Feeds
- **Unified Month & Week Calendar**: Plots Classroom assignments, Gmail-extracted tasks, manual exams/labs/vivas, academic holidays, recurring Mon–Fri classes, and one-off extra classes in one view.
- **Crunch-Day Alerts**: Automatically flags days with 2 or more pending deadlines.
- **Calendar Subscriptions**: Generates a stateless signed `.ics` feed URL (`/api/v1/calendar/feed/{token}.ics`) and one-off `.ics` export (`/api/v1/calendar/export.ics`) with 2-hour `VALARM` reminders and `EXDATE` exclusions for saved holidays (compatible with Google Calendar, Apple Calendar, and Outlook).

### 2. Google Classroom, Faculty Gmail & Manual Deadlines
- **Google OAuth 2.0 Sign-In**: Restricted by `ALLOWED_EMAIL_SUFFIX` (`.edu.in` by default), storing `MultiFernet`-encrypted OAuth tokens and authenticating via signed `HttpOnly` cookies (web) or `Authorization: Bearer` tokens (mobile).
- **Classroom Sync**: Tracks courses, coursework, submission status (*Overdue & missing*, *Due within 24h*, *Upcoming*, *No due date*, *Turned in & graded*), announcements, materials, and normalized Drive / YouTube / Link / Form attachments with live per-second countdowns.
- **Faculty Gmail AI Extraction**: Polls recent faculty emails (`gmail.readonly`, 180-day window) with sender discovery, per-subject keyword filters, reply-chain stripping, and Gemini extraction (with heuristic fallback and automatic model failover across `GEMINI_MODEL`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, and `gemini-2.5-flash`). Misclassified items can be reclassified in one click (`assignment` ↔ `material` / `announcement`).
- **Quick-Add Manual Tasks**: Add personal `Exam`, `Quiz`, `Lab`, `Viva`, `Assignment`, or `Personal` deadlines.

### 3. Timetable, 75% Attendance Tracker & Holiday OCR
- **Mon–Fri Timetable (`09:00–18:00`)**: Supports 1-hour and 2-hour lectures, labs, and tutorials (with `13:00–14:00` reserved for lunch), room overrides, and one-off extra classes.
- **1-Click Attendance & Exact 75% Math**: Mark sessions `Present`, `Absent`, or `Cancelled` (both 1h and 2h sessions count equally as 1 class session; cancelled classes and holidays are excluded from held counts). Calculates exact `safe_to_miss` and `need_to_attend` counts overall and per course.
- **Gemini Vision Holiday Extraction**: Upload or photograph a printed/PDF academic holiday list (`PNG`, `JPEG`, `WebP`, `GIF`, `PDF` up to 10 MB) to extract individual dates and multi-day breaks automatically, or add date ranges manually.

### 4. Semester Organization
- Scope courses, deadlines, timetable slots, attendance, announcements, and notifications to the active semester (`Sem 1`–`Sem 8` defaults + up to 20 custom labels).
- Includes an uncategorized subject review prompt, bulk semester assignment, and course purge/restore controls.

### 5. Real-Time & Smart Daily Notifications
- **Live SSE + Web Push + Native Mobile Push**:
  - In-app notification center backed by Server-Sent Events (`/api/v1/notifications/stream`).
  - Browser Web Push (`VAPID` via `pywebpush` + `frontend/public/sw.js`) with automatic local desktop notification fallback when `PushManager` is blocked.
  - Native Android push notifications (FCM via Expo Push) with dedicated channels (`deadlines`, `morning-brief`, `attendance-nudge`, `general`).
- **Automated Reminders & Daily Briefs**:
  - Customizable deadline alerts (default `24h` and `2h` before due, configurable up to `168h`) and per-course mute toggles.
  - **Morning Brief** (`08:15` default, timezone-aware): Summarizes today's classes, rooms, and deadlines; skips weekends and holidays unless an extra class or deadline is scheduled.
  - **Evening Attendance Nudge** (`18:30` default): Fires only when today still has unmarked sessions and highlights subjects below 75%.

### 6. Native Android App & Home-Screen Widgets (`mobile/`)
- **Expo / React Native App** (`com.classhelper.app`) with 5 tabs (*Calendar*, *Deadlines*, *Schedule*, *Updates*, *Settings*), camera/gallery holiday OCR, and 30-minute background refresh.
- **Offline-First Mode**: Caches workspace snapshots in `AsyncStorage`, monitors network state via `NetInfo`, and queues offline attendance taps to sync automatically when connectivity returns.
- **4 Resizable Android Home-Screen Widgets** (`react-native-android-widget`, powered by `/api/v1/schedule/widget-summary`):
  1. **Full Week Calendar** — Mon–Sun 7-day grid with classes, deadlines, holidays, and crunch indicators.
  2. **Today's Classes** — Today's schedule with rooms and **1-tap Present / Absent** buttons directly on the home screen.
  3. **Next Deadlines** — Overdue and upcoming assignments, exams, quizzes, and vivas.
  4. **75% Attendance Watch** — Overall percentage and courses sorted by risk.

---

## Tech Stack & Architecture

| Layer | Technology |
| --- | --- |
| **Backend API** | FastAPI, Uvicorn, Pydantic, Python `3.11+` |
| **ORM & Database** | SQLAlchemy 2.0 Async, SQLite (`aiosqlite`, WAL mode) for local dev; Neon PostgreSQL (`asyncpg` over TLS) for production |
| **AI & OCR** | Google Gemini REST API (`gemini-3.5-flash` / `flash-lite` / `2.5-flash` failover) for Gmail extraction & Holiday Vision OCR |
| **Web Frontend / PWA** | React 19, Vite 6, TypeScript, Tailwind CSS v4, Service Worker (`sw.js`), Web App Manifest |
| **Mobile App** | Expo (`~58.1`), React Native (`0.88`), Expo Router, `expo-notifications`, `react-native-android-widget`, FlashList |
| **Push & Auth** | Google OAuth 2.0, `MultiFernet` encrypted tokens, `itsdangerous` signed cookies/Bearer tokens, `pywebpush` (VAPID), Expo Push / FCM |

### Repository Layout

```text
classhelper/
├── backend/
│   ├── app/
│   │   ├── api/                 # auth, classroom, gmail, schedule, calendar_ics, notifications, push, preferences
│   │   ├── services/            # sync, gmail, gemini & holiday extractors, attendance math, daily push, scheduler, SSE
│   │   ├── config.py            # .env loader + Neon asyncpg URL/SSL normalizer
│   │   ├── database.py          # Async SQLite / Postgres engine & schema bootstrap
│   │   ├── models.py            # 15 SQLAlchemy ORM models
│   │   └── main.py              # FastAPI app factory, CORS, /health, background loops
│   ├── scripts/                 # Handover PDF generator (fpdf2)
│   ├── tests/                   # Pytest async test suites
│   ├── pyproject.toml
│   └── requirements.txt
├── frontend/
│   ├── public/                  # manifest.webmanifest, sw.js, PWA icons
│   ├── src/
│   │   ├── api/                 # Typed API client (localhost:8000 in dev, same-origin in prod)
│   │   ├── components/          # Calendar, Deadlines, Schedule, Notifications, Announcements, Materials, Settings
│   │   └── hooks/               # Live countdown clock, SSE stream, Web Push + local fallback
│   ├── vercel.json              # Same-origin /api/* and /health rewrites -> Render API
│   └── package.json
├── mobile/
│   ├── app/                     # Expo Router tabs + sign-in + OAuth deep-link callback
│   ├── src/
│   │   ├── api/                 # Bearer-authenticated mobile API client & types
│   │   ├── context/             # Offline-first state, NetInfo auto-flush, 30-min sync
│   │   ├── notifications/       # Expo Push / FCM token registration & Android channels
│   │   ├── storage/             # AsyncStorage snapshot cache & offline attendance queue
│   │   └── widgets/             # 4 Android home-screen widgets + click handler
│   ├── app.config.js            # Expo config + Android widget & deep-link declarations
│   ├── eas.json                 # EAS cloud build profiles (development, preview APK, production AAB)
│   └── README.md                # Mobile-specific build & FCM setup guide
├── render.yaml                  # Render Blueprint for classhelper-api
├── AGENT_HANDOVER.md            # Detailed deployment & architecture handover notes
└── README.md
```

---

## Quick Start (Local Development — Windows PowerShell)

All backend configuration is loaded from `D:\classhelper\.env` (via `backend/app/config.py`). Never commit `.env` or `mobile/google-services.json`.

### 1. Configure Environment Variables

Ensure your root `.env` defines the required variables (see [Environment Variables](#environment-variables) below). For quick local testing without Google/Gemini APIs, you can set `GOOGLE_ADAPTER=mock` and `GEMINI_ADAPTER=mock`.

### 2. Start the Backend (`http://localhost:8000`)

```powershell
cd D:\classhelper\backend
.\.venv\Scripts\uvicorn.exe app.main:app --reload --port 8000
```

> If creating a fresh virtual environment from scratch:
> ```powershell
> cd D:\classhelper\backend
> python -m venv .venv
> .\.venv\Scripts\pip install -e ".[dev]"
> ```

### 3. Start the Web Frontend (`http://localhost:5173`)

```powershell
cd D:\classhelper\frontend
pnpm install
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173) and click **Connect Google Classroom**.

### 4. Mobile App (`mobile/`)

Custom Android home-screen widgets and native FCM push notifications require an **EAS Development or Preview `.apk`** rather than Expo Go. See [mobile/README.md](mobile/README.md) for the full Firebase + EAS Cloud Build walkthrough, or run Metro locally for a dev client:

```powershell
cd D:\classhelper\mobile
npm install
npx expo start --dev-client
```

---

## Google Cloud Console Checklist

1. Enable **Google Classroom API** and **Gmail API** in your Google Cloud project.
2. On the **OAuth consent screen**, add your `.edu.in` account as a Test User (while in Testing status) and include these scopes:
   - `openid`, `email`, `profile`
   - `https://www.googleapis.com/auth/classroom.courses.readonly`
   - `https://www.googleapis.com/auth/classroom.coursework.me.readonly`
   - `https://www.googleapis.com/auth/classroom.announcements.readonly`
   - `https://www.googleapis.com/auth/classroom.courseworkmaterials.readonly`
   - `https://www.googleapis.com/auth/gmail.readonly`
3. Under **Credentials > OAuth 2.0 Client IDs**, add authorized redirect URIs matching your `.env`:
   - Local dev: `http://localhost:8000/api/v1/auth/callback`
   - Production (same-origin Vercel proxy): `https://<your-vercel-domain>/api/v1/auth/callback`

---

## Environment Variables

| Variable | Purpose |
| --- | --- |
| `APP_ENV` | `development` (defaults to local SQLite) or `production` (defaults to external DB) |
| `USE_EXTERNAL_DATABASE` | `true` to use `DATABASE_URL` even in development (`false` by default in dev) |
| `DATABASE_URL` / `CLASSHELPER_DATABASE_URL` | PostgreSQL connection string (Neon `sslmode`/`channel_binding` query params are normalized automatically for `asyncpg`) |
| `APP_BASE_URL` / `API_BASE_URL` | Frontend and backend origins (e.g., `http://localhost:5173` and `http://localhost:8000`) |
| `CORS_ORIGINS` | Comma-separated allowed CORS origins |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI` | Google OAuth 2.0 credentials & callback URI |
| `ALLOWED_EMAIL_SUFFIX` | Allowed student email domain suffix (`.edu.in` by default; empty allows any domain) |
| `SESSION_SECRET`, `SESSION_TTL_HOURS` | Signing key and lifetime (default `168` hours) for web cookies, Bearer tokens, and `.ics` feed tokens |
| `COOKIE_SECURE`, `COOKIE_SAMESITE` | Cookie security flags (`false`/`lax` locally; `true`/`lax` behind HTTPS proxy) |
| `OAUTH_TOKEN_ENCRYPTION_KEYS` | Comma-separated Fernet keys used by `MultiFernet` to encrypt stored OAuth tokens |
| `GOOGLE_ADAPTER`, `GEMINI_ADAPTER` | `real` or `mock` (useful for offline/automated testing) |
| `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_TIMEOUT_SECONDS` | Gemini API key, primary model (e.g. `gemini-3.5-flash`), and request timeout |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web Push VAPID keypair and `mailto:` subject |
| `POLL_INTERVAL_CLASSROOM_MIN`, `POLL_INTERVAL_GMAIL_MIN` | Background sync cadence defaults (`15` and `10` min) |
| `EXPO_PUBLIC_API_BASE_URL` _(mobile)_ | Override API base URL in `mobile/app.config.js` / `eas.json` |

---

## Switching Between SQLite and Neon PostgreSQL

By default in `development`, ClassHelper stores data locally in `backend/data/classhelper.db` (SQLite with WAL mode and foreign keys enabled).

To point your local backend at Neon PostgreSQL:

```powershell
cd D:\classhelper\backend
$env:USE_EXTERNAL_DATABASE = "true"
.\.venv\Scripts\uvicorn.exe app.main:app --port 8000
```

---

## Production Architecture

- **Frontend / PWA (Vercel)**: `frontend/vercel.json` rewrites `/api/:path*` and `/health` to the backend origin (`https://classhelper-api.onrender.com`), keeping session and OAuth state cookies strictly first-party (`SameSite=Lax; Secure; HttpOnly`) on mobile and desktop browsers.
- **Backend API (Render)**: Defined in [render.yaml](render.yaml) (`uvicorn app.main:app --host 0.0.0.0 --port $PORT`, health check at `/health`).
- **Database (Neon PostgreSQL)**: Connected over TLS via `asyncpg`.
- **Android Mobile (Expo EAS)**: Built via `eas build -p android --profile preview` with `classhelper://` OAuth deep links and optional `google-services.json` for FCM push delivery.

---

## Verification & Tests

Run the backend async test suite (covers auth/security, sync & reminders, semesters, Gmail & manual edits, schedule & 75% attendance, daily push, `.ics` feeds, and mobile/widget APIs):

```powershell
cd D:\classhelper\backend
.\.venv\Scripts\pytest.exe -v
```

Typecheck and build the web frontend:

```powershell
cd D:\classhelper\frontend
pnpm exec tsc --noEmit
pnpm run build
```

Typecheck the Expo mobile app:

```powershell
cd D:\classhelper\mobile
npx tsc --noEmit
```
