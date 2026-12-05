# 6. Soft mode, memory guard and process guard

**Code:** `governor/enforce.js`
**Tests:** `test/throttle.test.js`

`Enforcer.apply()` receives the decision loop's constraints and acts per app according to its mode.
It emits one event when an action engages for an app/resource and one when it releases.

## Soft mode

| Constraint | Action | Once per |
|---|---|---|
| cpu | `os.setPriority(pid, 10)` (renice +10) | process |
| io, iops | `ionice -c3 -p <pid>` (idle disk priority) | process |
| mem, procs | event only | engage |

An unprivileged account can lower a process's priority but never raise it back, so soft mode
stays in effect until that worker restarts (LiteSpeed recycles workers regularly).

## Hard mode

### CPU, disk, IOPS
Throttled by the pause/resume throttler, see [05](05-throttler.md).

### Memory guard

```
over budget (constraint present) continuously for 30 s
and no restart of this app in the last 10 minutes
→ graceful restart
```

The restart touches `<app root>/tmp/restart.txt`; LiteSpeed starts a fresh worker on the next
request and retires the old one. Apps without a restart hook (static/PHP sites, PostgreSQL) get
an event instead. The admin can also restart an app from the dashboard.

### Process guard

CloudLinux's process limit counts **threads**. While an app is over its thread allowance:

```
candidates = the app's lswsgi / lsphp / php / lsnode workers
             that are sleeping (state S) and idle ≥ 60 s, oldest first
stop candidates (SIGTERM) until the excess threads are covered
at most once a minute per app
```

LiteSpeed starts new workers when traffic needs them. Busy workers, PostgreSQL and anything
not recognised as a web worker are never stopped. This matters most for `link.qu.acm.org`,
which keeps 18 Python workers.

## Constants

| Constant | Value |
|---|---|
| `MIN_FRACTION` | bulk 0.2, interactive 0.5 |
| `HOLD_MS` | 10 s |
| `MEM_GRACE_MS` | 30 s |
| `MEM_COOLDOWN_MS` | 10 min |
| `TRIM_IDLE_MS` | 60 s |
| `TRIM_COOLDOWN_MS` | 60 s |
