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
| `io` | Δwrite_bytes ÷ Δt |
| `disk` | Δ(read_bytes + write_bytes) ÷ Δt (used only to split IOPS) |
| `idleMs` | time since the process was last busy (CPU > 0.5% or state R/D) |

A new or reused pid gets zero rates on its first tick instead of a spike.

## Per-app totals (`aggregate`)

Sums per app (and for the account): `cpu`, `mem` (RSS), `io`, `disk`, and `procs` as **threads**.
It also counts web **workers** (`lswsgi`, `lsphp`, `php`, `next-server`, `node`, `lsnode:`) and
how many are busy; these drive the entry-process split and the process guard.

## Official numbers (`readOfficial`)

`uapi ResourceUsage get_usages` every 10 s (each call takes ~0.8 s of wall time but almost no
CPU in the account). Mapping:

| cPanel id | Resource | Note |
|---|---|---|
| `lvecpu` | cpu | reported as % of the account's CPU limit; converted to % of one core |
| `lvememphy` | mem | includes the disk cache CloudLinux charges to the account |
| `lveio` | io | bytes/s |
| `lveiops` | iops | operations/s |
| `lvenproc` | procs | threads |
| `lveep` | ep | concurrent requests |

Limits come from the same call (`maximum`), with `lib/resources.js` defaults as fallback.

## Calibration

Own sums never match CloudLinux exactly (exited processes, the disk cache counted as memory,
buffered writes flushed later). For `cpu`, `mem`, `io` and `procs`:

```
ratio  = clamp(official / ownTotal, 0.5, 3)
factor = factor × 0.7 + ratio × 0.3        (smoothed, updated every 10 s)
app[r] = app[r] × factor[r]
```

Two resources can't be measured per process at all and are **split from the account figure**:

- **Entry processes**: by each app's share of busy workers (or of all workers when none is busy).
- **IOPS**: by each app's share of disk traffic. Read/write system calls are *not* disk
  operations (measured: 355 calls/s while cPanel reported 0 IOPS), so they are not used.

Both splits are estimates, and the dashboard says so.

## Account figures used for decisions

`index.js` uses, per resource, the larger of the calibrated own sum and cPanel's figure while
that figure is fresh (< 15 s). Own numbers react within a second; cPanel's are authoritative but
10 s old. Taking the larger errs on the safe side.

## Accuracy check (measured at deploy)

| Resource | Own (calibrated) | cPanel |
|---|---|---|
| Memory | 1,012 MB | 1,019 MB |
| Threads | 135 | 130 |
