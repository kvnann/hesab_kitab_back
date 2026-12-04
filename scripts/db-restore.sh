#!/bin/sh
# Restores the whole database from a dump made by db-backup.sh.
# DESTRUCTIVE: every table is replaced by the dump's contents, for all users.
#
#   docker compose stop api
#   docker compose exec db-backup /scripts/db-restore.sh /backups/hesab_kitab-2026-12-04.dump
#   docker compose start api
set -eu

file="${1:-}"
if [ -z "$file" ] || [ ! -f "$file" ]; then
  echo "usage: db-restore.sh /backups/<name>.dump" >&2
  exit 1
fi

echo "This replaces ALL data in database '$PGDATABASE' with $file."
printf "Type the database name to continue: "
read -r answer
if [ "$answer" != "$PGDATABASE" ]; then
  echo "Cancelled." >&2
  exit 1
fi

pg_restore --clean --if-exists --no-owner --single-transaction --dbname="$PGDATABASE" "$file"
echo "Restored $file into $PGDATABASE."
