#!/usr/bin/env bash
# Starts the built Docker images against a fresh database and checks that each one works: the API is
# ready (database and Redis reached), the worker is healthy, the monitor in its image starts, and the web app serves its sign-in page
# and passes /api calls on to the API. Behind the front proxy (docker/Caddyfile) the API must count
# each caller by its real address, whatever X-Forwarded-For it sends. Everything it starts is removed at the end.
#
# Needs Docker and the built migration runner (npm run build:packages).
# Usage: scripts/check-images.sh <api image> <web image> <worker image>
set -euo pipefail

[ $# -eq 3 ] || { echo "Usage: $0 <api image> <web image> <worker image>" >&2; exit 2; }
API_IMAGE=$1 WEB_IMAGE=$2 WORKER_IMAGE=$3
cd "$(dirname "$0")/.."
RUN="impact-image-check-$$"

cleanup() {
  status=$?
  if [ $status -ne 0 ]; then
    for name in api worker monitor web proxy; do echo "--- $name log"; docker logs --tail 40 "$RUN-$name" 2>&1 || true; done
  fi
  docker rm -fv "$RUN-monitor" "$RUN-proxy" "$RUN-web" "$RUN-worker" "$RUN-api" "$RUN-redis" "$RUN-db" >/dev/null 2>&1 || true
  docker network rm "$RUN" >/dev/null 2>&1 || true
  exit $status
}
trap cleanup EXIT

# Made up for this run; nothing outside it uses them.
random() { node -e 'console.log(require("node:crypto").randomBytes(24).toString("hex"))'; }
DB_PASSWORD=$(random) API_PASSWORD=$(random) JWT=$(random) KEK=$(random)

# until_ok <what> <command...>: tries for a minute.
until_ok() {
  what=$1; shift
  for _ in $(seq 60); do if "$@" >/dev/null 2>&1; then echo "ok: $what"; return; fi; sleep 1; done
  echo "FAILED: $what" >&2; return 1
}
# answers <container> <address> <status>: asked from inside the container.
answers() {
  docker exec "$1" node -e "fetch('$2').then((r) => process.exit(r.status === $3 ? 0 : 1), () => process.exit(1))"
}

docker network create "$RUN" >/dev/null
docker run -d --name "$RUN-db" --network "$RUN" --network-alias db -p 127.0.0.1::5432 \
  -e POSTGRES_DB=impact_erp -e POSTGRES_USER=owner -e POSTGRES_PASSWORD="$DB_PASSWORD" postgres:17 >/dev/null
docker run -d --name "$RUN-redis" --network "$RUN" --network-alias redis redis:7-alpine >/dev/null
# Over TCP: the image's first, temporary server listens on its socket only.
until_ok 'database' docker exec "$RUN-db" pg_isready -h 127.0.0.1 -U owner -d impact_erp

PORT=$(docker port "$RUN-db" 5432/tcp | head -1 | sed 's/.*://')
DATABASE_URL="postgresql://owner:$DB_PASSWORD@127.0.0.1:$PORT/impact_erp" node packages/db/dist/migrate.js up >/dev/null
docker exec -i "$RUN-db" psql -q -U owner -d impact_erp -v ON_ERROR_STOP=1 -v api_password="$API_PASSWORD" < scripts/create-api-db-role.sql >/dev/null
echo 'ok: migrations'

settings=(
  -e DATABASE_URL="postgresql://owner:$DB_PASSWORD@db:5432/impact_erp"
  -e DATABASE_APP_URL="postgresql://impact_api:$API_PASSWORD@db:5432/impact_erp"
  -e REDIS_URL=redis://redis:6379 -e JWT_SECRET="$JWT" -e ENCRYPTION_KEK="$KEK"
)
docker run -d --name "$RUN-api" --network "$RUN" --network-alias api --network-alias app --security-opt seccomp=docker/seccomp-chromium.json \
  "${settings[@]}" -e TRUST_PROXY=1 "$API_IMAGE" >/dev/null
docker run -d --name "$RUN-worker" --network "$RUN" "${settings[@]}" "$WORKER_IMAGE" >/dev/null
# In the API's network, so the image's built-in API address works whether it is localhost:3001 or api:3001.
docker run -d --name "$RUN-web" --network "container:$RUN-api" "$WEB_IMAGE" >/dev/null
# "api" and "app" are both the API's network, which the web app shares. Piped in rather than mounted,
# which needs no path translation on Windows.
docker run -d -i --name "$RUN-proxy" --network "$RUN" --network-alias proxy -e SITE_ADDRESS=http://proxy \
  caddy:2-alpine sh -c 'until [ -s /tmp/Caddyfile ]; do sleep 0.2; done; exec caddy run --adapter caddyfile --config /tmp/Caddyfile' >/dev/null
docker exec -i "$RUN-proxy" sh -c 'cat > /tmp/new && mv /tmp/new /tmp/Caddyfile' < docker/Caddyfile

until_ok 'API is ready' answers "$RUN-api" http://127.0.0.1:3001/health/ready 200
until_ok 'API can keep attached files' docker exec "$RUN-api" sh -c 'touch storage/attachments/.check && rm storage/attachments/.check'
until_ok 'worker is healthy' answers "$RUN-worker" http://127.0.0.1:3002/health 200
# Without settings it only writes that it cannot send email, and keeps watching.
docker run -d --name "$RUN-monitor" --network "$RUN" "$WORKER_IMAGE" node --use-system-ca apps/api/dist/monitor.js >/dev/null
until_ok 'monitor starts' sh -c "docker logs $RUN-monitor 2>&1 | grep -q Watching"
until_ok 'web app serves the sign-in page' answers "$RUN-web" http://127.0.0.1:3000/sign-in 200
until_ok 'web app reaches the API' answers "$RUN-web" http://127.0.0.1:3000/api/v1/me 401
until_ok 'proxy serves the sign-in page' answers "$RUN-worker" http://proxy/sign-in 200
until_ok 'proxy reaches the API' answers "$RUN-worker" http://proxy/api/v1/me 401

# left <container> <X-Forwarded-For>: what is left of the sign-in allowance after one more request from there.
left() {
  docker exec "$1" node -e "fetch('http://proxy/api/v1/me', { headers: { 'x-forwarded-for': '$2' } }).then((r) => console.log(r.headers.get('x-ratelimit-remaining')))"
}
worker_first=$(left "$RUN-worker" 198.51.100.1)
worker_second=$(left "$RUN-worker" 198.51.100.2)
other=$(left "$RUN-api" 198.51.100.1)
[ "$worker_second" -eq $((worker_first - 1)) ] || { echo "FAILED: a made-up X-Forwarded-For got its own allowance ($worker_first, then $worker_second)" >&2; exit 1; }
[ "$other" -gt "$worker_second" ] || { echo "FAILED: two callers share one allowance ($worker_second and $other left)" >&2; exit 1; }
echo 'ok: behind the proxy each address has its own allowance, and cannot make one up'
