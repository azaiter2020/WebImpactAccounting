#!/bin/sh
# Puts back a backup made by backup.sh (the "restore" service in docker-compose.yml):
#
#   docker compose -f docker/docker-compose.yml run --rm restore            lists the backups
#   docker compose -f docker/docker-compose.yml run --rm restore <backup>   restores one
#
# Only into an empty database and an empty attachments folder: it never overwrites anything.
# docs/SERVER_SETUP.md has the steps around it.
set -eu

BACKUPS=${BACKUPS:-/backups}
FILES=${FILES:-/attachments}

if [ $# -ne 1 ]; then
  echo "Backups, oldest first:"
  for folder in "$BACKUPS"/impact-erp-????????-??????; do [ -d "$folder" ] && echo "  $(basename "$folder")"; done
  exit 0
fi

name=$(basename "$1")
folder="$BACKUPS/$name"
case $name in *.partial) echo "$name was never finished; choose another" >&2; exit 1;; esac
[ -d "$folder" ] || { echo "No backup $name in the backup folder" >&2; exit 1; }

echo "Checking $name"
(cd "$folder" && sha256sum -c SHA256SUMS) || { echo "The backup is damaged; nothing was restored" >&2; exit 1; }

tables=$(psql -qXAt -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")
[ "$tables" -eq 0 ] || { echo "The database $PGDATABASE already has $tables tables; nothing was restored" >&2; exit 1; }
[ -z "$(ls -A "$FILES")" ] || { echo "The attachments folder is not empty; nothing was restored" >&2; exit 1; }

echo "Restoring the database"
# Roles that are there already (the owner) are reported as errors: expected, and left out.
psql -qX -f "$folder/roles.sql" 2>&1 | grep -v 'already exists' || true
# All or nothing: a failure leaves the database empty.
pg_restore --exit-on-error --single-transaction --dbname="$PGDATABASE" "$folder/database.dump"
echo "Restoring the attached files"
tar -xzf "$folder/attachments.tar.gz" -C "$FILES"
echo "Restored $name. The API's database role has no password yet: run scripts/create-api-db-role.sql, then start the rest."
