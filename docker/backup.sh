#!/bin/sh
# Backs up the database and the attached files (the "backup" service in docker-compose.yml).
#
#   backup.sh loop   every day at BACKUP_TIME; at once if a backup was missed or none was ever made
#   backup.sh now    one backup, then stop
#
# Each backup is a folder /backups/impact-erp-<date>-<time>:
#   database.dump       the whole database (pg_dump, custom format)
#   roles.sql           the database roles, without their passwords
#   attachments.tar.gz  the attached files
#   SHA256SUMS          checksums of the three
# It has the suffix .partial until everything is written and can be read back, so a folder without
# the suffix is always whole. Backups older than BACKUP_KEEP_DAYS are removed, and only after a new one
# succeeded. restore.sh puts one back. ENCRYPTION_KEK is not in it: keep a copy of docker/.env elsewhere.
#
# The time of the last good backup goes to /state/last-success, which the monitor reads.
set -eu
umask 077

BACKUPS=${BACKUPS:-/backups}
STATE=${STATE:-/state}
FILES=${FILES:-/attachments}
BACKUP_TIME=${BACKUP_TIME:-02:00}
BACKUP_KEEP_DAYS=${BACKUP_KEEP_DAYS:-30}
RETRY_SECONDS=900

say() { echo "$(date '+%F %T') $*"; }

date -d "2026-01-01 $BACKUP_TIME" +%s >/dev/null 2>&1 || { echo "BACKUP_TIME must be a time such as 02:00, not '$BACKUP_TIME'" >&2; exit 2; }
case $BACKUP_KEEP_DAYS in ''|*[!0-9]*|0) echo "BACKUP_KEEP_DAYS must be a number of days, 1 or more, not '$BACKUP_KEEP_DAYS'" >&2; exit 2;; esac

# Run as "if back_up", where set -e has no effect: each step says itself what a failure does.
back_up() {
  name="impact-erp-$(date +%Y%m%d-%H%M%S)"
  work="$BACKUPS/$name.partial"
  rm -rf "$BACKUPS"/impact-erp-*.partial
  mkdir "$work" || return 1
  # The database first: a file attached meanwhile is then an extra file, not a missing one.
  pg_dump --format=custom --file="$work/database.dump" || return 1
  pg_dumpall --roles-only --no-role-passwords --file="$work/roles.sql" || return 1
  tar -czf "$work/attachments.tar.gz" -C "$FILES" . || return 1
  # Read both back to the end: a full disk or a bad write shows here, not on the day they are needed.
  pg_restore --file=/dev/null "$work/database.dump" || return 1
  tar -tzf "$work/attachments.tar.gz" >/dev/null || return 1
  (cd "$work" && sha256sum database.dump roles.sql attachments.tar.gz > SHA256SUMS) || return 1
  sync
  mv "$work" "$BACKUPS/$name" || return 1
  date +%s > "$STATE/last-success.new" && chmod 644 "$STATE/last-success.new" && mv "$STATE/last-success.new" "$STATE/last-success" || return 1
  say "backup $name made ($(du -sh "$BACKUPS/$name" | cut -f1))"
}

remove_old() {
  oldest="impact-erp-$(date -d "@$(($(date +%s) - BACKUP_KEEP_DAYS * 86400))" +%Y%m%d-%H%M%S)"
  for folder in "$BACKUPS"/impact-erp-????????-??????; do
    [ -d "$folder" ] || continue
    if [ "$(basename "$folder")" \< "$oldest" ]; then rm -rf "$folder" && say "removed $(basename "$folder") (older than $BACKUP_KEEP_DAYS days)"; fi
  done
}

# Is there no backup since the last time one was due?
due() {
  now=$(date +%s)
  slot=$(date -d "$(date +%F) $BACKUP_TIME" +%s)
  [ "$now" -ge "$slot" ] || slot=$((slot - 86400))
  last=$(cat "$STATE/last-success" 2>/dev/null || echo 0)
  case $last in ''|*[!0-9]*) last=0;; esac
  [ "$last" -lt "$slot" ]
}

run() {
  if back_up; then remove_old; return 0; fi
  rm -rf "$BACKUPS"/impact-erp-*.partial
  say "BACKUP FAILED: see the message above" >&2
  return 1
}

case ${1:-loop} in
  now) run ;;
  loop)
    say "backups every day at $BACKUP_TIME ($(date +%Z)), kept $BACKUP_KEEP_DAYS days"
    while :; do
      if due; then run || { sleep $RETRY_SECONDS; continue; }; fi
      sleep 60
    done ;;
  *) echo "Usage: $0 [loop|now]" >&2; exit 2 ;;
esac
