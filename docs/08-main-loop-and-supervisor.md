# 8. Main loop, supervisor and fail-safe

**Code:** `governor/index.js`, `bin/supervise.sh`

## Startup

1. Resume every pid in `shared/paused.pids` (left over from a crash), then empty the file.
2. Discover apps and sync them to the database; load settings.
3. Read cPanel's usage once.
4. Log a `governor started` event and open the control socket.

## Timers

| Every | Does |
|---|---|
| 1 s | tick (below); fixed-rate loop that waits for the previous tick, so ticks never overlap |
| 10 s | cPanel usage: calibration, near-miss and likely-fault detection |
| 5 min | app discovery and settings reload |
| 1 min | at 03:00 once a day, history rollup |

## One tick

```
procs = scan()                         read /proc
rates.update(procs)                    per-process rates
agg   = aggregate(procs, ownerOf)      per-app sums (attribution cached per pid:starttime)
calibration.apply(agg, cPanel usage)
total = max(own, cPanel if fresh) per resource
d     = decide(...)
enforcer.apply(d.constraints, ...)
log "would" entries that started this tick
write shared/state.json   (tmp file + rename: readers never see half a file)
history.add(sample)
```

## `shared/state.json`

Read by the website (through the socket) and by cooperating apps (directly):

```json
{
  "ts": 1796473820000, "pressure": "normal", "killSwitch": false,
  "limits": {...}, "targets": {...}, "targetAbs": {...},
  "account": { "cpu": 2, "mem": 1061158912, "io": 8192, "iops": 0, "procs": 130, "ep": 16 },
  "official": { "usage": {...}, "at": 1796473815000 },
  "engaged": { "io": false, ... },
  "apps": {
    "masdar": { "label": "...", "mode": "observe", "priority": "interactive", "protected": false,
                "budgets": {}, "usage": {...}, "workers": 1, "throttle": 1,
                "ioAllowance": 28311552, "constrained": [] }
  },
  "paused": 0
}
```

## Shutdown

On SIGTERM, SIGINT, an uncaught exception or an unhandled rejection: release every throttle
(SIGCONT), empty `paused.pids`, flush the current minute of history, exit.

## Supervisor (`bin/supervise.sh`)

```
cron: * * * * * ~/apps/resource-manager/current/bin/supervise.sh
```

- `flock -n` on `shared/supervise.lock`: every start after the first exits immediately.
- Loop: run the governor from `current` → when it exits, `kill -CONT` every pid in
  `paused.pids` → log the exit code → wait 1 s → start again.
- `current` is resolved on every start, so a deploy only has to stop the governor.
- Caps `~/logs/resource-manager-governor.log` at about 5 MB.

### Guarantee

Whatever happens to the governor (crash, `kill -9`, deploy), any process it paused is resumed
within about a second by the supervisor, or at the latest when the governor starts again.
