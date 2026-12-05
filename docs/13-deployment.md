# 13. Deployment and operations

**Code:** `deploy/deploy.sh`, `deploy/start.cjs`, `deploy/htaccess`, `deploy/SETUP.md`

## Server layout

```
~/apps/resource-manager/
├── app/start.cjs            registered in Setup Node.js App (Node 24, URL /api)
├── app/tmp/restart.txt      touched to restart the website
├── releases/<timestamp>-<sha>/   one per deploy, last 5 kept
├── current -> releases/...
└── shared/
    ├── .env                 secrets (mode 600)
    ├── state.json           written every second by the governor
    ├── paused.pids          pids that may be paused right now
    ├── gov.sock             governor control socket
    ├── supervise.lock       one supervisor at a time
    └── locks/               rm-run job locks
~/resource-manager.qu.acm.org/    dashboard files (+ cPanel's api/ routing folder)
~/logs/resource-manager-governor.log
```

## What `deploy/deploy.sh` does

1. rsync the repository (without `node_modules`, `.git`, `.env`) to a new release folder.
2. `npm install --omit=dev` with Node 24.
3. Apply `scripts/schema.sql` (idempotent).
4. Publish `public/` and `deploy/htaccess` to the subdomain folder, keeping cPanel's `api/`,
   `.well-known` and `cgi-bin`, and make `api/` readable by LiteSpeed.
5. Copy `start.cjs`, point `current` at the release, touch `tmp/restart.txt`.
6. Stop the governor (SIGTERM); the supervisor starts it again from the new release.
   Add the supervisor to the crontab if it's missing.
7. Keep the last 5 releases.
8. Smoke test: dashboard 200, `/api/auth/me` 401, `state.json` age and app count.

## Startup file

`deploy/start.cjs` loads `shared/.env` with `process.loadEnvFile()` and dynamically imports the
ESM server from `current`, the same pattern Masdar uses on this account.

## Operations

| Task | How |
|---|---|
| See what it's doing | dashboard Events page, or `tail ~/logs/resource-manager-governor.log` |
| Stop all enforcement now | dashboard kill switch |
| Restart the governor | `pkill -f apps/resource-manager/current/governor` (the supervisor restarts it) |
| Remove completely | kill switch, delete the supervisor crontab line, `pkill -f apps/resource-manager/current/governor` |
| Read the admin password | `grep ADMIN_PASSWORD ~/apps/resource-manager/shared/.env` |

## Its own cost

| Part | CPU | Memory |
|---|---|---|
| Governor | ~1–2% of one core (scans ~50 processes/s) | ~60 MB |
| Throttling | < 1% per throttled app | — |
| Website | only while the dashboard is open | ~70 MB while running |
| Database writes | ~15 rows/minute on cPanel's PostgreSQL | — |
