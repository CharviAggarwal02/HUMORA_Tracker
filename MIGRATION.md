# HUMORA migration plan

## Next phase: reference theme and Next.js migration

The two supplied dashboard images define a single visual system with light and dark modes. Both share the same geometry and content. Use the light image as the default and provide a user-controlled dark mode. Preserve real HUMORA data and actions. The image's sample names and counts are visual examples only and must not be copied into production.

### Current architecture

- `web-frontend` is a client-rendered React 18 and TypeScript app built with Vite. `App.tsx` owns authentication, project/task loading, tabs, and most mutations. `DashboardProgress.tsx`, `TaskWorkflow.tsx`, `DailyWork.tsx`, `Monitoring.tsx`, and `ActivityFeed.tsx` contain reusable feature UI.
- The Express and PostgreSQL API is a separate service in `backend`. It enforces sessions, project scope, roles, task lifecycle, audit, work logs, and monitoring. Keep this service and its database contracts during the web-framework migration.
- `mobile/App.tsx` is a separate Expo client. Keep it on its current API integration. Do not import web-only components into mobile.
- The current web API URL and proxy are configured in `web-frontend/src/App.tsx` and `web-frontend/vite.config.ts`. The web stores its session token in `sessionStorage` and automatic access/work refresh uses browser focus, polling, and `BroadcastChannel`.

### Phase 1 — visual theme, preserving Vite

1. Extract design tokens for the two supplied reference themes. Light mode uses a pale lavender-gray canvas, white cards, charcoal text, restrained blue/purple accents, subtle borders, and soft shadows. Dark mode uses a navy-charcoal canvas, deep blue cards, high-contrast text, restrained purple/cyan accents, and subtle borders. Do not use the earlier royal-blue-only prototype as the final palette.
2. Add an accessible light/dark switch with a system-aware initial choice and persisted preference. Apply tokens to sidebar, top bar, page background, cards, charts, controls, task statuses, dialogs, empty/error/loading states, and authentication.
3. Match the reference dashboard with the current scoped data: four real KPI cards, a date-selectable task trend chart, project progress, recent tasks, and upcoming milestones. Do not fabricate sample tasks, percentages, names, trend deltas, or milestones. If the existing API cannot support a panel faithfully, show an honest empty state or extend the existing scoped response/API with tests.
4. Keep role-specific navigation and all existing workflows. Add accessible labels, keyboard focus, contrast, responsive behavior, reduced-motion support, and test light/dark at desktop and mobile widths.

### Phase 2 — Next.js foundation and route parity

1. Add a separate Next.js app alongside `web-frontend` first. Keep the Vite application runnable as a rollback path until parity and role verification pass. Use the installed React/TypeScript ecosystem, avoid parallel component libraries, and document required Node version and commands.
2. Migrate the shared visual shell and theme preference, then authentication and all six navigation destinations. Preserve the backend Express API. Configure the API base URL with a server/client-safe environment variable. Recreate local development API proxy behavior and readable errors.
3. Preserve the current same-tab session behavior deliberately. Browser-only storage, `BroadcastChannel`, focus listeners, and polling must only run client-side. Prevent authenticated data from rendering before the client confirms its session. Do not place password hashes, reset tokens, invitation tokens, or session tokens in HTML, logs, URLs visible to other users, or server-rendered payloads.
4. Move each feature in place and keep existing API contracts: Projects, Dashboard, Tasks List/Kanban, Reports and Activity, People & Access, Settings, notifications, password recovery, task drawer, daily work, comments, dependencies, approvals, deadlines, and work logs. Preserve direct notification links and role-guarded deep links.
5. Choose server rendering only for public or safely shareable shell content. Keep authenticated project and task data behind verified session handling. Do not introduce duplicate auth, database tables, or a second API.

### Phase 3 — workflow parity and cutover

1. Compare every current Vite feature with its Next.js destination. Verify admin, manager, contributor, viewer, and unassigned accounts, including direct URL and API access.
2. Verify signup/registration alerts, role assignment, project creation/edit/archive, project membership/reporting manager, task CRUD, list/board, drawer, transitions, comments, dependencies, reviews/evidence, cancellation/reopening, deadline requests, daily work logs, dashboard dates, notifications, EOD, settings, activity, and password reset.
3. Verify same-browser and cross-session project/task/access updates, permission revocation while a drawer is open, and expired sessions. Confirm there are no stale or cross-user cached responses.
4. Run production builds and automated tests. Do a browser comparison against both supplied images at desktop, tablet, and mobile widths. Check keyboard navigation, screen-reader names, contrast, theme persistence, and visual overflow.
5. Keep Vite as the documented rollback until all parity checks pass. Then update root scripts, README, deployment configuration, and implementation report. Remove Vite only after the Next.js production app is verified. Keep backend, database migrations, reset commands, and mobile app intact.

### Acceptance criteria

- Next.js production build runs and the required routes work after sign-in.
- Light and dark modes closely follow the supplied images without hardcoded example data.
- Every page uses existing real, role-scoped API data and every privileged mutation remains backend-enforced.
- Task dates, approvals, comments, work logs, reminders, audit entries, registration alerts, and reset links preserve their existing behavior.
- The Expo client and existing database remain compatible. No database reset is part of the migration.
- Vite is retired only after documented parity and rollback checks pass.

### Risks and decisions

- The reference imagery contains fictional metrics and roadmap items. The app has no dedicated roadmap/milestone API identified during inspection. Show real project/task dates or a clear empty state until milestone data exists.
- Next.js introduces server/client boundaries and deployment requirements absent from the current Vite setup. Keep session and permission enforcement in the existing API while designing the client boundary, then test the deployment target before cutover.
- No dependency installation or full Next.js implementation is included in this plan update. The staged plan retains a working Vite rollback and avoids changing database records.

The written brief defined the initial palette and layout. The NovaHR reference arrived during implementation and informed the final header and dashboard. A separate approved mapping was unavailable, so this plan groups existing destinations under the six requested sections.

1. Extend the existing permission-filtered task list with completion dates from approval events and open request flags. Keep existing routes, database tables and response fields. Verify the API build, role checks and audit test.
2. Group Projects, Overview and Modules under Projects. Group Tasks and Board as List and Kanban. Move Daily work, EOD summaries and Activity to Reports. Group Team and Access under People & Access. Move notification settings to Settings and the inbox to the header. Keep project selection close to project views. Verify destinations by role, direct notification links and sign-in state.
3. Adapt DashboardProgress and the existing task workflow. Use the same scoped tasks for KPIs, trends, project breakdown, actions, deadlines and statuses. Use a native modal drawer for task details. Verify empty states, real field mappings and workflow actions.
4. Apply shared tokens, compact layouts, focus states and mobile breakpoints. Check responsive layouts and production builds before retiring unused presentation rules.
5. Exercise registration, permissions, workflows, reminders, reports and history with disposable data where supported. Record evidence and outstanding checks. No schema or mobile API replacement.

## Implementation status

The shared web frontend now includes the reference dashboard layout and persistent light and dark themes. The milestones panel uses accessible project target dates. The Next.js App Router entry point lives in `next-web`. It copies the shared UI before development or production builds and forwards API requests to the existing Express backend. Set `HUMORA_API_URL` to override the default backend at `http://127.0.0.1:4000`.

Run `npm --prefix next-web install` and then `npm --prefix next-web run dev`. The Next.js app uses port 5173 to preserve existing local recovery links. Stop Vite before starting Next.js on that port. The registry was unreachable during implementation, so the Next.js dependency install, production build and browser parity remain pending.
