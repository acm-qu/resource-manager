#!/usr/bin/env bash
# Keeps the governor running and guarantees no process is ever left paused.
# cPanel cron starts this every minute; flock -n makes every start after the first a no-op.
#
#   * * * * * ~/apps/resource-manager/current/bin/supervise.sh
#
# If the governor exits for any reason (crash, deploy, kill), every pid it may have paused
# (listed in shared/paused.pids before the first pause) is resumed within about a second.
set -uo pipefail

APP="$HOME/apps/resource-manager"
SHARED="$APP/shared"
NODE="${RM_NODE:-/opt/alt/alt-nodejs24/root/usr/bin/node}"
LOG="$HOME/logs/resource-manager-governor.log"
mkdir -p "$HOME/logs"

exec 9>"$SHARED/supervise.lock"
flock -n 9 || exit 0

resume_paused() {
  if [ -s "$SHARED/paused.pids" ]; then
    xargs -r kill -CONT < "$SHARED/paused.pids" 2>/dev/null
    : > "$SHARED/paused.pids"
  fi
}

resume_paused
while true; do
  # `current` is re-resolved on every start, so a deploy only needs to stop the governor.
  "$NODE" --env-file="$SHARED/.env" "$APP/current/governor/index.js" >> "$LOG" 2>&1
  code=$?
  resume_paused
  echo "$(date -Is) governor exited ($code), restarting" >> "$LOG"
  sleep 1
  # Keep the log from growing without bound (~5 MB).
  if [ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt 5000000 ]; then tail -c 1000000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"; fi
done
