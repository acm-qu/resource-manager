# 1. Process collector and app attribution

**Code:** `governor/collector.js`, `governor/attribution.js`, `governor/registry.js`
**Tests:** `test/collector.test.js`

## Purpose

Every second, list every process the account owns and assign each one to an app, so usage can
be added up and acted on per app.

## Collector (`scan()`)

Walks `/proc` and keeps directories whose owner uid is the account's (`process.getuid()`).
For each process it reads:

| File | Fields | Used for |
|---|---|---|
| `/proc/<pid>/stat` | state, ppid, utime+stime (ticks), starttime | CPU rate, idle detection, pid-reuse detection |
| `/proc/<pid>/status` | `VmRSS`, `Threads` | memory, thread count (the process limit counts threads) |
| `/proc/<pid>/io` | `write_bytes`, `read_bytes` | disk writes (`io`), disk traffic (IOPS split) |
| `/proc/<pid>/cmdline` | full command line | attribution (`lsnode:<root>`) |
| `/proc/<pid>/cwd` | working folder | attribution |
| `/proc/<pid>/environ` | `RM_APP` | attribution of jobs started by `bin/rm-run` |

`stat` is parsed from the **last** `)` because command names may contain spaces and
parentheses (e.g. `next-server (v16.3.1)`).

Command line, working folder and `RM_APP` don't change during a process's life, so they are
cached under `pid:starttime` and the cache is pruned each scan. A reused pid gets a new
starttime, so it is never confused with the old process.

Processes that exit mid-read are skipped. All reads are synchronous: each file is a few hundred
bytes and the whole scan of ~50 processes takes a few milliseconds.

## Attribution (`attribute(proc, apps)`)

Pure function; first matching rule wins:

1. **`RM_APP` tag** set by `bin/rm-run`, if it names a known app.
2. **`lsnode:<root>` command line** (LiteSpeed's Node workers): the app whose roots include that
   root (trailing slashes ignored).
3. **Working folder**: the app with the *longest* root that contains it. A root only matches
   whole path segments (`/home/x/link` does not contain `/home/x/linkshortener`).
4. Otherwise **`other`**.

Results are cached per `pid:starttime` in the main loop and cleared when settings reload.

## App registry (`discover()`)

Runs at start and every 5 minutes. Sources:

| Source | Command | Produces |
|---|---|---|
| Domains | `uapi DomainInfo domains_data` | one `site` app per subdomain, root = docroot; the main domain's `public_html` becomes `main` |
| Node apps | `cloudlinux-selector get --interpreter nodejs` | `node` apps; root = app root, also the restart hook |
| Python apps | `cloudlinux-selector get --interpreter python` | `python` apps; same |
| Built in | — | `resource-manager` (self, protected), `postgres` (`~/pgdata18`, `~/pgsql18`, protected), `other` |

App keys are the first label of the domain (`link.qu.acm.org` → `link`); a Node app and its
subdomain merge into one app with both roots.

Selector output also contains every app's environment variables (secrets). Only root, domain and
URI are read from it; nothing else is kept or logged.

`syncApps()` inserts new apps in observe mode and refreshes the discovered facts of known apps
(kind, roots, restart hook) without touching admin settings. If discovery returns almost nothing
(cPanel call failed), the database is left alone.

## Known limits

- A process that starts and exits between two scans is invisible; calibration against cPanel's
  totals corrects the account figures for this.
- Processes of other users (cPanel's own PostgreSQL 9.6, mail, LiteSpeed) are not visible and,
  in CloudLinux, are not counted against the account either.
