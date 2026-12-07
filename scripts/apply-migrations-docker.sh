#!/usr/bin/env bash
set -euo pipefail

mkdir -p /tmp/impact-up

for file in $(find /tmp/impact-migrations -maxdepth 1 -name '*.sql' -type f | sort); do
  name=$(basename "$file")
  if [[ "$name" < "20261206101600_" ]]; then
    echo "Skipping already applied $name"
    continue
  fi
  echo "Applying $name"
  awk '/^-- DOWN migration/{exit} /^-- DOWN$/{exit} {print}' "$file" > "/tmp/impact-up/$name"
  psql -v ON_ERROR_STOP=1 -U impact -d impact_erp -f "/tmp/impact-up/$name"
done
