# HUMORA Web Frontend

A separate responsive web frontend for the HUMORA Project Tracker. It uses React + TypeScript + Vite and talks to the existing Node/Express API.

## Run it

1. Start PostgreSQL and ensure the `humora_tracker` schema and seed data are loaded.
2. Start the backend in a separate terminal:

```bash
cd backend
npm install
npm run dev
```

3. Start the web frontend in another terminal:

```bash
cd web-frontend
npm install
npm run dev
```

4. Open the URL printed by Vite, normally `http://localhost:5173`.

The Vite development server proxies `/api` requests to `http://localhost:4000`, so the browser does not need a separate API URL in local development.

## Features
- Responsive project dashboard
- Project progress and task statistics
- Task list with status updates
- Module/topic structure overview
- Add module
- Add task and assign it to a project member
- Add project member
- Search tasks
- API connection error and retry state

## Notes
- This is a starter web UI, not a production-ready SaaS app.
- Authentication, invitation emails, permission enforcement, audit trail, file uploads, notifications and full topic nesting management still need implementation.
- The demo project ID is currently configured in `src/App.tsx` to match the included SQL seed data.
