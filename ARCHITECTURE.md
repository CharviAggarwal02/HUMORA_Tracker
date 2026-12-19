# HUMORA Project Tracker — Architecture and Maintenance Guide

Start here before changing the tracker. Follow the file map to the affected path, and verify the behavior against source before changing a contract. This guide describes the current development starter, not a production design.

## System at a glance

The React/Vite web app and the React Native/Expo mobile app are independent clients of the same Express JSON API. Express route handlers query PostgreSQL directly through a shared `pg` connection pool. Neither client talks directly to the database. There is no shared frontend API or types package; contract changes can affect both clients independently.

| Area | Start here | Responsibility |
| --- | --- | --- |
| Web | [App.tsx](web-frontend/src/App.tsx), [main.tsx](web-frontend/src/main.tsx), [styles.css](web-frontend/src/styles.css) | Account screens, dashboard, task search and actions, modules, and team; React state owns data and form state. |
| Mobile | [App.tsx](mobile/App.tsx), [app.json](mobile/app.json) | Expo app configuration and the overview, tasks, modules, and team views; sign-in and app-session state. |
| HTTP API | [server.ts](backend/src/server.ts), [core.ts](backend/src/core.ts), [tasks.ts](backend/src/tasks.ts) | Authentication, route permissions, transactional writes, task workflow and activity. |
| DB connection | [db.ts](backend/src/db.ts) | Loads environment configuration and creates the PostgreSQL pool; production mode enables TLS with certificate verification. |
| Data model | [schema.sql](database/schema.sql), [003_core_tracking.sql](database/migrations/003_core_tracking.sql), [seed.sql](database/seed.sql) | Tables, constraints, indexes, and the fixed-ID demo workspace. Edit source, not generated `dist/` output. |

## How the tracker works

1. **Load a workspace.** After sign-in, both clients request the authorized project list and then load tasks, members, and tree for the selected project. They prefer the seeded project when available and use the selected ID for both reads and writes.
2. **Render the dashboard.** Both clients compute completion as the share of tasks marked `done`, not the average of individual task progress. The tree route returns a flat node list with `parent_id` and counts for directly attached tasks only. A task attached to a topic is not automatically counted on its parent module.
3. **Write and refresh.** Task detail changes and workflow actions check the task version. Workflow actions validate the current status and the actor's permission. Approval sets progress to 100. The API commits each successful change together with its audit event.
4. **Authorize each request.** The API identifies the signed-in user from a hashed session token. The workspace admin has workspace-wide access. Project managers have write access in their primary or delegated projects. Contributor task access defaults to their own assignments, with optional project-wide read access. The [workspace access setup](README.md#workspace-access) explains onboarding and delegation.

## API and storage contracts

Routes below are relative to `/api`. The [workspace routes](backend/src/server.ts) and [task routes](backend/src/tasks.ts) are the source of truth for accepted fields and response shapes.

| Feature | Routes | Storage and behavior |
| --- | --- | --- |
| Connectivity | `GET /health` | Runs a DB query, so success checks API-to-DB connectivity, not whether the demo is seeded. |
| Accounts | `POST /auth/signup`, `POST /auth/login`, `GET /auth/me`, `POST /auth/logout` | Password hashes live on `users`. The API stores hashes of opaque tokens in `auth_sessions`. |
| Projects | `GET /projects`, `POST /projects`, `GET /projects/:projectId` | `projects` has a unique project key; the list includes total and completed task counts. |
| Team and access | `GET /users`, `PATCH /users/:userId/roles`, `GET/POST /projects/:projectId/members` | Workspace roles are stored on `users`. Project membership links existing accounts to projects. |
| Hierarchy | `GET /projects/:projectId/tree`, `POST /nodes` | `project_nodes` stores module, submodule, and topic rows with an optional self-referencing parent. The API validates same-project parent links and the allowed node order. |
| Tasks | `GET /tasks?projectId=…`, `POST /tasks`, `PATCH /tasks/:taskId` | New tasks require a project member as assignee, a responsible project manager and a due date. Nodes are optional. Workflow and review actions have dedicated routes. |

The core migration adds project ownership and reporting relationships, one-time invitations, reviews, extension and task action requests, and activity history. Project ownership and task assignment use membership foreign keys. The API checks project scope, node placement and transition preconditions. PostgreSQL stores audit events with the actor, timestamp, request ID and relevant before and after values.

## Automated monitoring

The worker reads task state, activity and membership from the same PostgreSQL database as the API. It serializes generation with tracker writes and persists each summary, inbox item and channel job with a dedupe key. A summary uses task state at its configured cutoff and remains scoped to the recipient. Email workers claim jobs with a lease, verify eligibility again and record the relay outcome in the activity trail.

Notification rules, preferences and inbox endpoints live in [monitoring-api.ts](backend/src/monitoring-api.ts). Schedule evaluation, aggregation and delivery live in [monitoring.ts](backend/src/monitoring.ts). The [monitoring migration](database/migrations/004_automated_monitoring.sql) defines the durable state.

## Local setup and triage

- Follow the [README](README.md) to create a disposable PostgreSQL database and apply **schema, optional seed, then the core and monitoring migrations**. The schema file is initial setup, not an upgrade migration; do not reapply it to an existing database. Do not assume the seed is safe to rerun against populated data.
- Copy each relevant `.env.example` to `.env`. Backend uses `DATABASE_URL` and optional `PORT` (default 4000). Run `npm run dev` from `backend/`; check `http://localhost:4000/api/health` first.
- Run `npm run dev` from `web-frontend/`. With no `VITE_API_URL`, browser requests use same-origin `/api` and [Vite](web-frontend/vite.config.ts) proxies them to localhost:4000 in development. For a deployed web build, provide an API origin via `VITE_API_URL` (without `/api`) or configure a same-origin reverse proxy.
- Run `npm start` from `mobile/`. Set `EXPO_PUBLIC_API_URL` **including** `/api`: use the host LAN IP for a physical device, `10.0.2.2` for the Android emulator, or `localhost` for the iOS simulator. A device's localhost is not your development computer.
- If health fails, start with the backend process and DB connection. If health works but the UI cannot load, check the client base URL, proxy, and API errors. If requests succeed but the workspace is empty, check the database and seeded project ID.

## Fix checklist

| Symptom or change | First place to look | What to verify |
| --- | --- | --- |
| Wrong workspace or empty lists | Both client `load` functions and `seed.sql` | Header, reads, and writes use the same project, including on an empty DB or when the demo is absent. |
| Wrong counts or status | Tree/task queries and both clients' status and dashboard logic | Empty lists, direct versus descendant counts, and completion/reopening behavior. |
| Task, member, or node saves fail | Form payload → route → SQL constraints | Required/optional fields, error paths, persistence after reload, and both clients. |
| API or schema changes | `server.ts`, both client types and callers, `schema.sql`, `seed.sql` | Compatibility with the other client, fresh DB setup, and an explicit upgrade path for existing data when needed. |
| Login or access changes | Web account state and backend account/project routes | Server-side enforcement for unauthenticated users and users outside the project; do not treat a hidden view as authorization. |

For each fix, record the reproducible symptom, expected behavior, root cause, affected clients/routes/tables, and what you verified. Run `npm run build` in the backend and web packages for code changes affecting them. On a disposable seeded DB, smoke-test the affected workflow in each affected client: load, create or update, reload to confirm persistence, and check the relevant failure case. Run the Phase 1 integration test described in the README for access and workflow changes. Update this guide when a fix changes a documented contract or limitation.

## Before production

Keep the starter on a trusted development environment with demo data. Before production, add verified email, verified password recovery, request throttling and operational monitoring.

## Daily work on the web

Open the [editable tracker flow](tracker-flow.drawio) in draw.io for the workspace, task lifecycle, daily queue, and storage diagrams.

**Board** lets admins and project managers create tasks and edit details by selecting a card title. Open the task to use its workflow actions or see its history. **Daily work** shows current open tasks due by the selected date, plus current in-progress, in-review, and blocked tasks. The selected date also filters the project's saved work logs. The task queue reflects current status even when viewing a past date.

`GET /api/projects/:projectId/work-logs?date=YYYY-MM-DD` returns entries for the selected date within the user’s task visibility. `POST /api/tasks/:taskId/work-logs` takes `work_date`, `minutes`, and `note`. Admins, scoped managers, and the task assignee can log work. PostgreSQL stores the author and the task relationship in `task_work_logs`. Existing task routes also remain available to the mobile client.
