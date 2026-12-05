# 9. History, events and near-misses

**Code:** `governor/history.js`, `lib/store.js` (`logEvent`), `governor/index.js` (near-misses)

## Live history

The last 15 minutes of per-second samples (`{ t, account: {r}, apps: {key: {r}} }`) stay in
memory and are served by the socket's `/live` command for the dashboard's sparklines.

## Saved history

| Table | Row | Kept |
|---|---|---|
| `usage_minute` | one per app per minute: `<r>_avg` and `<r>_max` for all six resources; app `_account` holds the account | 30 days |
| `usage_hour` | hourly rollup of minutes (avg of averages, max of peaks) | 1 year |

Each minute is written in **one** batched `INSERT` (~15 rows). Saving every second would make
the manager one of the busiest disk writers on the account it is protecting.

The nightly rollup (03:00) moves minutes older than 30 days into hours, deletes them, deletes
hours older than a year and events older than 90 days.

Volume: ~15 rows/minute ≈ 650k rows over 30 days.

`GET /api/history` buckets the rows for display: 1h by minute, 24h by 5 minutes, 7d by hour,
30d by 4 hours, 1 year by day.

## Events (`events` table)

| Kind | Level | When |
|---|---|---|
| `action` | warn | a soft/hard action engages for an app/resource; a restart; workers stopped |
| `release` | info | the app is back within limits, or a throttle is released |
| `would` | info | an observe-mode app (or the kill switch) would have been acted on: once, when it starts |
| `near_miss` | warn | cPanel shows the account at ≥ 95% of a limit (at most once a minute per resource) |
| `likely_fault` | critical | cPanel shows the account at ≥ 100% of a limit: the moment that triggers an email |
| `config` | info | any setting change from the dashboard, with the actor |
| `governor` | info | the governor started |

Events are written asynchronously; a database hiccup never stops the loop.

## Using them to tune

The Overview and Targets pages show near-misses per resource for the last 7 days. A week of
observe mode with no near-misses for a resource means its target can safely move up.
