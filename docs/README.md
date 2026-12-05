# Low-level design

One document per part of the system, in the order data flows through the governor each second.

| # | Part | Code | Document |
|---|---|---|---|
| 1 | Process collector and app attribution | `governor/collector.js`, `attribution.js`, `registry.js` | [01-collector-and-attribution.md](01-collector-and-attribution.md) |
| 2 | Usage calculation and calibration | `governor/metrics.js`, `official.js` | [02-metrics-and-calibration.md](02-metrics-and-calibration.md) |
| 3 | Settings model: targets, budgets, modes, priority | `lib/store.js`, `scripts/schema.sql` | [03-settings-model.md](03-settings-model.md) |
| 4 | Decision loop | `governor/decide.js` | [04-decision-loop.md](04-decision-loop.md) |
| 5 | Pause/resume throttler | `governor/throttle.js` | [05-throttler.md](05-throttler.md) |
| 6 | Soft mode, memory guard and process guard | `governor/enforce.js` | [06-enforcement.md](06-enforcement.md) |
| 7 | Cooperating apps: pacing client and `rm-run` | `lib/rm-client.js`, `bin/rm-run` | [07-cooperating-apps.md](07-cooperating-apps.md) |
| 8 | Main loop, supervisor and fail-safe | `governor/index.js`, `bin/supervise.sh` | [08-main-loop-and-supervisor.md](08-main-loop-and-supervisor.md) |
| 9 | History, events and near-misses | `governor/history.js`, `lib/store.js` | [09-history-and-events.md](09-history-and-events.md) |
| 10 | Governor socket and API | `governor/socket.js`, `server/` | [10-api.md](10-api.md) |
| 11 | Dashboard | `public/` | [11-dashboard.md](11-dashboard.md) |
| 12 | Security | `server/auth.js`, deploy | [12-security.md](12-security.md) |
| 13 | Deployment and operations | `deploy/` | [13-deployment.md](13-deployment.md) |

## Units used throughout

| Key | Meaning | Base unit |
|---|---|---|
| `cpu` | CPU time | % of one core (100 = 1 core; the account limit is 400) |
| `mem` | resident memory | bytes |
| `io` | disk writes | bytes per second |
| `iops` | disk operations | per second (account figure from cPanel) |
| `procs` | processes | threads (CloudLinux's process limit counts threads) |
| `ep` | entry processes | concurrent requests (account figure from cPanel) |
