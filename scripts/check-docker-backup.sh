#!/usr/bin/env bash
# Checks docker/backup.sh and docker/restore.sh as the Docker setup runs them: backs up a small database
# and a folder of files, restores both onto a second, empty server and compares. Also that a damaged
# backup, a database with data in it and a failed backup are refused. Needs only Docker; everything it
# starts is removed at the end.
set -euo pipefail
cd "$(dirname "$0")/.."
RUN="impact-backup-check-$$"
IMAGE=postgres:17-alpine

cleanup() {
  status=$?
  docker rm -fv "$RUN-old" "$RUN-new" >/dev/null 2>&1 || true
  docker volume rm "$RUN-files" "$RUN-newfiles" "$RUN-backups" "$RUN-state" >/dev/null 2>&1 || true
  docker network rm "$RUN" >/dev/null 2>&1 || true
  exit $status
}
trap cleanup EXIT
fail() { echo "FAILED: $*" >&2; exit 1; }

# The scripts go in through standard input: a mounted path needs translating on Windows.
# tool <server> <files volume> <script> <arguments...>
tool() {
  local server=$1 files=$2 script=$3; shift 3
  tr -d '\r' < "docker/$script" | docker run --rm -i --network "$RUN" -e PGHOST="$RUN-$server" -e PGUSER=impact_erp -e PGDATABASE=impact_erp \
    -e PGPASSWORD=check ${EXTRA:-} -v "$RUN-$files:/attachments" -v "$RUN-backups:/backups" -v "$RUN-state:/state" "$IMAGE" sh -s -- "$@"
}
sql() { docker exec -i "$RUN-$1" psql -qXAt -U impact_erp -d impact_erp -v ON_ERROR_STOP=1 -c "$2"; }
in_volumes() { docker run --rm -v "$RUN-files:/files" -v "$RUN-newfiles:/newfiles" -v "$RUN-backups:/backups" -v "$RUN-state:/state" "$IMAGE" sh -c "$1"; }

docker network create "$RUN" >/dev/null
for server in old new; do
  docker run -d --name "$RUN-$server" --network "$RUN" -e POSTGRES_DB=impact_erp -e POSTGRES_USER=impact_erp -e POSTGRES_PASSWORD=check "$IMAGE" >/dev/null
done
for server in old new; do
  for _ in $(seq 60); do docker exec "$RUN-$server" pg_isready -q -h 127.0.0.1 -U impact_erp && break; sleep 1; done
done

# A role with rights on a table: a restore onto a new server fails if the role is not brought along.
sql old "CREATE ROLE app_role; CREATE TABLE note (id int PRIMARY KEY, body text); GRANT SELECT ON note TO app_role;
         INSERT INTO note SELECT i, 'ملاحظة ' || i FROM generate_series(1, 1000) i"
in_volumes 'mkdir -p /files/a && echo invoice > /files/a/one.pdf && head -c 300000 /dev/urandom > /files/two.bin && chown -R 1001:1001 /files'

tool old files backup.sh now
name=$(in_volumes 'ls /backups')
[[ $name =~ ^impact-erp-[0-9]{8}-[0-9]{6}$ ]] || fail "expected one finished backup, found: $name"
in_volumes 'test $(($(date +%s) - $(cat /state/last-success))) -lt 60' || fail 'the time of the backup was not recorded'
echo 'ok: backup made'

if tool old newfiles restore.sh "$name" >/dev/null 2>&1; then fail 'it restored over a database with data'; fi
echo 'ok: a database with data in it is left alone'

in_volumes "cp -r /backups/$name /backups/impact-erp-20200101-000000 && echo x >> /backups/impact-erp-20200101-000000/database.dump"
if tool new newfiles restore.sh impact-erp-20200101-000000 >/dev/null 2>&1; then fail 'it restored a damaged backup'; fi
echo 'ok: a damaged backup is refused'

tool new newfiles restore.sh "$name"
content="SELECT count(*), md5(string_agg(id || body, ',' ORDER BY id)), has_table_privilege('app_role', 'note', 'SELECT') FROM note"
[ "$(sql old "$content")" = "$(sql new "$content")" ] || fail 'the restored database differs'
in_volumes 'diff -r /files /newfiles && [ "$(stat -c %u /newfiles/a/one.pdf /newfiles | sort -u)" = 1001 ]' || fail 'the restored files differ'
echo 'ok: database, rights and files restored on an empty server'

# A backup that cannot be made: nothing half-done stays, the old ones are kept and the time does not move.
before=$(in_volumes 'ls /backups; cat /state/last-success')
if EXTRA='-e PGPASSWORD=wrong' tool old files backup.sh now >/dev/null 2>&1; then fail 'a failed backup was reported as made'; fi
[ "$(in_volumes 'ls /backups; cat /state/last-success')" = "$before" ] || fail 'a failed backup changed the backup folder'
echo 'ok: a failed backup leaves the others alone'

sleep 1
tool old files backup.sh now
[ "$(in_volumes "ls -d /backups/impact-erp-20200101-000000 /backups/$name 2>/dev/null")" = "/backups/$name" ] || fail 'old backups are not removed, or recent ones are'
echo 'ok: only backups past their time are removed'
