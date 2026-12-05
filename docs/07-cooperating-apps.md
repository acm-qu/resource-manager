# 7. Cooperating apps: pacing client and `rm-run`

**Code:** `lib/rm-client.js`, `bin/rm-run`
**Tests:** `test/rm-client.test.js`

Pausing is a blunt tool. Apps that do bulk work can instead slow *themselves* down smoothly.

## I/O pacing client (`lib/rm-client.js`)

A dependency-free file that apps copy (Masdar vendors it as `public/services/ioBudget.js`).

```js
import { take, pressure } from './ioBudget.js';
await take('masdar', chunk.length); // wait until writing these bytes fits the budget
await appendFile(file, chunk);
```

- Reads `~/apps/resource-manager/shared/state.json` at most once a second.
- Rate = `apps[app].ioAllowance ÷ apps[app].workers` (the allowance is shared by the app's worker
  processes; each paces its own share).
- Token bucket per process: each `take()` reserves the next free slot
  (`nextFree += bytes ÷ rate`) and waits for it, so concurrent uploads in one worker queue up.
- No state file, or one older than 5 s (governor down): fixed fallback of 10 MB/s.
- `pressure()` returns the account pressure (`normal`, `high`, `critical`).

The allowance is the room under the account's I/O target left by every other app, capped by the
app's own budget (see [04](04-decision-loop.md)).

## Cron wrapper (`bin/rm-run`)

```
rm-run <app-key> <command> [args...]
```

| Feature | How |
|---|---|
| Attribution | exports `RM_APP=<app-key>`; every child process inherits it and the collector reads it |
| No pile-ups | `flock -n` on `shared/locks/<app>-<hash of command>.lock`: a second copy exits at once |
| Low priority | starts the command under `nice -n 10 ionice -c3` |

Crontab example:

```
*/2 * * * * ~/apps/resource-manager/current/bin/rm-run library /opt/alt/alt-nodejs24/root/usr/bin/node worker.mjs
```
