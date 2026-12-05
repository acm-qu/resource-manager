# 12. Security

The manager can pause and restart every website on the account, so access is kept narrow.

## Access

| Control | Where |
|---|---|
| One admin password, compared in constant time | `server/auth.js` |
| Session: JWT in an `httpOnly`, `Secure`, `SameSite=Strict` cookie, 12-hour expiry | `server/auth.js` |
| 10 login attempts per IP per 15 minutes (real client IP via `trust proxy`) | `server/auth.js` |
| The server refuses to start without `JWT_SECRET` | `server/auth.js` |
| Every API route except auth requires the session | `server/server.js` |

## Separation of powers

- The **website** can only read/write settings in PostgreSQL and send the governor's fixed
  socket commands (`state`, `live`, `reload`, `resume`, `restart`). It never sends signals.
- The **socket** is a Unix socket with mode 600: only processes of this account can reach it.
- The **governor** never pauses, restarts or trims protected apps (itself, PostgreSQL), its own
  pid or its supervisor.

## Input validation

Modes, priorities and resources are checked against fixed lists; budgets must be positive and at
most the account limit; targets 10–99%; labels 1–80 characters; event filters use bound
parameters. The JSON body limit is 32 KB.

## Secrets

`~/apps/resource-manager/shared/.env` (mode 600): `DATABASE_URL`, `JWT_SECRET`,
`ADMIN_PASSWORD`. Never shown in the dashboard or logs. App discovery reads
`cloudlinux-selector` output, which contains other apps' environment variables; only roots,
domains and URIs are kept.

## Headers

`deploy/htaccess`: HTTPS redirect, no directory listings, `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`. The page sets
`noindex`. All API text is HTML-escaped in the dashboard.
