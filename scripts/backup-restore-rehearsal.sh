#!/usr/bin/env bash
# Backup/restore rehearsal (interim for T-045 until pgBackRest/PITR exists).
#
# Takes a logical backup of DATABASE_URL with pg_dump, restores it into a fresh
# database and checks that the copy is faithful:
#   1. every table has the same row count and content checksum (this includes
#      schema_migrations and audit_event), and every sequence the same position;
#   2. the audit hash chain verifies for every tenant in the restored copy;
#   3. the restored copy still works: a new change is audited and appended to
#      the tenant's existing chain (triggers, functions and sequences restored).
#
# The restore database is dropped afterwards unless KEEP_RESTORE_DB=1.
# Needs pg_dump/pg_restore/psql at least as new as the server, and a role that
# can create databases and owns the source objects.
#
# Usage: DATABASE_URL=postgresql://... scripts/backup-restore-rehearsal.sh
#   RESTORE_DB            name of the scratch database (default impact_erp_restore_rehearsal)
#   RESTORE_DATABASE_URL  its URL (default: DATABASE_URL with the database name replaced)
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must point at the database to back up}"
RESTORE_DB="${RESTORE_DB:-impact_erp_restore_rehearsal}"
if [ -z "${RESTORE_DATABASE_URL:-}" ]; then
  # Replace the first path segment after the authority (the database name), keeping any ?query.
  RESTORE_DATABASE_URL="$(printf '%s' "$DATABASE_URL" | sed -E "s#^([a-z]+://[^/]*)/[^?]*#\\1/${RESTORE_DB}#")"
fi
WORK_DIR="$(mktemp -d)"
DUMP="$WORK_DIR/backup.dump"

cleanup() {
  rm -rf "$WORK_DIR"
  if [ "${KEEP_RESTORE_DB:-0}" != "1" ]; then
    psql "$DATABASE_URL" -qX -c "DROP DATABASE IF EXISTS \"$RESTORE_DB\"" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

step() { printf '\n==> %s\n' "$*"; }
q() { psql "$1" -qXAt -v ON_ERROR_STOP=1 -c "$2"; }

# Row count and content checksum of every table, plus every sequence position.
snapshot() {
  psql "$1" -qXAt -v ON_ERROR_STOP=1 <<'SQL'
SELECT 'table ' || t.table_schema || '.' || t.table_name,
       (xpath('/row/n/text()', q.x))[1]::text,
       (xpath('/row/checksum/text()', q.x))[1]::text
FROM information_schema.tables t
CROSS JOIN LATERAL query_to_xml(
  format('SELECT count(*) AS n, md5(coalesce(string_agg(r::text, E''\n'' ORDER BY r::text), '''')) AS checksum FROM %I.%I r',
         t.table_schema, t.table_name),
  false, true, '') AS q(x)
WHERE t.table_type = 'BASE TABLE' AND t.table_schema NOT IN ('pg_catalog', 'information_schema')
UNION ALL
SELECT 'sequence ' || schemaname || '.' || sequencename, coalesce(last_value::text, 'unused'), ''
FROM pg_sequences
ORDER BY 1;
SQL
}

source_db="$(q "$DATABASE_URL" 'SELECT current_database()')"
step "Backing up $source_db"
pg_dump --format=custom --file="$DUMP" "$DATABASE_URL"
echo "dump: $(du -h "$DUMP" | cut -f1)"

step "Restoring into $RESTORE_DB"
psql "$DATABASE_URL" -qX -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS \"$RESTORE_DB\"" \
  -c "CREATE DATABASE \"$RESTORE_DB\""
pg_restore --exit-on-error --dbname="$RESTORE_DATABASE_URL" "$DUMP"

step "Comparing tables and sequences"
snapshot "$DATABASE_URL" > "$WORK_DIR/source.txt"
snapshot "$RESTORE_DATABASE_URL" > "$WORK_DIR/restored.txt"
if ! diff -u "$WORK_DIR/source.txt" "$WORK_DIR/restored.txt"; then
  echo "FAIL: the restored database differs from the source (see diff above)" >&2
  exit 1
fi
echo "$(grep -c '^table ' "$WORK_DIR/source.txt") tables and $(grep -c '^sequence ' "$WORK_DIR/source.txt") sequences match"
migrations="$(q "$RESTORE_DATABASE_URL" "SELECT count(*) || ' applied, latest ' || max(version) FROM schema_migrations")"
echo "migrations: $migrations"

step "Verifying the audit hash chain"
tenants="$(q "$RESTORE_DATABASE_URL" 'SELECT count(DISTINCT tenant_id) FROM audit_event')"
broken="$(q "$RESTORE_DATABASE_URL" "SELECT string_agg(t.tenant_id::text || ' at ' || v.first_invalid_id::text, ', ')
  FROM (SELECT DISTINCT tenant_id FROM audit_event) t
  CROSS JOIN LATERAL verify_audit_chain(t.tenant_id) v
  WHERE v.first_invalid_id IS NOT NULL")"
if [ -n "$broken" ]; then
  echo "FAIL: audit chain broken for tenant(s): $broken" >&2
  exit 1
fi
events="$(q "$RESTORE_DATABASE_URL" 'SELECT count(*) FROM audit_event')"
echo "$events events across $tenants tenant(s) verify"

step "Checking the restored database still records and chains changes"
tenant="$(q "$RESTORE_DATABASE_URL" 'SELECT tenant_id FROM audit_event ORDER BY seq DESC LIMIT 1')"
if [ -z "$tenant" ]; then
  echo "FAIL: the source has no audit events; seed some data before rehearsing" >&2
  exit 1
fi
last_hash="$(q "$RESTORE_DATABASE_URL" "SELECT encode(row_hash, 'hex') FROM audit_event WHERE tenant_id = '$tenant' ORDER BY seq DESC LIMIT 1")"
q "$RESTORE_DATABASE_URL" "UPDATE tenant SET settings = coalesce(settings, '{}'::jsonb) || '{\"restoreRehearsal\": true}' WHERE id = '$tenant'" >/dev/null
linked="$(q "$RESTORE_DATABASE_URL" "SELECT encode(previous_hash, 'hex') = '$last_hash' AND action = 'tenant.update'
  FROM audit_event WHERE tenant_id = '$tenant' ORDER BY seq DESC LIMIT 1")"
valid="$(q "$RESTORE_DATABASE_URL" "SELECT first_invalid_id IS NULL FROM verify_audit_chain('$tenant')")"
if [ "$linked" != "t" ] || [ "$valid" != "t" ]; then
  echo "FAIL: a change after restore was not appended to the audit chain (linked=$linked valid=$valid)" >&2
  exit 1
fi
echo "new change audited and chained for tenant $tenant"

step "Rehearsal passed"
