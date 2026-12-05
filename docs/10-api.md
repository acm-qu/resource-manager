# 10. Governor socket and API

**Code:** `governor/socket.js`, `server/server.js`, `server/routes.js`, `server/governor.js`

## Governor socket

HTTP over the Unix socket `~/apps/resource-manager/shared/gov.sock` (mode 600, readable only by
the account). Fixed command set; the website never signals processes itself.

| Command | Returns |
|---|---|
| `GET /state` | the state snapshot plus `processes: {app: [{pid, name, state, cpu, mem, io, idleSeconds}]}` |
| `GET /live?app=<key>` | last 15 minutes of per-second samples (account if no app) |
| `POST /reload` | re-reads settings; releases everything if the kill switch is on |
| `POST /resume?app=<key>` | clears the app's throttle and resumes its processes |
| `POST /restart?app=<key>` | graceful restart through `tmp/restart.txt` |

## Website API

Mounted at `https://resource-manager.qu.acm.org/api`. JSON in and out. Everything except the
auth endpoints requires the admin session cookie (401 otherwise).

### Auth

| Method | Path | Body | Result |
|---|---|---|---|
| POST | `/auth/login` | `{ password }` | sets `rm_session` (12 h); 401 wrong password; 429 after 10 tries per 15 min |
| POST | `/auth/logout` | — | clears the cookie |
| GET | `/auth/me` | — | 200 if signed in |

### Live

| Method | Path | Result |
|---|---|---|
| GET | `/status` | `{ governor: 'up', ...state, processes }`, or `{ governor: 'down', targets, killSwitch, ... }` from the database |
| GET | `/live?app=` | per-second samples |
| GET | `/history?app=&range=1h\|24h\|7d\|30d\|365d` | `[{ t, cpu_avg, cpu_max, ... }]` (account if no app) |

### Settings

| Method | Path | Body | Rules |
|---|---|---|---|
| GET | `/apps` | — | every app with mode, priority, protected, budgets |
| PUT | `/apps/:key` | any of `label`, `mode`, `priority`, `protected`, `budgets: { r: number \| null }` | label 1–80 chars; mode/priority from fixed lists; budgets positive and ≤ the account limit, `null` removes; `resource-manager` can't be unprotected |
| POST | `/apps/:key/resume` | — | via socket |
| POST | `/apps/:key/restart` | — | via socket |
| GET | `/targets` | — | `{ r: pct }` |
| PUT | `/targets` | `{ r: pct }` | 10–99 |
| POST | `/kill-switch` | `{ on: boolean }` | — |

Every change writes a `config` event with actor `admin` and asks the governor to reload.

### Events

| Method | Path | Result |
|---|---|---|
| GET | `/events?app=&kind=&before=<id>&limit=` | newest first, up to 500 |
| GET | `/near-misses` | `[{ resource, count, last }]` for the last 7 days |

### Errors

`400` validation (message says what to fix), `401` not signed in, `404` unknown app,
`429` too many logins, `500` with the error message.
