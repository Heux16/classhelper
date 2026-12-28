# ClassHelper

Google Classroom deadline tracker and notification hub built with **FastAPI**, **SQLAlchemy 2.0 (SQLite)**, and **React + Vite + TypeScript**.

## Features

- **Google Classroom Sign-In**: Connects via Google OAuth 2.0 (restricted to `ALLOWED_EMAIL_SUFFIX`, `.edu.in` by default) with encrypted OAuth tokens and signed `HttpOnly` session cookies.
- **Deadline Dashboard**: Groups assignments into *Overdue and missing*, *Due within 24 hours*, *Upcoming*, *No due date*, and *Turned in and graded*, with live per-second countdowns and direct links to Classroom.
- **Announcements & Materials**: Searchable course streams with normalized Drive, YouTube, Link, and Form attachments.
- **Notifications & Web Push**:
  - In-app notification center with live Server-Sent Events (`SSE`) updates.
  - Browser Web Push notifications using the VAPID keys configured in `.env`.
  - Automated deadline reminders (default 24h and 2h before due, customizable up to 168h) plus per-course mute toggles.

## Quick Start (Windows PowerShell)

All environment variables are read from `D:\classhelper\.env`.

### 1. Start the Backend (`http://localhost:8000`)

```powershell
cd D:\classhelper\backend
.\.venv\Scripts\uvicorn.exe app.main:app --reload --port 8000
```

### 2. Start the Frontend (`http://localhost:5173`)

```powershell
cd D:\classhelper\frontend
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173) and click **Connect Google Classroom**.

## Google Cloud Console Checklist

1. Enable **Google Classroom API** in your Google Cloud project.
2. On the **OAuth consent screen**, add your `.edu.in` account as a Test User (if the app is in Testing status) and include these scopes:
   - `openid`, `email`, `profile`
   - `https://www.googleapis.com/auth/classroom.courses.readonly`
   - `https://www.googleapis.com/auth/classroom.coursework.me.readonly`
   - `https://www.googleapis.com/auth/classroom.announcements.readonly`
   - `https://www.googleapis.com/auth/classroom.courseworkmaterials.readonly`
3. Under **Credentials > OAuth 2.0 Client IDs**, verify the authorized redirect URI matches `.env`:
   - `http://localhost:8000/api/v1/auth/callback`

## Switching from SQLite to Neon PostgreSQL Later

By default, ClassHelper stores data locally in `backend/data/classhelper.db`. When you are ready to switch to the `DATABASE_URL` in `.env`:

1. Install the async Postgres driver in `backend/.venv`:
   ```powershell
   cd D:\classhelper\backend
   uv pip install --python .venv\Scripts\python.exe asyncpg
   ```
2. Set `USE_EXTERNAL_DATABASE=true` (or set `CLASSHELPER_DATABASE_URL`) before starting `uvicorn`:
   ```powershell
   $env:USE_EXTERNAL_DATABASE = "true"
   .\.venv\Scripts\uvicorn.exe app.main:app --port 8000
   ```

## Running Verification Tests

```powershell
cd D:\classhelper\backend
.\.venv\Scripts\pytest.exe -v

cd D:\classhelper\frontend
pnpm run build
```
