# 2. Usage calculation and calibration

**Code:** `governor/metrics.js`, `governor/official.js`
**Tests:** `test/metrics.test.js`

## Purpose

Turn raw counters into per-app and account-wide usage for all six resources, in the same terms
CloudLinux uses to decide when a limit is hit.

## Rates (`Rates.update`)

For each process, compared with its previous reading (same pid **and** starttime):

| Value | Formula |
|---|---|
| `cpu` | Δticks ÷ CLK_TCK (100) ÷ Δt × 100 (% of one core) |
| `io` | Δ(read_bytes + write_bytes) ÷ Δt: CloudLinux's I/O limit counts reads **and** writes |
| `idleMs` | time since the process was last busy (CPU > 0.5% or state R/D) |

A new or reused pid gets zero rates on its first tick instead of a spike.

## Per-app totals (`aggregate`)

Sums per app (and for the account): `cpu`, `mem` (RSS), `io`, and `procs` as **threads**
(CloudLinux's process limit counts threads: 135 threads vs 44 processes when it reported 130).
It also counts web **workers** (`lswsgi`, `lsphp`, `php`, `next-server`, `node`, `lsnode:`) and
how many are busy; these drive the entry-process split and the process guard.

## Official numbers (`readOfficial`)

`uapi ResourceUsage get_usages` every 10 s. Mapping:

| cPanel id | Resource | Note |
|---|---|---|
| `lvecpu` | cpu | reported as % of the account's CPU limit; converted to % of one core |
| `lvememphy` | mem | includes the disk cache CloudLinux charges to the account |
| `lveio` | io | bytes/s, reads + writes |
| `lveiops` | iops | operations/s |
| `lvenproc` | procs | threads |
| `lveep` | ep | concurrent requests |

Limits come from the same call (`maximum`), with `lib/resources.js` defaults as fallback.

Each call costs the account CPU (about half a core-second; measured as ~50% of a core when called
continuously), so polling every 10 s costs the governor ~5% of a core. Polling every 30 s would
cut that to ~2% at the price of staler account gauges for CPU, IOPS and entry processes.

## Calibration

Only **memory** and **threads** are calibrated. They change slowly, and CloudLinux charges a
little more than the processes' own counters show (the disk cache as memory, threads of
processes that just exited):

```
ratio  = clamp(official / ownTotal, 0.5, 3)
factor = factor × 0.7 + ratio × 0.3        (smoothed, updated every 10 s)
app[r] = app[r] × factor[r]                for r in mem, procs
```

**CPU and disk I/O are not scaled.** They change second to second while cPanel's figure is up to
10 s old, and part of cPanel's CPU comes from processes too short-lived for a 1 s scan (cPanel's
own `uapi` tools, cron jobs that start and finish between scans). Scaling the visible apps up to
cover that inflated the apps that were actually running (185% of a core shown vs 152% real).
The difference is published as `unattributed` (account usage minus the sum of all apps) and
shown on the Overview.

Two resources can't be measured per process at all and are **split from the account figure**:

- **Entry processes**: by each app's share of busy workers (or of all workers when none is busy).
- **IOPS**: by each app's share of disk traffic (`io`). Read/write system calls are *not* disk
  operations (measured: 355 calls/s while cPanel reported 0 IOPS), so they are not used.

## Account figures used for decisions

`index.js` uses, per resource, the larger of the measured own sum and cPanel's figure while that
figure is fresh (< 15 s). Own numbers react within a second; cPanel's are authoritative but up to
10 s old. Taking the larger errs on the safe side, so short-lived processes can't push the account
over a target unseen.

## Measured accuracy

Steady 22-second phases on the account, each compared with cPanel polled every second:

| Resource | cPanel | Sum of apps | Margin |
|---|---|---|---|
| Disk I/O, buffered writes ~4 MB/s | 4.01 MB/s | 4.01 MB/s | exact |
| Disk I/O, uncached reads ~4 MB/s | 4.55 MB/s | 4.00 MB/s | ~12% under |
| Memory | 990–1,015 MB | 990–1,075 MB | 1–8% |
| Threads | 131–133 | 130–131 | 1–3 threads |
| CPU, one busy core | 148% of a core | 100% (+ ~50% unattributed: the test's own `uapi` calls) | exact for running apps |
| Entry processes, IOPS | from cPanel | split from cPanel | exact total, up to 10 s old |
