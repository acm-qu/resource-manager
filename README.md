# resource-manager

Keeps every app on the ACM QU cPanel account (`quhosting`) under its CloudLinux limits, so the
hosting provider never sends limit-warning emails, and lets an admin decide how much CPU,
memory, disk I/O, IOPS, processes and entry processes each app may use.

Dashboard: **https://resource-manager.qu.acm.org** (admin login).

## Why it exists

Every app on the account shares one set of CloudLinux limits:

| Resource | Account limit | Default target |
|---|---|---|
| CPU | 4 cores (400%) | 85% |
| Memory | 4 GB | 75% |
| Disk I/O (writes) | 30 MB/s | 90% |
| IOPS | 4,096 | 85% |
| Processes (CloudLinux counts threads) | 200 | 80% |
| Entry processes (concurrent requests) | 150 | 80% |

When anything reaches a limit, CloudLinux slows down whatever is running and logs a *fault*,
and faults trigger the warning emails. The built-in limiter only acts *at* the limit, so it
can't prevent them. The resource manager draws its own line (the **target**) below each limit
and decides who slows down first, so the account never reaches the ceiling.

## System design

```mermaid
flowchart LR
  subgraph account["cPanel account quhosting (one shared set of CloudLinux limits)"]
    direction LR
    subgraph gov["Governor (always running)"]
      sup["bin/supervise.sh<br/>cron + flock, resumes paused pids"] --> g["governor/index.js<br/>1 s loop"]
      g --> col["collector + attribution"] --> met["metrics + calibration"] --> dec["decide"] --> enf["enforce / throttle"]
    end
    apps["Every app's processes<br/>link · csewiki · library · masdar · PHP sites · PostgreSQL 18"]
    col -. reads /proc .-> apps
    enf -. renice · ionice · SIGSTOP/SIGCONT · restart · trim .-> apps
    g -- writes --> state[("shared/state.json<br/>live numbers + I/O allowance")]
    g <-- socket --> sock[("shared/gov.sock")]
    masdar["Masdar uploads<br/>(lib/rm-client.js)"] -- paces itself --> state
    cron["cron jobs via bin/rm-run"] -.-> apps
    subgraph web["resource-manager.qu.acm.org"]
      ui["Dashboard (public/)<br/>served by LiteSpeed"] --> api["API (server/)<br/>Node 24 at /api"]
    end
    api <--> sock
  end
  g -- every 10 s --> cpanel["cPanel usage (uapi)<br/>official numbers"]
  g & api --> db[("PostgreSQL 9.6 (cPanel)<br/>settings · history · events")]
```

Two processes and a shared folder:

- **Governor** (`governor/`): a long-running Node 24 process, kept alive by
  `bin/supervise.sh` (cron every minute, `flock` keeps one copy). Every second it:
  1. reads every account process from `/proc` and assigns each one to an app;
  2. turns the counters into per-app usage, calibrated every 10 s against cPanel's official
     numbers (what the warning emails are based on);
  3. decides, per resource, who has to give way: apps over their own budget first, then,
     while the account is over a target, bulk apps before interactive ones;
  4. acts according to each app's mode:
     - **Observe**: logs what it *would* do (the default for every app);
     - **Soft**: lowers CPU and disk priority and warns;
     - **Hard**: pauses/resumes the app in 100 ms cycles (CPU, disk), restarts it (memory),
       or stops idle workers (processes);
  5. publishes `shared/state.json` and saves history and events.
- **Website** (`server/` + `public/`): the dashboard and its API. LiteSpeed serves the
  dashboard files; only `/api` reaches Node. It never touches processes itself: it reads and
  writes settings in PostgreSQL and talks to the governor through a Unix socket.
- **Cooperating apps**: Masdar paces its upload writes to the allowance in `state.json`;
  cron jobs run through `bin/rm-run` so they are attributed to their app, never pile up, and
  start at low priority.

The detailed design of every part is in [`docs/`](docs/README.md).

## File structure

```
resource-manager/
├── governor/                  the always-running governor
│   ├── index.js               main 1 s loop: measure → decide → act → publish
│   ├── config.js              paths and timing constants
│   ├── collector.js           reads /proc for every account process
│   ├── attribution.js         decides which app owns a process (pure, tested)
│   ├── registry.js            discovers apps from cPanel (domains, Node and Python apps)
│   ├── metrics.js             rates, per-app totals, calibration against cPanel
│   ├── official.js            cPanel's LVE usage and limits (uapi)
│   ├── decide.js              who gives way and by how much (pure, tested)
│   ├── enforce.js             soft and hard actions: priority, restart, trimming
│   ├── throttle.js            pause/resume throttler (cpulimit-style)
│   ├── history.js             15-minute live buffer, per-minute history, nightly rollup
│   └── socket.js              local control socket used by the website
├── server/                    the dashboard's API (Node 24, mounted at /api)
│   ├── server.js              Express app
│   ├── auth.js                admin password, 12-hour session cookie, login rate limit
│   ├── routes.js              status, live, history, apps, targets, events, kill switch
│   └── governor.js            client for the governor's socket
├── public/                    the dashboard (no build step), served by LiteSpeed
│   ├── index.html
│   ├── app.js                 Overview, Apps, App detail, Targets, Events
│   └── styles.css
├── lib/                       shared by the governor and the website
│   ├── resources.js           resource keys, labels, units, default limits and targets
│   ├── db.js                  PostgreSQL pool
│   ├── store.js               settings, app sync, event log
│   └── rm-client.js           I/O pacing client that other apps vendor
├── bin/
│   ├── supervise.sh           keeps the governor running; resumes paused processes
│   └── rm-run                 cron-job wrapper: app tag, no duplicate runs, low priority
├── scripts/schema.sql         database tables (PostgreSQL 9.6-safe)
├── deploy/                    deploy.sh, SETUP.md, start.cjs, htaccess
├── docs/                      low-level design of every part
└── test/                      node:test suites (one real-process test runs on Linux only)
```

## Units

Stored and exchanged in base units everywhere: `cpu` = % of one core (100 = 1 core),
`mem` = bytes, `io` = bytes written per second, `iops` = disk operations per second,
`procs` = threads (what CloudLinux's process limit counts), `ep` = concurrent requests.

## Development

```sh
npm install
npm test
```

The real-process throttle test needs Linux `/proc`; it is skipped on macOS and runs on the server.

## Deploy

```sh
deploy/deploy.sh
```

Uploads a release to `~/apps/resource-manager/releases/<rel>`, applies the schema, publishes the
dashboard, switches `current`, and restarts the website and the governor. First-time setup and
how to hook other apps in are in [`deploy/SETUP.md`](deploy/SETUP.md).

## Turning it off

Use the **kill switch** in the dashboard: every app goes to observe mode and every paused
process resumes immediately. To remove it completely, also delete the supervisor line from the
crontab and run `pkill -f apps/resource-manager/current/governor`.
