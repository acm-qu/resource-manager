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

## How it relates to the other apps

The resource manager is not a proxy or a container around the other apps. It is a neighbour
running under the **same Linux user** (`quhosting`) as every app on the account. Two consequences:

1. **It needs no changes to the other apps.** The same user can read every one of their processes
   in `/proc` and send them signals, exactly as the owner could from SSH.
2. **It can only use what that user can do.** It has no root and no access to CloudLinux's own
   limits, so it works one process at a time: priorities, pause/resume, restarts and stopping
   idle workers.

```mermaid
flowchart TB
  subgraph limits["CloudLinux limits for the whole account: 4 cores · 4 GB · 30 MB/s · 4,096 IOPS · 200 threads · 150 requests"]
    direction LR
    rm["Resource manager<br/>(governor)"]
    subgraph apps["Apps on the account"]
      direction TB
      link["link.qu.acm.org<br/>Python · 18 workers"]
      wiki["csewiki<br/>Next.js"]
      lib["library (acm-media)<br/>Node + cron worker"]
      mas["masdar<br/>Node + cron jobs"]
      php["PHP / static sites"]
      pg["PostgreSQL 18<br/>(protected)"]
    end
    rm -- "1 · read /proc every second" --> apps
    rm -- "2 · renice / ionice (soft)" --> apps
    rm -- "3 · SIGSTOP / SIGCONT cycles (hard)" --> apps
    rm -- "4 · touch tmp/restart.txt (memory)" --> apps
    rm -- "5 · SIGTERM idle workers (threads)" --> apps
    mas -. "6 · paces its own uploads<br/>from state.json" .-> rm
  end
```

### How each app is recognised

| App | How it runs | How the governor knows a process is its |
|---|---|---|
| link.qu.acm.org | Python app (`lswsgi` workers) | working folder inside `~/link.qu.acm.org` |
| csewiki.qu.acm.org | Next.js server | working folder inside `~/csewiki.qu.acm.org` |
| library.qu.acm.org (acm-media) | Node app + its own cron jobs | `lsnode:~/apps/acm-media/app`; cron jobs by the `~/apps/acm-media/...` path in their command line |
| masdar.qu.acm.org | Node app + cron jobs | `lsnode:~/apps/masdar/app`; cron jobs tagged by `bin/rm-run masdar` |
| PHP and static sites | `lsphp`, started on demand | working folder inside the site's docroot |
| PostgreSQL 18 (self-hosted) | `~/pgsql18`, `~/pgdata18` | path in its command line; **protected** |
| anything else | — | counted as `other` (or `unattributed` if too short-lived to see) |

New subdomains and Node/Python apps are discovered from cPanel every 5 minutes and start in
**observe** mode.

### How it limits each resource in another app

Nothing happens to an app until you switch it out of **observe** mode in the dashboard.

| Resource | Soft mode | Hard mode | What the app experiences |
|---|---|---|---|
| CPU | `renice +10`: the app's processes yield to others | the app's processes are paused and resumed every 100 ms so they run only the allowed fraction of the time | slower responses while over budget, never errors |
| Disk I/O, IOPS | `ionice -c3`: the app's disk access waits for everyone else's | same pause/resume cycles (a paused process does no disk I/O) | slower file and database work |
| Memory | warning event | graceful restart through `tmp/restart.txt` after 30 s over budget (at most every 10 min) | one slow request while a fresh worker starts |
| Processes (threads) | warning event | oldest **idle** workers get `SIGTERM`; LiteSpeed starts new ones when traffic needs them | none while idle; busy workers are never touched |
| Entry processes | measured only | measured only (CloudLinux gives no per-app figure) | — |

Rules that always apply:

- **Who gives way first:** an app over its own budget is held to it; while the whole account is over
  a target, **bulk** apps give way before **interactive** ones, largest users first, and no app is
  cut below 20% of its usage.
- **Websites are never starved:** interactive apps are never paused more than half of each 100 ms.
- **Protected apps are never touched:** PostgreSQL 18 (other apps wait on its locks) and the
  manager itself.
- **Nothing is left paused:** every paused process is recorded before it is paused, and the
  supervisor resumes it within about a second if the governor stops for any reason. The kill
  switch resumes everything at once.
- **Cooperation is optional:** apps that do bulk work can pace themselves instead of being paused.
  Masdar reads its disk allowance from `shared/state.json` before writing each upload chunk
  (`lib/rm-client.js`); cron jobs can run through `bin/rm-run <app>` to be tagged, kept from piling
  up and started at low priority. Other apps' own crontabs are never edited.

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

## Accuracy (margin of error)

Measured on the account against cPanel's own figures (the numbers the warning emails are based on),
in steady 22-second phases. The dashboard shows each margin next to every value and explains it in
"How accurate are these numbers?" on the Overview page.

| Resource | Margin of error | Why |
|---|---|---|
| CPU | **exact** for running apps | Processes shorter than the 1 s scan (cPanel's own tools, quick cron jobs) are in the account total and shown as *unattributed*, not under an app |
| Memory | **±8%** (measured 1–8%) | CloudLinux also charges the disk cache; spread across apps by calibration |
| Disk I/O | **±12%** | Writes match exactly; uncached reads read ~12% low |
| IOPS | cPanel's figure, **≤ 10 s old** | Not measurable per process; per-app values are estimates split by disk traffic |
| Processes (threads) | **±3 threads** | Counts threads, as CloudLinux does |
| Entry processes | cPanel's figure, **≤ 10 s old** | Not measurable per process; per-app values are estimates split by busy workers |

Decisions use the higher of the live measurement and cPanel's latest figure, so a margin never lets
the account cross a target unnoticed; the targets sit 10–25% below each limit partly to absorb these
margins. Method and raw results: [`docs/02-metrics-and-calibration.md`](docs/02-metrics-and-calibration.md).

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
