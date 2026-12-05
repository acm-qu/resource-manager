#!/usr/bin/env bash
# Deploys the resource manager to the ACM cPanel account.
#   deploy/deploy.sh
#
# Server layout (same pattern as ~/apps/masdar and ~/apps/acm-media):
#   ~/apps/resource-manager/app/start.cjs   registered in Setup Node.js App (Node 24, URL /api)
#   ~/apps/resource-manager/releases/<rel>  one folder per deploy; `current` points at the live one
#   ~/apps/resource-manager/shared/         .env (secrets), state.json, paused.pids, gov.sock, locks/
#   ~/resource-manager.qu.acm.org/          dashboard files served by LiteSpeed
# One-time setup (database, .env, Node app registration) is described in deploy/SETUP.md.
set -euo pipefail

HOST="${DEPLOY_HOST:-quhosting@190.92.158.4}"
SSH=(ssh -i "${DEPLOY_KEY:-$HOME/.ssh/qu_cpanel}" -o IdentitiesOnly=yes -p "${DEPLOY_PORT:-22}")
SRC="$(cd "$(dirname "$0")/.." && pwd)"
REL="$(date +%Y%m%d-%H%M%S)-$(git -C "$SRC" rev-parse --short HEAD)"

echo "→ Uploading release $REL"
"${SSH[@]}" "$HOST" mkdir -p "apps/resource-manager/releases/$REL"
rsync -az --delete -e "${SSH[*]}" --exclude node_modules --exclude .git --exclude .env --exclude package-lock.json \
  "$SRC/" "$HOST:apps/resource-manager/releases/$REL/"

"${SSH[@]}" "$HOST" bash -s "$REL" <<'REMOTE'
set -euo pipefail
REL="$1"; APP="$HOME/apps/resource-manager"; DOC="$HOME/resource-manager.qu.acm.org"
export PATH="/opt/alt/alt-nodejs24/root/usr/bin:$PATH"
cd "$APP/releases/$REL"

echo "→ Installing dependencies"
npm install --omit=dev --no-audit --no-fund --loglevel=error

echo "→ Applying schema"
set -a; . "$APP/shared/.env"; set +a
psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -f scripts/schema.sql

echo "→ Publishing dashboard"
rsync -a --delete --exclude api --exclude .well-known --exclude cgi-bin public/ "$DOC/"
cp deploy/htaccess "$DOC/.htaccess"
# LiteSpeed must be able to read cPanel's api/.htaccess (Node routing); a strict umask during
# setup once made it 700/600, which turned every /api request into a 404.
[ -d "$DOC/api" ] && chmod 755 "$DOC/api" && chmod 644 "$DOC/api/.htaccess"

echo "→ Switching release"
mkdir -p "$APP/app/tmp" "$APP/shared/locks"
cp deploy/start.cjs "$APP/app/start.cjs"
ln -sfn "releases/$REL" "$APP/current"
touch "$APP/app/tmp/restart.txt"

echo "→ Restarting the governor"
# supervise.sh starts it again from the new `current` within ~1 s (and resumes anything paused).
pkill -TERM -f "apps/resource-manager/current/governor/index.js" || true
# Make sure the supervisor is scheduled (cron every minute; flock keeps one copy).
SUP="$APP/current/bin/supervise.sh"
if ! crontab -l 2>/dev/null | grep -qF "$SUP"; then
  # The crontab is shared by every app on the account: never install a version that lost a line.
  BEFORE="$APP/shared/crontab.before-deploy"
  crontab -l > "$BEFORE" 2>/dev/null || : > "$BEFORE"
  { cat "$BEFORE"; echo "# resource-manager: keep the governor running"; echo "* * * * * $SUP >/dev/null 2>&1"; } > "$BEFORE.new"
  crontab "$BEFORE.new"
  if crontab -l | diff -q - "$BEFORE.new" >/dev/null && [ "$(wc -l < "$BEFORE.new")" -eq "$(( $(wc -l < "$BEFORE") + 2 ))" ]; then
    echo "  (added supervisor to crontab; previous crontab saved in shared/crontab.before-deploy)"
  else
    crontab "$BEFORE"
    echo "  ! crontab check failed: restored the previous crontab, supervisor NOT installed" >&2
  fi
  rm -f "$BEFORE.new"
fi
nohup "$SUP" >/dev/null 2>&1 &

echo "→ Pruning old releases (keeping 5)"
ls -1dt "$APP"/releases/*/ | tail -n +6 | xargs -r rm -rf
echo "✓ Deployed $REL"
REMOTE

echo "→ Smoke test"
sleep 3
curl -fsS -o /dev/null -w "  /                %{http_code}\n" https://resource-manager.qu.acm.org/
curl -sS -o /dev/null -w "  /api/auth/me     %{http_code} (401 expected)\n" https://resource-manager.qu.acm.org/api/auth/me
"${SSH[@]}" "$HOST" '/opt/alt/alt-nodejs24/root/usr/bin/node -e "const s=require(process.env.HOME+\"/apps/resource-manager/shared/state.json\");console.log(\"  governor state  \", Math.round((Date.now()-s.ts)/1000)+\"s old,\", Object.keys(s.apps).length, \"apps, pressure\", s.pressure)"' 2>/dev/null \
  || echo "  governor state   not written yet"
