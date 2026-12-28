# ClassHelper — Agent Handover

This document summarizes the architecture, configuration rules, file layout, verification commands, and recommended next steps for any agent or developer continuing work on **ClassHelper**.

---

## 1. Current State & Active Stack

ClassHelper is a working Google Classroom deadline tracker and notification hub built on:

- **Backend**: FastAPI (`0.169.1`) + Uvicorn (`0.58.0`) + SQLAlchemy 2.0 async (`2.1.10`) + `aiosqlite` (`0.22.1`) running in Python `3.14.6` (`D:\classhelper\backend\.venv`) on `http://localhost:8000`.
- **Database**: Local SQLite at `D:\classhelper\backend\data\classhelper.db` by default (with WAL mode and foreign keys enabled), structured to switch to Neon PostgreSQL later.
- **Frontend**: React `19` + Vite `6` + TypeScript + Tailwind CSS v4 (`@tailwindcss/vite`) running on `http://localhost:5173` via `pnpm` (`12.11.2`).
- **Notifications**:
  - In-app notification center + live Server-Sent Events (`GET /api/v1/notifications/stream`)
  - Browser Web Push (`public/sw.js` + `pywebpush` / `py_vapid` `Vapid02` using the `VAPID_*` keys in `.env`)
  - Automated 60-second background deadline reminder & Classroom sync loops

**Verified status at handover**:

- `backend\.venv\Scripts\pytest.exe -v`: **13/13 tests passing**.
- `frontend`: `pnpm exec tsc --noEmit && pnpm run build` passing with zero errors.
- Live server health & `/api/v1/push/vapid-public-key` verified.

---

## 2. Repository Layout

```
D:\classhelper\
├── .env                                  # Pre-existing credentials & secrets (DO NOT overwrite)
├── .gitignore
├── README.md
├── AGENT_HANDOVER.md
├── backend\
│   ├── pyproject.toml
│   ├── .venv\                            # Python 3.14.6 virtualenv
│   ├── data\classhelper.db               # Local SQLite database (auto-created at runtime)
│   ├── app\
│   │   ├── main.py                       # create_app(), FastAPI lifespan, background loops, CORS, /health
│   │   ├── config.py                     # Settings loader from root .env (strips inline # comments)
│   │   ├── database.py                   # Async engine, SQLite PRAGMAs, init_db() + auto-migration, ensure_utc()
│   │   ├── models.py                     # 9 SQLAlchemy ORM tables
│   │   ├── security.py                   # TokenCipher (MultiFernet), SessionManager, cookie helpers
│   │   ├── api\
│   │   │   ├── deps.py                   # get_app_settings, get_db_session, get_current_user
│   │   │   ├── auth.py                   # /api/v1/auth/{google/login,callback,me,logout}
│   │   │   ├── classroom.py              # /api/v1/{sync,courses,assignments,announcements,materials}
│   │   │   ├── notifications.py          # /api/v1/notifications{,/{id}/read,/read-all,/stream}
│   │   │   ├── push.py                   # /api/v1/push/{vapid-public-key,status,subscribe,unsubscribe,test}
│   │   │   └── preferences.py            # /api/v1/preferences (GET/PATCH)
│   │   └── services\
│   │       ├── event_bus.py              # In-memory per-user asyncio.Queue pub/sub for SSE
│   │       ├── google_auth.py            # Google OAuth URL, code exchange, token refresh, domain check
│   │       ├── classroom_client.py       # GoogleClassroomClient + MockClassroomClient + attachments/due parser
│   │       ├── push_service.py           # Async pywebpush sender + 404/410 subscription pruning
│   │       ├── reminder_service.py       # Deduplicated upcoming deadline reminder checks
│   │       ├── sync_service.py           # Initial vs incremental Classroom diffing & notifications
│   │       └── scheduler.py              # 60s reminder_loop and classroom_sync_loop
│   └── tests\
│       ├── test_config_and_security.py
│       ├── test_sync_and_reminders.py
│       ├── test_api_endpoints.py
│       └── test_semesters.py
└── frontend\
    ├── package.json
    ├── pnpm-workspace.yaml               # allowBuilds for esbuild & @tailwindcss/oxide (pnpm v12)
    ├── tsconfig.json
    ├── vite.config.ts                    # Port 5173 (strictPort: true)
    ├── index.html                        # Newsreader + IBM Plex Sans fonts
    ├── public\sw.js                      # Web Push Service Worker (push + notificationclick)
    └── src\
        ├── main.tsx
        ├── index.css                     # Tailwind v4 + Academic Ledger CSS variables
        ├── vite-env.d.ts
        ├── App.tsx                       # Auth bootstrap, SSE listener, tab shell, toasts
        ├── api\client.ts                 # Typed fetch wrapper (credentials: "include")
        ├── utils\time.ts                 # Countdown formatter, local dates, course palette
        ├── hooks\
        │   ├── useNow.ts                 # 1s tick for live deadline countdowns
        │   ├── usePushNotifications.ts   # SW registration, VAPID subscription, test alert
        │   └── useNotificationStream.ts  # EventSource SSE listener
        └── components\
            ├── SignInView.tsx            # OAuth connect screen + actionable auth_error banner
            ├── AppShell.tsx              # Persistent rail (desktop) + bottom bar (mobile)
            ├── DeadlinesView.tsx         # Next Deadline spotlight, grouped timeline, detail drawer
            ├── NotificationsView.tsx     # Filterable notification center + mark read
            ├── AnnouncementsView.tsx     # Searchable/filterable class stream posts
            ├── MaterialsView.tsx         # Course materials & attachments
            ├── SettingsView.tsx          # Push alerts, reminder windows, sync interval, semester settings
            ├── SemesterOrganizer.tsx     # Current semester selector, custom semester labels, bulk subject tagging
            ├── AttachmentList.tsx        # Drive / YouTube / Link / Form rendering
            └── ToastBanner.tsx           # Live in-app toast alerts
```

---

## 3. Critical Environment & Implementation Gotchas

1. **Never overwrite or modify `D:\classhelper\.env`** — it contains live Google OAuth credentials, Neon Postgres URLs, Gemini API keys, session/encryption secrets, and VAPID keys.
2. **Inline `#` comments in `.env`**: Keys like `APP_ENV`, `COOKIE_SECURE`, `COORDINATOR_BACKEND`, `SYNC_MODE`, and `GOOGLE_ADAPTER` contain trailing comments (e.g., `COOKIE_SECURE=false # true in prod`). `backend/app/config.py` strips `\s+#.*$` via `load_settings()` — always go through `Settings` / `load_settings()` rather than raw `os.getenv` if reading `.env` values directly.
3. **Prefixed encryption key**: `OAUTH_TOKEN_ENCRYPTION_KEYS` in `.env` uses `<key_id>:<44-char-fernet-key>` format. `TokenCipher` in `backend/app/security.py` splits on `:` and uses `MultiFernet`.
4. **VAPID key loading on Python 3.14**: `py_vapid.Vapid02.from_string(settings.vapid_private_key)` loads the 43-char private key in `.env` and matches `VAPID_PUBLIC_KEY`. Pass that `Vapid02` object into `pywebpush.webpush(...)` inside `asyncio.to_thread`.
5. **OAuth state cookie `SameSite`**: Must remain `samesite="lax"` (never `strict`), otherwise Google's 302 callback redirect to `/api/v1/auth/callback` omits `classhelper_oauth_state`.
6. **SQLite naive UTC timestamps**: SQLite drops `tzinfo` on `DateTime` columns. Always wrap DB timestamps with `ensure_utc()` from `app.database` before comparing with `utcnow()` or serializing.
7. **Domain restriction**: `ALLOWED_EMAIL_SUFFIX=.edu.in` is enforced in `validate_email_domain()` (`app/services/google_auth.py`), checking the domain after `@` so spoofed local-parts (`user.edu.in@gmail.com`) are rejected.
8. **pnpm v12 build scripts**: `frontend/pnpm-workspace.yaml` configures `allowBuilds` for `esbuild` and `@tailwindcss/oxide` so `pnpm install` does not fail with `ERR_PNPM_IGNORED_BUILDS`.

---

## 4. Sync, Reminder & Push Architecture

- **Initial vs Incremental Sync (`sync_user_classroom` in `app/services/sync_service.py`)**:
  - Protected per user by an in-memory `asyncio.Lock` (`_user_sync_locks`).
  - First sync (`user.initial_sync_completed == False`) imports all courses, assignments, submissions (`userId=me`), announcements, and materials, and creates **one** `sync_summary` in-app notification without sending Web Push for historical posts.
  - Subsequent syncs diff new assignments, assignment `due_at` updates (`deadline_changed`), new announcements, and new materials, respecting `Course.is_muted` and `UserPreference` flags, publishing over `event_bus` (SSE) and `send_push_to_user` (Web Push).
- **Reminder Deduplication (`check_reminders_for_user` in `app/services/reminder_service.py`)**:
  - Evaluates pending assignments (`submission_state` not `TURNED_IN` / `RETURNED`) on unmuted courses against `reminder_hours_json` (default `[24, 2]`).
  - Picks the tightest matching threshold and stores `dedupe_key = f"reminder:{assignment.id}:{due_at.isoformat()}:{target_hours}h"`. Including `due_at.isoformat()` ensures teacher deadline extensions trigger fresh reminders.
- **Semester Categorization, Subject Removal & Current-Semester Scoping**:
  - `Course.semester` stores each subject's semester label (`Sem 1`–`Sem 8` defaults or custom labels in `UserPreference.semesters_json`), `Course.is_removed` marks deleted subjects, and `UserPreference.current_semester` designates the active semester.
  - `init_db()` runs `_ensure_semester_columns()` idempotently so pre-existing SQLite databases upgrade cleanly on startup (`semester`, `is_removed`, `current_semester`, `semesters_json`).
  - `DELETE /api/v1/courses/{id}` and `POST /api/v1/courses/bulk-delete` mark subjects removed and purge all their assignments, announcements, materials, and notifications; `sync_user_classroom` and `check_reminders_for_user` skip removed courses completely on all future syncs/checks (`POST /api/v1/courses/{id}/restore` can re-enable one silently if needed).
  - Newly enrolled Classroom courses (e.g., next semester's classes) still sync automatically as uncategorized (`is_removed=False, semester=None`) so transitioning to a new semester requires only updating `current_semester` and assigning the new subjects.
  - Incremental notifications, deadline reminders, `/assignments`, `/announcements`, `/materials`, `/notifications`, and `/auth/me` `unread_count` default to `current_semester` when set (with `?semester=all|uncategorized|<name>` overrides in the UI and API).

---

## 5. Switching from SQLite to Neon PostgreSQL

`backend/app/config.py` defaults to local SQLite unless configured otherwise:

- Set `USE_EXTERNAL_DATABASE=true` (uses `DATABASE_URL` from `.env`, normalizing `postgresql://` to `postgresql+asyncpg://`) **or** set `CLASSHELPER_DATABASE_URL`.
- Install `asyncpg` into `backend/.venv` (`uv pip install --python .venv\Scripts\python.exe asyncpg`) before enabling Postgres.
- Note: `app/database.py` currently uses `Base.metadata.create_all` on startup; add Alembic migrations before altering columns on an existing database.

---

## 6. Common Commands

```powershell
# Start backend (http://localhost:8000)
cd D:\classhelper\backend
.\.venv\Scripts\uvicorn.exe app.main:app --reload --port 8000

# Start frontend (http://localhost:5173)
cd D:\classhelper\frontend
pnpm dev

# Run backend test suite
cd D:\classhelper\backend
.\.venv\Scripts\pytest.exe -v

# Typecheck & build frontend
cd D:\classhelper\frontend
pnpm exec tsc --noEmit
pnpm run build
```

---

## 7. Recommended Next Steps

1. **End-to-end live OAuth smoke test**: Sign in via `http://localhost:5173` with a `.edu.in` account (ensure the account is listed under Google Cloud Console OAuth Test Users if the OAuth app is still in Testing mode) and verify live Classroom sync + `Send test alert` in Settings.
2. **Database migrations**: Introduce Alembic (`alembic init`) before transitioning to Neon PostgreSQL (`DATABASE_URL`) or adding schema changes.
3. **Optional Gemini AI summaries**: `.env` already includes `GEMINI_API_KEY` and `GEMINI_MODEL`; if desired later, add a concise summary field on `Assignment` / `Announcement` populated asynchronously during sync.
4. **Offline / mock demo mode**: Setting `GOOGLE_ADAPTER=mock` lets anyone demo the complete OAuth + Classroom UI locally without Google credentials (`MockClassroomClient`).
