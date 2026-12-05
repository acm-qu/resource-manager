# 11. Dashboard

**Code:** `public/index.html`, `public/app.js`, `public/styles.css`

No framework and no build step: one ES module served as a static file by LiteSpeed. Follows the
device's light/dark setting and works at phone width.

## Routes (URL hash)

| Hash | Page |
|---|---|
| `#/overview` (default) | account gauges and active apps |
| `#/apps` | every app |
| `#/app/<key>` | one app's settings, charts, processes and events |
| `#/targets` | target sliders |
| `#/events` | event timeline |

## Shared chrome

- **Sign-in** screen; any 401 from the API returns to it.
- **Top bar**: governor health dot, pressure chip, kill switch (confirm step), sign out.
- **Banner** when the governor is down, the kill switch is on, or apps are being throttled.

## Pages

**Overview**: six gauges, each with usage, the provider's limit, a marker at the target, a colour
when ≥ 90% of the target or over it, a 15-minute sparkline with the target line, and last week's
near-misses. Below, the apps that are running or not in observe mode.

**Apps**: all apps; chips for mode/protected, bulk priority and "throttled N%"; live usage of
every resource against its budget, over-budget values in red. Click a row for details.

**App detail**:
- settings: label, mode, priority, protected (mode and protected are locked for the manager itself);
- budgets typed in friendly units, converted to base units on save:

  | Resource | Typed as | Stored as |
  |---|---|---|
  | cpu | cores | × 100 |
  | mem | MB | × 1,048,576 |
  | io | MB/s | × 1,048,576 |
  | iops | per second | as is |
  | procs | threads | as is |
  | ep | requests | as is |

  An empty field means no cap; the current value is shown under each field.
- **Resume now** and **Restart app** (with a confirm step; disabled without a restart hook);
- 15-minute live charts with the budget line, history charts (1h → 1 year);
- process list (pid, name, state with *paused* marked, CPU, memory, disk writes, idle time);
- the app's last 30 events.

**Targets**: a slider per resource (50–99%) showing the absolute value it means and last week's
near-misses.

**Events**: filter by kind, 100 at a time with "Load older".

## Refresh

`/api/status` every 2 s and `/api/live` every 6 s, only while the tab is visible. All values
from the API are HTML-escaped before rendering.

## Caching

`deploy/htaccess` makes HTML, JS and CSS revalidate on every load, so a deploy reaches browsers
immediately (LiteSpeed answers unchanged files with a cheap 304).
