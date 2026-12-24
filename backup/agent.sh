#!/bin/sh
# Waits for backup requests written by the Vorzex backend (BACKUP_DIR/queue/<stem>.request), then:
#   1. pg_dump -> db/<stem>.sql.gz
#   2. uploads pdf/<stem>.pdf and db/<stem>.sql.gz to Google Drive (if rclone is configured)
#   3. records the result in status.json (the backend shows it and alerts on failure)
set -u
set -o pipefail
B=${BACKUP_DIR:-/backups}
REMOTE=${DRIVE_REMOTE:-gdrive}
FOLDER=${DRIVE_FOLDER:-Vorzex Backups}
DRIVE_KEEP_DAYS=${DRIVE_KEEP_DAYS:-60}
LOCAL_KEEP_DAYS=${LOCAL_KEEP_DAYS:-14}
mkdir -p "$B/queue" "$B/db" "$B/pdf"

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
drive_ok() { [ -s "$RCLONE_CONFIG" ] && grep -q "^\[$REMOTE\]" "$RCLONE_CONFIG"; }

heartbeat() {
  if drive_ok; then d=true; else d=false; fi
  jq -n --arg ts "$(now)" --argjson d "$d" --arg f "$FOLDER" '{ts:$ts, drive_configured:$d, drive_folder:$f}' \
    > "$B/heartbeat.json.part" && mv "$B/heartbeat.json.part" "$B/heartbeat.json"
}

record() { # stem ok drive error started db_bytes
  entry=$(jq -n --arg stem "$1" --argjson ok "$2" --arg drive "$3" --arg error "$4" --arg started "$5" \
    --arg finished "$(now)" --argjson bytes "${6:-0}" \
    '{stem:$stem, ok:$ok, drive:$drive, error:$error, started:$started, finished:$finished, db_bytes:$bytes}')
  old='{"history":[]}'; [ -s "$B/status.json" ] && old=$(cat "$B/status.json")
  echo "$old" | jq --argjson e "$entry" '{history: ([$e] + (.history // []))[:50]}' > "$B/status.json.part" \
    && mv "$B/status.json.part" "$B/status.json"
}

run() {
  stem=$1; started=$(now); err=""; drive="not_configured"
  echo "$(now) backup $stem: dumping database"
  if pg_dump --no-owner --no-privileges --clean --if-exists | gzip -6 > "$B/db/$stem.sql.gz.part" \
     && [ -s "$B/db/$stem.sql.gz.part" ]; then
    mv "$B/db/$stem.sql.gz.part" "$B/db/$stem.sql.gz"
  else
    rm -f "$B/db/$stem.sql.gz.part"
    record "$stem" false "skipped" "pg_dump failed - see the vorzex-backup container log" "$started" 0
    return
  fi
  bytes=$(stat -c %s "$B/db/$stem.sql.gz")
  if drive_ok; then
    drive="uploaded"
    if [ -f "$B/pdf/$stem.pdf" ]; then
      rclone copyto "$B/pdf/$stem.pdf" "$REMOTE:$FOLDER/PDF reports/$stem.pdf" --retries 3 -q || { drive="failed"; err="PDF upload to Google Drive failed"; }
    fi
    rclone copyto "$B/db/$stem.sql.gz" "$REMOTE:$FOLDER/Database/$stem.sql.gz" --retries 3 -q \
      || { drive="failed"; err="Database upload to Google Drive failed"; }
    if [ "$drive" = "uploaded" ]; then
      rclone delete "$REMOTE:$FOLDER" --min-age "${DRIVE_KEEP_DAYS}d" -q || true
    fi
  fi
  find "$B/db" -name 'vorzex-*.sql.gz' -mtime +"$LOCAL_KEEP_DAYS" -delete 2>/dev/null
  record "$stem" true "$drive" "$err" "$started" "$bytes"
  echo "$(now) backup $stem: done (drive: $drive)"
}

echo "$(now) vorzex-backup agent started (drive configured: $(drive_ok && echo yes || echo no))"
while true; do
  heartbeat
  for req in "$B"/queue/*.request; do
    [ -e "$req" ] || continue
    stem=$(basename "$req" .request)
    rm -f "$req"
    case "$stem" in vorzex-[0-9]*) run "$stem" ;; *) echo "ignoring $stem" ;; esac
  done
  sleep 15
done
