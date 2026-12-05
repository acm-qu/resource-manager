# 5. Pause/resume throttler

**Code:** `governor/throttle.js`, used by `governor/enforce.js`
**Tests:** `test/throttle.test.js` (the real-process test runs on Linux only)

## Purpose

Hold a hard-mode app to a fraction of its natural CPU and disk usage. An unprivileged cPanel
account has no access to the kernel's limit groups, but it can pause and resume its own
processes, which is how the common `cpulimit` tool works.

## Mechanism

Every 100 ms period, for each throttled app:

```
SIGCONT all of the app's pids
after fraction × 100 ms: SIGSTOP all of them
```

A stopped process uses no CPU and issues no disk I/O, so both drop to roughly `fraction` of what
the app would naturally use.

## Choosing the fraction (`Enforcer.throttle`)

The app is measured *while* throttled, so its natural usage is estimated as:

```
natural  = measured / currentFraction
fraction = min over cpu, io, iops of (allowed / natural)
fraction = max(fraction, 0.2 for bulk apps, 0.5 for interactive apps)
```

The floor means an interactive app (a website) is never paused more than half of each period.
A throttle is held at least 10 s after its last constraint before it is released.

## Safety

| Risk | Guard |
|---|---|
| The governor dies while a process is stopped | Every pid that may be paused is written to `shared/paused.pids` **before** its first SIGSTOP; `bin/supervise.sh` resumes them as soon as the governor exits, and the governor resumes them on start |
| A release races with a pending pause | `clear()` cancels the period's pending SIGSTOP timer before sending SIGCONT |
| An app's pid list changes | pids dropped from the list are resumed immediately |
| Pausing itself | the governor's own pid and its parent (the supervisor) are never paused |
| Pausing the database | protected apps never reach the throttler |
| Admin needs it to stop now | "Resume now" (per app) and the kill switch (everything) call `clear()` / `releaseAll()` |

## Cost

Two signals per process every 100 ms: well under 1% of a core per throttled app.

## Measured

On the server, a busy-loop process throttled to 0.3 used 15–45% of a core over 3 s and was
running (not `T`) after release.
