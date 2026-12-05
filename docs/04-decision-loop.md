# 4. Decision loop

**Code:** `governor/decide.js`
**Tests:** `test/decide.test.js`

## Purpose

Each second, decide per resource which apps must give way and how much they may use, as a pure
function of that tick's numbers (easy to test, no side effects).

## Input and output

```
decide({ usage, limits, targets, apps, engaged, killSwitch }) →
  { constraints, would, engaged, pressure, targetAbs, ioAllowance }
```

- `constraints[app][resource] = { allowed, reason: 'budget' | 'account' }` for apps that may be acted on
- `would[]`: the same for observe-mode apps and everything under the kill switch
- `engaged[resource]`: hysteresis state for the next tick
- `pressure`: `normal` (< 90% of the worst target), `high` (90–100%), `critical` (≥ 100%)
- `ioAllowance[app]`: bytes/s the app may write (see [07](07-cooperating-apps.md))

## Algorithm

For each enforceable resource (`cpu`, `io`, `iops`, `mem`, `procs`):

```
targetAbs  = limit × target%
releaseAbs = limit × (target% − 5)
engaged    = total > targetAbs ? true : total < releaseAbs ? false : previous

1. Own budgets: every app with usage > cap is limited to cap        (reason: budget)
2. Account line, only while engaged:
     over = total − releaseAbs
     for app in apps with usage > 0, not protected,
              sorted bulk first, then by usage (largest first):
       take   = min(over, usage × 0.8)       never cut an app below 20%
       limit app to usage − take             (reason: account)
       over  −= take   (only if the app can actually be acted on)
       stop when over ≤ 0
```

When an app gets two limits for one resource, the lower one wins.

### Why release 5 points below the target

Without a gap, usage hovering at the target would engage and release every second, and the
throttler would flicker on and off. Taking back down to the release line also leaves room for
the next spike.

### Why observe apps don't reduce `over`

An observe-mode app can't actually give anything back, so the overshoot keeps being assigned to
the next app in line; the event log then shows both what *would* happen and what did.

## Entry processes

Measured and included in `pressure`, never enforced (account-wide figure only).

## Disk-write allowance

```
room          = targetAbs.io − (total.io − app.io)      what's left for this app
ioAllowance   = max(512 KB/s, min(app budget, room))
```

Published for every app in every mode: pacing is something a cooperating app chooses to do, not
an enforcement action, so even an observe-mode Masdar never pushes the account over its I/O
target.
