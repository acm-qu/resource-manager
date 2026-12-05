# One-time server setup

Done once on the `quhosting` cPanel account before the first `deploy/deploy.sh`.

1. **Subdomain:** `resource-manager.qu.acm.org` (cPanel → Domains), with AutoSSL.
2. **Database** (cPanel → PostgreSQL Databases, or `uapi`):
   - database `quhosting_resman`
   - user `quhosting_resman_app` with all privileges on it
3. **Secrets** in `~/apps/resource-manager/shared/.env` (mode 600):
   ```
   NODE_ENV=production
   DATABASE_URL=postgresql://quhosting_resman_app:<password>@localhost/quhosting_resman
   JWT_SECRET=<64 random hex chars>
   ADMIN_PASSWORD=<random>
   ```
4. **Node app** (cPanel → Setup Node.js App, or `cloudlinux-selector create`):
   Node 24, application root `apps/resource-manager/app`, URL
   `resource-manager.qu.acm.org/api`, startup file `start.cjs`, mode production.
5. Run `deploy/deploy.sh`. It installs the supervisor cron entry
   (`* * * * * ~/apps/resource-manager/current/bin/supervise.sh`) if missing.

## Hooking other apps in

- **Cron jobs:** prefix the command with `~/apps/resource-manager/current/bin/rm-run <app-key>`.
- **Bulk disk writers (Node):** vendor `lib/rm-client.js` and call `await take('<app-key>', bytes)`
  before each large write (Masdar does this for upload chunks).

## Undo everything

Turn on the kill switch in the dashboard (resumes everything immediately), remove the
supervisor line from the crontab, then `pkill -f apps/resource-manager/current/governor`.
