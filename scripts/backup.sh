#!/usr/bin/env bash
# Logical backup of the OWNIT database. Use in addition to your host's automated snapshots.
# Usage: DATABASE_URL=... ./scripts/backup.sh [output-dir]
# Journal content is encrypted in the dump; you also need DATA_ENCRYPTION_KEY to restore readable journals.
set -euo pipefail
out="${1:-./backups}"; mkdir -p "$out"
file="$out/ownit-$(date -u +%Y%m%dT%H%M%SZ).dump"
pg_dump --format=custom --no-owner "$DATABASE_URL" > "$file"
echo "wrote $file"
# Restore (into an EMPTY database only): pg_restore --no-owner -d "$TARGET_DATABASE_URL" "$file"
