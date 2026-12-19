# HUMORA Project Tracker — Starter

Start with the [architecture and maintenance guide](ARCHITECTURE.md) for the system map, request flows, and fix verification checklist.
Mobile: React Native + Expo + TypeScript  
Backend: Node.js + Express + TypeScript  
Database: PostgreSQL

## What is included

- Admin portfolio, manager dashboard, contributor task queue and project board.
- Scoped membership, delegated project creation, per-project reporting and task ownership.
- Task transitions, reviews, evidence links, dependencies, deadline requests, comments and daily work.
- Append-only activity history with workspace, project and own-task access.

Phase 1 uses the existing single-workspace deployment. Invitations use one-time links shared directly with the recipient. File uploads and dedicated mobile workflow screens are future work.

## 1. Database
Create a PostgreSQL database, then run:

```bash
psql -U postgres -d humora_tracker -v ON_ERROR_STOP=1 -f database/schema.sql
# Optional demo data, before applying the core migration
psql -U postgres -d humora_tracker -v ON_ERROR_STOP=1 -f database/seed.sql
psql -U postgres -d humora_tracker -v ON_ERROR_STOP=1 -f database/migrations/003_core_tracking.sql
psql -U postgres -d humora_tracker -v ON_ERROR_STOP=1 -f database/migrations/004_automated_monitoring.sql
psql -U postgres -d humora_tracker -v ON_ERROR_STOP=1 -f database/migrations/007_github_eod.sql
```

## 2. Backend
```bash
cd backend
cp .env.example .env
npm install
npm run dev
```

Edit `.env` with your PostgreSQL credentials. API runs on `http://localhost:4000`.

For a physical phone, set `EXPO_PUBLIC_API_URL` to your computer's LAN IP, e.g. `http://192.168.1.10:4000/api`.

## 3. Mobile app
```bash
cd mobile
npm install
cp .env.example .env
npx expo start
```

Scan the QR code using Expo Go. Android emulator users can use `http://10.0.2.2:4000/api`; iOS simulator can use `http://localhost:4000/api`.

## Workspace access

| Role | Permissions |
| --- | --- |
| Admin | Oversees the workspace, manages roles, sets primary project managers and records overrides. |
| Manager | Manages projects where assigned as primary or delegated manager. Project creation requires explicit workspace delegation. |
| Contributor | Works on assigned tasks and sees their history. An explicit project visibility grant allows broader read access. |
| Viewer | Reads project-wide tasks with read-only access. |

Use **People & Access → Workspace access** to create accounts, assign roles, and grant project creation permissions. New users can sign in immediately. Revoking access or disabling a user ends their active sessions. A user can sign in again when access is granted and the account is enabled. Use **People & Access → Project team → Add member** to add a registered user by email and assign their project role and reporting manager.

For an existing database, apply prior auth and work-log migrations if needed, then apply Phase 1 with the configured `DATABASE_URL`.

```bash
npm --prefix backend run db:migrate:auth
npm --prefix backend run db:migrate:work-logs
npm --prefix backend run db:migrate:core
```

The migration reuses existing project owners or project managers as primary managers and keeps legacy task data. An admin must assign a primary manager to any remaining project before saving it as active, and managers can fill missing legacy task owners and due dates while editing those tasks.

For an existing database, apply the project type migration before starting the updated API.

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/migrations/006_project_type.sql
```

Configure `MANAGED_PASSWORD_KEY` with a stable 64-character hex value in the API environment. Generate it with `openssl rand -hex 32` and keep it with the deployment secrets. The API uses it to encrypt staff passwords. In Workspace access, **Manage password** lets admins view or replace a staff password. Replacing it ends the user's sessions. Existing staff can still sign in with their current passwords. Set a new password for a legacy account to make its password viewable.

For a fresh workspace, provide `BOOTSTRAP_ADMIN_PASSWORD` to the bootstrap command through your environment or secret manager. The command prompts for the admin email and stores a password hash.

```bash
npm --prefix backend run db:admin
```

Web sessions survive a reload in the same tab. Mobile sessions last until sign-out, expiry, or app restart. Both clients require a new sign-in after upgrading.

### Password recovery

Workspace admins can select **Forgot password?** on the web sign-in page and enter their registered email. Staff contact their workspace admin to change their password. A reset link works once for 15 minutes. Resetting a password revokes all sessions and outstanding reset links for that account.

For local development, set `PASSWORD_RESET_SIMULATE=true` in `backend/.env` and restart the API. Open the newest matching message in `backend/.reset-mail/` and copy the full link into your browser. The simulated mailbox uses the Vite address `http://localhost:5173/`. No email leaves the machine. Treat these files as private and remove test messages after use.

Simulation is disabled in production. For real delivery, remove the simulation flag and configure the HTTPS relay and HTTPS app URL described under monitoring. Reset mail uses the relay independently of reminder preferences.

## Project tracking

Open **Dashboard** for workspace, managed or personal task metrics. **Projects** includes project overviews and modules. **Tasks** offers List and Kanban views with a shared search and project selector. Select **My tasks · All projects** to see your assignments across projects. Task details open in a side drawer. **Reports** contains Daily work, plus EOD summaries and Activity for managers and admins. **Settings** contains notification preferences and permitted monitoring controls. The header bell opens your inbox.

Reviewers can approve or request changes, and authorised managers can decide extension or cancellation requests. Deadline changes, rejection, cancellation, reopening and admin overrides require a reason.

**Daily work** preserves dated entries with author, minutes and summary. The project tree displays direct task counts per node. **Activity** shows recent workspace or managed-project changes. Task-specific history is available to the current assignee and project managers.

Run the Phase 1 integration test against a disposable PostgreSQL database. The test creates and drops a temporary schema and starts a local API process. Set `TEST_API_PORT` if port 43180 is in use.

```bash
TEST_DATABASE_URL=postgresql://USER:PASSWORD@localhost/DISPOSABLE_DB npm --prefix backend run test:core
```

## Automated monitoring

Apply the monitoring migration after the core migration, then run the API and a monitoring worker against the same database. Manage the worker as a separate long-running process in a deployment.

```bash
npm --prefix backend run db:migrate:monitoring
npm --prefix backend run build
npm --prefix backend run monitoring
```

Use `npm --prefix backend run monitoring -- --once` for one cycle. The worker polls every minute. The workspace defaults to Asia/Kolkata, Monday through Friday, with contributor reminders at 09:00 and 16:30, manager summaries at 18:00 and the admin summary at 18:15. The worker generates scheduled messages for the current local working day. Task events and escalation thresholds are evaluated throughout the week.

In the web app, **Settings** controls personal preferences, workspace schedules, rule toggles and escalation thresholds. Admins can delegate escalation configuration for a selected project. A project priority override takes precedence over its general threshold, then the workspace priority override and workspace general threshold. **Notifications** includes unread status and task or dashboard links. **EOD summaries** shows persisted, role-scoped counts and actions at cutoff. Overdue and blocked may overlap because both are subsets of pending work.

In-app delivery is enabled by default. For email, configure the following variables on both the API and the worker, enable workspace email, and have recipients opt in.

| Variable | Value |
| --- | --- |
| `MONITORING_EMAIL_WEBHOOK` | HTTPS endpoint for a mail relay. |
| `MONITORING_EMAIL_TOKEN` | Optional bearer token for the relay. |
| `MONITORING_APP_URL` | Base URL for the tracker web app. |

The worker sends a JSON object with `to`, `subject` and `text`, plus a stable `Idempotency-Key` header. The relay must honor that key across retries. A successful response records acceptance by the relay. Pending email is checked again against current permissions and task state before transmission. Transient failures retry with backoff. A missing relay leaves in-app delivery available.

```bash
npm --prefix backend run test:monitoring
TEST_DATABASE_URL=postgresql://USER:PASSWORD@localhost/DISPOSABLE_DB npm --prefix backend run test:monitoring
```

The second command also runs PostgreSQL integration tests for duplicate suppression, role scope, escalation resolution and mail retries. Tests use a stubbed mail relay.

## API endpoints

Phase 1 adds `GET /api/audit`, workspace/project invitation creation and redemption, and task subroutes for `transitions`, `activity`, `comments`, `deadline-requests`, `action-requests` and `dependencies`. Task detail edits and transitions require the `version` returned by the task API. Use `GET /api/tasks?view=mine` for personal work and `view=managed` for the management queue.
Login and health are public. Send the token returned by login as an `Authorization: Bearer <token>` header on other requests. Sessions expire after 12 hours and sign-out revokes the session.

- `POST /api/auth/login`
- `GET /api/auth/me`
- `POST /api/auth/logout`
- `GET /api/users` (Admin)
- `POST /api/users` (Admin, accepts `full_name`, `email`, and `password`)
- `PATCH /api/users/:userId` (Admin, accepts `password`, `access_granted`, or `disabled`)
- `POST /api/users/:userId/password/reveal` (Admin)
- `PATCH /api/users/:userId/roles` (Admin, accepts boolean `reporter`, `project_manager` and optional `can_create_projects`)
- `GET /api/health`
- `GET /api/projects`
- `POST /api/projects`
- `GET /api/projects/:projectId`
- `PUT /api/projects/:projectId` (Admin or Project Manager)
- `GET /api/projects/:projectId/members`
- `POST /api/projects/:projectId/members`
- `GET /api/projects/:projectId/tree`
- `POST /api/nodes`
- `GET /api/tasks`
- `POST /api/tasks`
- `PATCH /api/tasks/:taskId`


## Separate web frontend
A dedicated responsive React + TypeScript + Vite web frontend is included in `web-frontend/`.

Run it in a third terminal (keep the backend running separately):
```bash
cd web-frontend
npm install
npm run dev
```
Open the local URL printed by Vite (normally http://localhost:5173). The Vite dev server proxies `/api` calls to the backend at `http://localhost:4000`.

The project now has three app/service areas:
- `mobile/` — React Native + Expo mobile frontend
- `web-frontend/` — React + Vite responsive browser frontend
- `backend/` — Node.js + Express API

### GitHub EOD leadership brief

Apply both report migrations to the database used by the API and worker.

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/migrations/007_github_eod.sql -f database/migrations/008_github_leadership_brief.sql
npm --prefix backend ci
npm --prefix backend run build
npm --prefix backend run monitoring
```

Set `GITHUB_EOD_ENABLED=true` and `GITHUB_EOD_REPOSITORY=owner/repo` in the server environment. The default demo repository is `octocat/Hello-World`. For a private repository, provide `GITHUB_EOD_TOKEN` with read access to Contents and Pull requests. Set `LLM_PROVIDER=groq`, `LLM_MODEL=openai/gpt-oss-120b`, `LLM_BASE_URL=https://api.groq.com/openai/v1`, and `LLM_API_KEY` in the worker environment or the ignored `backend/.env` file. Groq receives commit subjects and merged PR titles for summarization.

The worker saves default-branch commits and merged PRs from the previous cutoff through the current cutoff every day, including weekends. The workspace defaults to 6:15 PM IST. Empty windows produce a no-activity report without a Groq request. If Groq fails, the brief stays pending and the worker retries after 5, 30, and 120 minutes, measured from the previous attempt. The worker polls once a minute and does not backfill reporting windows missed while offline.

Workspace admins can open **Reports → EOD summaries** to see the latest brief, source links, and counts. The Organization Head View contains up to three business-focused bullets and the Admin View contains up to five operational bullets. Download the daily report as PDF or Word, or use **Word archive** for all saved snapshots.
