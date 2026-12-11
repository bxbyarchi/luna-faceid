#!/bin/sh
# Dumps the database every night at BACKUP_HOUR (server time, UTC in the container) and keeps KEEP_DAYS days.
# One-off copy now: docker compose run --rm -e RUN_ONCE=1 backup
set -eu
run() {
  ts=$(date +%Y-%m-%d_%H%M)
  pg_dump -Fc -f "/backups/faceid-$ts.dump.part" && mv "/backups/faceid-$ts.dump.part" "/backups/faceid-$ts.dump"
  find /backups -name 'faceid-*.dump' -mtime +"${KEEP_DAYS:-14}" -delete
  echo "[backup] done $ts"
}
if [ "${RUN_ONCE:-}" = "1" ]; then run; exit 0; fi
run
while true; do
  sleep 3600
  [ "$(date +%H)" = "$(printf '%02d' "${BACKUP_HOUR:-4}")" ] && run || true
done
