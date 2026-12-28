# ClassHelper — Agent Handover

This document summarizes the architecture, live production deployment, configuration rules, file layout, verification commands, and recommended next steps for any agent or developer continuing work on **ClassHelper**.

---

## 1. Current State & Active Stack

ClassHelper is a full-stack academic hub for Google Classroom & faculty Gmail deadlines, weekly timetable & 75% attendance tracking, holiday image OCR, smart daily push reminders, and calendar `.ics` subscriptions:

- **Live Production Deployment**:
  - **Frontend (Vercel + Android PWA)**: `https://frontend-seven-psi-67.vercel.app` (same-origin `/api/*` and `/health` rewrites via `frontend/vercel.json`, installable PWA via `manifest.webmanifest` + icons)
  - **Backend (Render, Singapore)**: `https://classhelper-api.onrender.com` (`srv-dcp44r3tqb8s739mss50`, defined in `render.yaml`)
  - **Database (Neon PostgreSQL, Singapore)**: `ep-raspy-cake-br7f6to6-pooler.c-6.ap-southeast-1.aws.neon.tech/neondb` (`asyncpg` over TLS, all 14 tables initialized)
  - **GitHub Repository**: `https://github.com/Heux16/classhelper` (`main`)
- **Local Stack**:
  - **Backend**: FastAPI (`0.169.1`) + Uvicorn (`0.58.0`) + SQLAlchemy 2.0 async (`2.1.10`) + `aiosqlite` (`0.22.1`) + `asyncpg` (`0.32.0`) in Python `3.14.6` (`D:\classhelper\backend\.venv`) on `http://localhost:8000`.
  - **Local Database**: SQLite at `D:\classhelper\backend\data\classhelper.db` by default in `development` (with WAL mode, `busy_timeout=15000`, and foreign keys enabled); automatically uses Neon PostgreSQL when `APP_ENV=production` or `USE_EXTERNAL_DATABASE=true`.
  - **Frontend**: React `19` + Vite `6` + TypeScript + Tailwind CSS v4 (`@tailwindcss/vite`) running on `http://localhost:5173` via `pnpm` (`12.11.2`).
- **Core Capabilities**:
  - **Calendar Home Page & `.ics` Feed**: Month/Week calendar home view plotting assignments, manual exams/labs/vivas, holidays, weekly Mon–Fri classes, and extra classes, with crunch-day highlighting and signed RFC 5545 `.ics` subscription/export feeds.
  - **Timetable, 75% Attendance & Holiday OCR**: Mon–Fri `9:00 AM – 6:00 PM` manual timetable (1h & 2h classes, `1:00 PM – 2:00 PM` lunch break, empty gaps allowed), 1-click Present / Absent / Cancelled logging (both 1h and 2h classes count as 1 attendance), exact 75% math, one-off extra classes, and Gemini Vision holiday image extraction + manual date-range holidays.
  - **Classroom + Gmail + Manual Tasks**: Google Classroom sync, 180-day paginated Gmail faculty tracking with reply-chain stripping and batched Gemini extraction (`gemini-3.5-flash` -> `gemini-3.5-flash-lite` -> `gemini-3.1-flash-lite` failover on `429`/`503`), plus Quick-Add manual `Exam`, `Quiz`, `Lab`, `Viva`, `Assignment`, and `Personal` tasks.
  - **Push & Smart Daily Reminders**: Browser Web Push (`sw.js` + `pywebpush` / `Vapid02`) with automatic local desktop notification fallback when `PushManager` is blocked, live SSE stream, upcoming deadline reminders, 8:15 AM Morning Brief (skipped on weekends & holidays), and 6:30 PM Evening Attendance Nudge (fires only if classes remain unmarked).

**Verified status at handover**:

- `backend\.venv\Scripts\pytest.exe -v`: **31/31 tests passing**.
- `frontend`: `pnpm exec tsc --noEmit && pnpm run build` passing with zero errors.
- Live production verified: Render `/health` (`200 OK`, `{"status":"ok","db":"postgres"}`), Vercel `/`, `/manifest.webmanifest`, `/health`, and `/api/v1/push/vapid-public-key` (`200 OK`, `configured: true`).

---

## 2. Repository Layout

```
D:\classhelper\
├── .env                                  # Pre-existing credentials & secrets (DO NOT overwrite or commit)
├── .gitignore                            # Ignores .env, backend/data/, .venv/, node_modules/, .vercel/
├── render.yaml                           # Render Blueprint for classhelper-api (Python web service)
├── README.md
├── AGENT_HANDOVER.md
├── AGENT_HANDOVER.pdf
├── backend\
│   ├── pyproject.toml                    # Dependencies incl. asyncpg>=0.30.0
│   ├── requirements.txt                  # Render build dependency list
│   ├── scripts\export_handover_pdf.py    # Generates AGENT_HANDOVER.pdf via fpdf2
│   ├── .venv\                            # Python 3.14.6 virtualenv
│   ├── data\classhelper.db               # Local SQLite database (auto-created at runtime)
│   ├── app\
│   │   ├── main.py                       # create_app(), FastAPI lifespan, background loops, CORS, /health
│   │   ├── config.py                     # Settings loader (inline # strip, Neon asyncpg URL & SSL normalization)
│   │   ├── database.py                   # Async engine (SQLite WAL / Neon SSL pool_recycle=300), init_db()
│   │   ├── models.py                     # 14 ORM tables (incl. TimetableSlot, ExtraClass, AttendanceRecord, AcademicHoliday)
│   │   ├── security.py                   # TokenCipher (MultiFernet), SessionManager, cookie helpers
│   │   ├── api\
│   │   │   ├── deps.py                   # get_app_settings, get_db_session, get_current_user
│   │   │   ├── auth.py                   # /api/v1/auth/{google/login,callback,me,logout}
│   │   │   ├── classroom.py              # /api/v1/{sync,courses,assignments{,/{id},/{id}/reclassify},announcements,materials}
│   │   │   ├── gmail.py                  # /api/v1/gmail/{status,discover-senders,subjects{,/{id}/rescan},sync}
│   │   │   ├── schedule.py               # /api/v1/schedule/{day,range,timetable,extra-classes,attendance,holidays{,/extract-image}}
│   │   │   ├── calendar_ics.py           # /api/v1/calendar/{feed-url,export.ics,feed/{token}.ics}
│   │   │   ├── notifications.py          # /api/v1/notifications{,/{id}/read,/read-all,/stream}
│   │   │   ├── push.py                   # /api/v1/push/{vapid-public-key,status,subscribe,unsubscribe,test,daily/send-now}
│   │   │   └── preferences.py            # /api/v1/preferences (GET/PATCH incl. daily brief & timezone offset)
│   │   └── services\
│   │       ├── event_bus.py              # In-memory per-user asyncio.Queue pub/sub for SSE
│   │       ├── google_auth.py            # Google OAuth URL (Classroom + gmail.readonly), token refresh, domain check
│   │       ├── classroom_client.py       # GoogleClassroomClient + MockClassroomClient + attachments/due parser
│   │       ├── gmail_client.py           # GoogleGmailClient (paginated 100 msgs) + MockGmailClient + reply-stripped MIME parser
│   │       ├── gemini_extractor.py       # Batched Gemini extraction (8/call + flash-lite 429 failover) + body-first heuristic
│   │       ├── holiday_extractor.py      # Gemini Vision holiday OCR (PNG/JPEG/WebP/PDF + flash-lite 429 failover)
│   │       ├── attendance_math.py        # Pure 75% attendance calculator (safe_to_miss / need_to_attend)
│   │       ├── daily_push_service.py     # Morning Brief & Evening Attendance Nudge composer + holiday/weekend skipping
│   │       ├── gmail_sync_service.py     # Faculty email polling (newer_than:180d), lock-free I/O, deduplication
│   │       ├── push_service.py           # Async pywebpush sender + error detail reporting + 404/410 pruning
│   │       ├── reminder_service.py       # Deduplicated upcoming deadline reminder checks
│   │       ├── sync_service.py           # Initial vs incremental Classroom diffing & notifications
│   │       └── scheduler.py              # 60s reminder_loop (deadlines + daily push) and classroom/gmail sync_loop
│   └── tests\
│       ├── test_config_and_security.py
│       ├── test_sync_and_reminders.py
│       ├── test_api_endpoints.py
│       ├── test_semesters.py
│       ├── test_gmail_and_manual_edits.py
│       ├── test_schedule_and_attendance.py
│       ├── test_daily_push.py
│       └── test_calendar_ics.py
└── frontend\
    ├── package.json
    ├── pnpm-workspace.yaml               # allowBuilds for esbuild & @tailwindcss/oxide (pnpm v12)
    ├── vercel.json                       # Same-origin proxy /api/* & /health -> Render + SPA & SW headers
    ├── tsconfig.json
    ├── vite.config.ts                    # Port 5173 (strictPort: true)
    ├── index.html                        # Newsreader + IBM Plex Sans fonts + PWA manifest & theme-color
    ├── public\
    │   ├── sw.js                         # Web Push Service Worker (push + notificationclick)
    │   ├── manifest.webmanifest          # Android installable PWA manifest
    │   └── icons\                        # icon-192.png & icon-512.png
    └── src\
        ├── main.tsx
        ├── index.css                     # Tailwind v4 + Academic Ledger CSS variables
        ├── vite-env.d.ts
        ├── App.tsx                       # Auth bootstrap, Calendar home default, SSE listener, state hub
        ├── api\client.ts                 # Typed fetch wrapper (dev: localhost:8000, prod: same-origin "")
        ├── utils\time.ts                 # Countdown formatter, local dates, course palette
        ├── hooks\
        │   ├── useNow.ts                 # 1s tick for live deadline countdowns
        │   ├── usePushNotifications.ts   # Web Push + automatic local desktop notification fallback
        │   └── useNotificationStream.ts  # EventSource SSE listener
        └── components\
            ├── SignInView.tsx            # OAuth connect screen + actionable auth_error banner
            ├── AppShell.tsx              # Persistent rail (desktop) + 7-tab bottom bar (mobile)
            ├── CalendarView.tsx          # Home page: Month/Week calendar, crunch alerts, .ics panel, day inspector
            ├── DeadlinesView.tsx         # Today strip, Next Deadline spotlight, + Add task/exam, drawer
            ├── TodayScheduleStrip.tsx    # Compact Today's classes & 1-click attendance strip inside Deadlines
            ├── ScheduleView.tsx          # Today & 75% tracker, Mon–Fri 9–6 timetable grid, Holidays OCR + manual
            ├── NotificationsView.tsx     # Filterable notification center (incl. Morning brief & Attendance nudge)
            ├── AnnouncementsView.tsx     # Searchable/filterable class stream posts
            ├── MaterialsView.tsx         # Course materials & attachments
            ├── SettingsView.tsx          # Push alerts, smart daily reminders, semester & Gmail setup
            ├── SemesterOrganizer.tsx     # Current semester selector, custom labels, bulk tag/delete/restore
            ├── GmailFacultySection.tsx   # Gmail faculty setup, sender discovery, per-subject Re-scan
            ├── AttachmentList.tsx        # Drive / YouTube / Link / Form rendering
            └── ToastBanner.tsx           # Live in-app toast alerts
```

---

## 3. Critical Environment & Implementation Gotchas

1. **Never overwrite or modify `D:\classhelper\.env`** — it holds live Google OAuth credentials, Neon Postgres URLs, Gemini API keys, session/encryption secrets, and VAPID keys.
2. **Inline `#` comments in `.env`**: Keys like `APP_ENV` and `COOKIE_SECURE` contain trailing comments (e.g., `COOKIE_SECURE=false # true in prod`). Always use `load_settings()` from `app/config.py`, which strips `\s+#.*$`.
3. **Neon PostgreSQL + `asyncpg` SSL handling**: Neon URLs include `?sslmode=require&channel_binding=require`, which `asyncpg` rejects as URL query params. `_normalize_database_url()` in `app/config.py` strips both and sets `database_ssl=True`, causing `app/database.py` to pass `connect_args={"ssl": True}` and `pool_recycle=300`.
4. **Same-Origin Production Proxy (`frontend/vercel.json`)**: Vercel rewrites `/api/*` and `/health` to `https://classhelper-api.onrender.com`, and `frontend/src/api/client.ts` defaults to `""` in production builds. This keeps `classhelper_session` and `classhelper_oauth_state` cookies strictly first-party (`SameSite=Lax; Secure; HttpOnly`) on Android Chrome, Brave, and Safari.
5. **Gemini Model Failover on `429`**: `gemini-2.5-flash` returns `404` on this API key, while `gemini-3.5-flash` can hit free-tier daily quota (`429`). Both `gemini_extractor.py` and `holiday_extractor.py` fail over automatically through `[settings.gemini_model, "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash"]`.
6. **PostgreSQL-safe SQL migrations**: In `app/database.py`, `_ensure_semester_columns()` uses `DEFAULT FALSE` / `DEFAULT TRUE` (never integer `0`/`1`) so idempotent `ALTER TABLE` statements succeed on both SQLite and PostgreSQL.
7. **SQLite concurrency & rollback rule**: Never hold a SQLite transaction open during `httpx` network calls (Gmail / Gemini), and always copy `user_id = user.id` *before* calling `await session.rollback()` to avoid SQLAlchemy `MissingGreenlet` lazy-load errors.
8. **Attendance & Timetable rules**: Weekly timetable is Mon–Fri `09:00–18:00` with `13:00–14:00` reserved for lunch break (1h and 2h slots supported; empty gaps allowed). Both 1h and 2h classes count equally as **1 attendance** (`by_sessions`) in the 75% tracker. General `"Personal & College"` manual courses (`source="manual"`) are excluded from `/schedule/attendance/summary` and timetable dropdowns.

---

## 4. Architecture Highlights

- **Calendar Home & `.ics` Feed (`calendar_ics.py`, `CalendarView.tsx`)**:
  - Default home screen plots deadlines, manual exams/vivas/labs, holidays, Mon–Fri timetable slots, and extra classes with Month/Week views and automatic crunch-day (`>= 2` pending deadlines) banners.
  - `GET /api/v1/calendar/feed-url` issues a stateless `itsdangerous`-signed token for `/api/v1/calendar/feed/{token}.ics` (no cookies needed for Google/Apple Calendar subscribers), emitting RFC 5545 `VEVENT`s with 2-hour `VALARM`s and `EXDATE` exclusions for saved holidays.
- **Smart Daily Push Reminders (`daily_push_service.py`, `scheduler.py`)**:
  - `check_daily_push_for_user()` runs every 60s inside `reminder_loop`, respecting `UserPreference.timezone_offset_minutes` (default `+330` IST).
  - **Morning Brief** (`08:15` default, 3h catch-up window): summarizes active semester classes, rooms, and today's deadlines; skips silently on weekends and saved holidays unless an extra class or deadline exists.
  - **Evening Attendance Nudge** (`18:30` default, 4h catch-up window): fires only when today still has unmarked sessions, flagging unmarked subjects below 75%.
  - `POST /api/v1/push/daily/send-now` triggers an immediate test without consuming the day's scheduled `dedupe_key`.
- **Browser Push + Local Fallback (`usePushNotifications.ts`, `push_service.py`)**:
  - Supports `mode: "webpush" | "local" | "off"`. Auto-resyncs device subscriptions if server count is `0`, auto-recovers stale VAPID keys on `InvalidStateError`, falls back to local desktop notifications over SSE if `PushManager` is blocked (e.g., Brave without Google push services), and returns server error details from `POST /api/v1/push/test`.
- **Semester Transitions (`classroom.py`, `schedule.py`)**:
  - Switching `current_semester` (e.g., `Sem 5` -> `Sem 6`) immediately hides old semester timetable slots, attendance counts, deadlines, and notifications so new subjects start fresh at `0/0`.
  - Deleting old courses via `_purge_courses()` purges all associated `Assignment`, `Announcement`, `CourseMaterial`, `Notification`, `GmailProcessedMessage`, `TimetableSlot`, `ExtraClass`, and `AttendanceRecord` rows.

---

## 5. Common Commands

```powershell
# Start local backend (http://localhost:8000)
cd D:\classhelper\backend
.\.venv\Scripts\uvicorn.exe app.main:app --reload --port 8000

# Start local frontend (http://localhost:5173)
cd D:\classhelper\frontend
pnpm dev

# Run backend test suite (31 tests)
cd D:\classhelper\backend
.\.venv\Scripts\pytest.exe -v

# Typecheck & build frontend
cd D:\classhelper\frontend
pnpm exec tsc --noEmit
pnpm run build

# Deploy frontend production build to Vercel
cd D:\classhelper\frontend
vercel deploy --prod --yes

# Check Render service / trigger redeploy
render deploys list srv-dcp44r3tqb8s739mss50 -o json
render deploys create srv-dcp44r3tqb8s739mss50

# Regenerate AGENT_HANDOVER.pdf from AGENT_HANDOVER.md
cd D:\classhelper\backend
.\.venv\Scripts\python.exe scripts\export_handover_pdf.py
```

---

## 6. Recommended Next Steps

1. **Google Cloud Console OAuth Whitelist**: Add `https://frontend-seven-psi-67.vercel.app` (JS origin) and `https://frontend-seven-psi-67.vercel.app/api/v1/auth/callback` (redirect URI) to your OAuth 2.0 Client ID so production sign-in works.
2. **Keep Render Free Tier Awake**: Add a free 10-minute HTTP ping to `https://classhelper-api.onrender.com/health` (e.g., via cron-job.org or UptimeRobot) so the 8:15 AM Morning Brief, 6:30 PM Attendance Nudge, and background Classroom/Gmail sync stay active 24/7.
3. **Install Android PWA**: Open `https://frontend-seven-psi-67.vercel.app` in Chrome on Android -> **Install app** -> sign in -> enable **Browser push alerts** in Settings.
4. **Future High-Impact Additions**: "What-If" Bunk/Leave Planner simulator, Timetable Image OCR (auto-fill Mon–Fri grid from a screenshot), Exam & Syllabus Tracker, or SGPA/CGPA Calculator.
