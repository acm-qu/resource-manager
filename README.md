# resource-manager

Keeps every app on the ACM cPanel account (`quhosting`) under its CloudLinux limits, so the
hosting provider never sends limit-warning emails, and lets an admin set per-app budgets for
CPU, memory, disk I/O, IOPS, processes and entry processes.

Live at **https://resource-manager.qu.acm.org** (admin login).

## How it works

- **Governor** (`governor/`): a long-running Node 24 process. Every second it reads every
  account process from `/proc`, groups processes by app, compares usage with the targets
  (a % of each account limit) and each app's budget, and acts:
  - **Observe**: logs what it would do.
  - **Soft**: lowers CPU/disk priority (`renice`, `ionice`) and warns.
  - **Hard**: pauses/resumes the app in 100 ms cycles (CPU, disk), restarts it (memory),
    or trims idle workers (processes).
  It publishes live numbers and a disk-write allowance to `shared/state.json`, which
  cooperating apps (Masdar's uploads) use to pace themselves.
- **Supervisor** (`bin/supervise.sh`): started by cron every minute under a lock; restarts the
  governor if it exits and resumes any process it had paused.
- **Website** (`server/` + `public/`): the dashboard and its API. It never touches processes;
  it talks to the governor through a local socket.
- **`bin/rm-run <app> <command>`**: wrapper for cron jobs. Tags the job with its app, prevents
  duplicate runs and starts it at low CPU/disk priority.

Units everywhere: cpu = % of one core, mem = bytes, io = bytes/s, iops = calls/s,
procs and ep = counts. See `scripts/schema.sql`.

## Development

```sh
npm install
npm test
```

## Deploy

```sh
deploy/deploy.sh
```

Uploads a release to `~/apps/resource-manager/releases/<rel>`, applies the schema, publishes the
dashboard to `~/resource-manager.qu.acm.org`, switches `current`, and restarts the governor and
the website. Secrets live in `~/apps/resource-manager/shared/.env` on the server.
