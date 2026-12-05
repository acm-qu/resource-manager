# 3. Settings model: targets, budgets, modes, priority

**Code:** `scripts/schema.sql`, `lib/store.js`, `lib/resources.js`, `server/routes.js` (validation)

## Targets

One per resource, as a percentage of the account limit. The governor keeps the account under
these lines. Defaults (`lib/resources.js`, seeded by `schema.sql`):

| Resource | Target | Why that margin |
|---|---|---|
| io | 90% | bulk writes are paced smoothly, so spikes are small |
| iops | 85% | small-file bursts are hard to predict |
| cpu | 85% | pausing reacts fast, but page loads spike |
| mem | 75% | memory can only be won back by restarting an app, which is slow |
| procs | 80% | worker counts jump in one burst of visitors |
| ep | 80% | concurrent requests jump in one burst of visitors |

Editable between 10% and 99% (`PUT /api/targets`).

## Per-app settings (`apps` table)

| Column | Values | Meaning |
|---|---|---|
| `mode` | `observe` (default), `soft`, `hard` | what the governor may do to this app |
| `priority` | `interactive` (default), `bulk` | bulk apps give way first when the account is over a target |
| `protected` | bool | never paused, restarted or trimmed; `resource-manager` and `postgres` are protected and the manager can't be unprotected |
| `label` | text | display name |
| `kind`, `roots`, `restart_root` | discovered | see [01](01-collector-and-attribution.md) |

## Budgets (`budgets` table)

Optional cap per app per resource, in base units. No row = no cap. Validation: a positive
number, at most the account limit; `null` removes the cap. Budgets may add up to more than a
target (apps rarely peak together).

## What each mode does with a budget

| Mode | Over its budget, or chosen to give way while the account is over target |
|---|---|
| observe | an event "would hold to X" when it starts; nothing else |
| soft | lower CPU priority (`renice +10`) / idle disk priority (`ionice -c3`); warn on memory and processes |
| hard | throttle (CPU, disk, IOPS), restart (memory), stop idle workers (processes) |

Entry processes are measured but never enforced: CloudLinux only reports them for the account.

## Kill switch (`settings.kill_switch`)

`on` turns every action into "would" and resumes every paused process immediately, without
changing each app's stored mode.

## Who reads and writes

The website writes settings and then asks the governor to reload over its socket. The governor
also reloads every 5 minutes during discovery, so a missed reload is never permanent.
