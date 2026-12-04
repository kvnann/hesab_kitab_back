#!/bin/sh
# Nightly pg_dump for the docker-compose stack (the db-backup service).
# Keeps one compressed dump per day in /backups and deletes dumps older than
# BACKUP_KEEP_DAYS. Run "db-backup.sh once" for an immediate dump.
set -eu

BACKUP_DIR=/backups
BACKUP_HOUR="${BACKUP_HOUR:-3}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

dump() {
  file="$BACKUP_DIR/${PGDATABASE}-$(date +%F).dump"
  pg_dump --format=custom --file="$file.partial"
  mv "$file.partial" "$file"
  find "$BACKUP_DIR" -name "${PGDATABASE}-*.dump" -mtime +"$BACKUP_KEEP_DAYS" -delete
  echo "$(date '+%F %T') backup written: $file"
}

mkdir -p "$BACKUP_DIR"

if [ "${1:-}" = "once" ]; then
  dump
  exit 0
fi

until pg_isready --quiet; do sleep 5; done
echo "db-backup: daily dump after ${BACKUP_HOUR}:00 ($TZ), keeping ${BACKUP_KEEP_DAYS} days"

while true; do
  today="$BACKUP_DIR/${PGDATABASE}-$(date +%F).dump"
  if [ ! -f "$today" ] && [ "$(date +%H)" -ge "$BACKUP_HOUR" ]; then
    dump || echo "$(date '+%F %T') backup FAILED" >&2
  fi
  sleep 600
done
