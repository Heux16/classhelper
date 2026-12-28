# ClassHelper — Agent Handover

This document summarizes the architecture, configuration rules, file layout, verification commands, and recommended next steps for any agent or developer continuing work on **ClassHelper**.

---

## 1. Current State & Active Stack

ClassHelper is a working Google Classroom deadline tracker and notification hub built on:

- **Backend**: FastAPI (`0.169.1`) + Uvicorn (`0.58.0`) + SQLAlchemy 2.0 async (`2.1.10`) + `aiosqlite` (`0.22.1`) running in Python `3.14.6` (`D:\classhelper\backend\.venv`) on `http://localhost:8000`.
- **Database**: Local SQLite at `D:\classhelper\backend\data\classhelper.db` by default (with WAL mode and foreign keys enabled), structured to switch to Neon PostgreSQL later.
- **Frontend**: React `19` + Vite `6` + TypeScript + Tailwind CSS v4 (`@tailwindcss/vite`) running on `http://localhost:5173` via `pnpm` (`12.11.2`).
- **Notifications & AI Extraction**:
  - In-app notification center + live Server-Sent Events (`GET /api/v1/notifications/stream`)
  - Browser Web Push (`public/sw.js` + `pywebpush` / `py_vapid` `Vapid02` using the `VAPID_*` keys in `.env`)
  - Automated 60-second background deadline reminder & Classroom/Gmail sync loops
  - Gmail-only faculty tracking powered by `gmail.readonly` + Gemini extraction (`gemini_extractor.py` with heuristic fallback)

**Verified status at handover**:

- `backend\.venv\Scripts\pytest.exe -v`: **21/21 tests passing**.
- `frontend`: `pnpm exec tsc --noEmit && pnpm run build` passing with zero errors.
- Live backend (`http://localhost:8000`) and frontend (`http://localhost:5173`) running and verified.

---

## 2. Repository Layout

```
D:\classhelper\
├── .env                                  # Pre-existing credentials & secrets (DO NOT overwrite)
├── .gitignore
├── README.md
├── AGENT_HANDOVER.md
├── AGENT_HANDOVER.pdf
├── backend\
│   ├── pyproject.toml
│   ├── scripts\export_handover_pdf.py     # Generates AGENT_HANDOVER.pdf via fpdf2
│   ├── .venv\                            # Python 3.14.6 virtualenv
│   ├── data\classhelper.db               # Local SQLite database (auto-created at runtime)
│   ├── app\
│   │   ├── main.py                       # create_app(), FastAPI lifespan, background loops, CORS, /health
│   │   ├── config.py                     # Settings loader from root .env (strips inline # comments)
│   │   ├── database.py                   # Async engine, SQLite PRAGMAs, init_db() + auto-migration, ensure_utc()
│   │   ├── models.py                     # 10 SQLAlchemy ORM tables (incl. GmailProcessedMessage)
│   │   ├── security.py                   # TokenCipher (MultiFernet), SessionManager, cookie helpers
│   │   ├── api\
│   │   │   ├── deps.py                   # get_app_settings, get_db_session, get_current_user
│   │   │   ├── auth.py                   # /api/v1/auth/{google/login,callback,me,logout}
│   │   │   ├── classroom.py              # /api/v1/{sync,courses,assignments{,/{id},/{id}/reclassify},announcements,materials}
│   │   │   ├── gmail.py                  # /api/v1/gmail/{status,discover-senders,subjects{,/{id}/rescan},sync}
│   │   │   ├── notifications.py          # /api/v1/notifications{,/{id}/read,/read-all,/stream}
│   │   │   ├── push.py                   # /api/v1/push/{vapid-public-key,status,subscribe,unsubscribe,test}
│   │   │   └── preferences.py            # /api/v1/preferences (GET/PATCH)
│   │   └── services\
│   │       ├── event_bus.py              # In-memory per-user asyncio.Queue pub/sub for SSE
│   │       ├── google_auth.py            # Google OAuth URL (Classroom + gmail.readonly), token refresh, domain check
│   │       ├── classroom_client.py       # GoogleClassroomClient + MockClassroomClient + attachments/due parser
│   │       ├── gmail_client.py           # GoogleGmailClient (paginated 100 msgs) + MockGmailClient + reply-stripped MIME parser
│   │       ├── gemini_extractor.py       # Batched Gemini REST JSON extraction (8/call + 429 backoff) + body-first heuristic fallback
│   │       ├── gmail_sync_service.py     # Faculty email polling (newer_than:180d), deduplication, and notification dispatch
│   │       ├── push_service.py           # Async pywebpush sender + 404/410 subscription pruning
│   │       ├── reminder_service.py       # Deduplicated upcoming deadline reminder checks
│   │       ├── sync_service.py           # Initial vs incremental Classroom diffing & notifications
│   │       └── scheduler.py              # 60s reminder_loop and classroom/gmail sync_loop
│   └── tests\
│       ├── test_config_and_security.py
│       ├── test_sync_and_reminders.py
│       ├── test_api_endpoints.py
│       ├── test_semesters.py
│       └── test_gmail_and_manual_edits.py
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
            ├── SettingsView.tsx          # Push alerts, reminder windows, sync interval, semester & Gmail setup
            ├── SemesterOrganizer.tsx     # Current semester selector, custom semester labels, bulk tag/delete/restore
            ├── GmailFacultySection.tsx   # Gmail faculty subject setup & recent sender discovery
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
- **Gmail Faculty Tracking, Batch Extraction & Manual Assignment Overrides**:
  - `google_auth.py` requests `gmail.readonly` alongside Classroom scopes; `has_gmail_scope()` detects whether an existing user has granted Gmail permission (`auth/me` returns `gmail_connected`).
  - `Course(source="gmail", faculty_email=..., subject_keywords=...)` creates Gmail-backed subjects queried across a full semester (`newer_than:180d`, up to `100` paginated messages via `nextPageToken`) with `-from:classroom.google.com` to avoid Classroom duplicates. `GmailProcessedMessage` deduplicates processed message IDs per course.
  - `gmail_client.py` runs `strip_quoted_reply()` inside `parse_gmail_message()` so quoted `On ... wrote:`, `> ...`, `Original Message`, and Outlook reply headers/timestamps/links never pollute extracted text or deadlines.
  - `gemini_extractor.py` sends batched Gemini REST calls (`extract_email_items_batch`, up to 8 emails per call, sequential with `1.5s` pacing and `4s`/`10s` `429`/`503` backoff using `x-goog-api-key`), falling back on errors to a body-first `_heuristic_extract()` that avoids `Re:` thread false positives and synthesizes descriptive titles from attachments or body text.
  - `gmail_sync_service.py` separates network/Gemini I/O from a brief SQLite write transaction so concurrent edits never hit `database is locked`.
  - `POST /api/v1/gmail/subjects/{course_id}/rescan` (wired to **Re-scan** in Settings) purges prior Gmail items/processed markers for that subject and runs a fresh 180-day scan.
  - `PATCH /api/v1/assignments/{id}` supports `is_done` (`Assignment.manual_done`, halting reminders) and `due_at` (`Assignment.user_edited_due`, preserved across syncs); `POST /api/v1/assignments/{id}/reclassify` (wired to **Move to Materials** / **Move to Announcements** in Deadlines) moves misclassified Gmail deadlines cleanly without re-creating them on later syncs.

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

# Regenerate AGENT_HANDOVER.pdf from AGENT_HANDOVER.md
cd D:\classhelper\backend
.\.venv\Scripts\python.exe scripts\export_handover_pdf.py
```

---

## 7. Recommended Next Steps

1. **Enable Gmail API & Reconnect Google Account**: Ensure **Gmail API** is enabled in Google Cloud Console (and `https://www.googleapis.com/auth/gmail.readonly` is added to OAuth consent screen scopes), then click **Reconnect with Gmail access** under **Settings > Faculty emails**.
2. **End-to-end live OAuth smoke test**: Sign in via `http://localhost:5173` with a `.edu.in` account, verify Classroom & Gmail sync, and run `Send test alert` in Settings.
3. **Database migrations**: Introduce Alembic (`alembic init`) before transitioning to Neon PostgreSQL (`DATABASE_URL`) or adding schema changes.
4. **Offline / mock demo mode**: Setting `GOOGLE_ADAPTER=mock` and `GEMINI_ADAPTER=mock` lets anyone demo Classroom + Gmail + Gemini flows locally without external credentials.
