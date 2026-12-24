# Backups

Every day at `BACKUP_TIME` (UTC, default 20:30 = 02:00 India time) and whenever someone presses
**Data Management → Backups → Back up now**:

1. **vorzex-backend** writes a structured PDF report of the database (`data/backups/pdf/`): accounts and their
   permissions, servers, services, dependencies, incidents, alerts, root cause analyses, predictions, anomalies,
   settings and the audit trail, with numbered sections, boxed tables and a contents page. No passwords or keys.
2. **vorzex-backup** takes a restorable `pg_dump` (`data/backups/db/*.sql.gz`) and uploads both files to Google
   Drive: `Vorzex Backups/PDF reports` and `Vorzex Backups/Database`.
3. The result appears on the Data Management page; a failed backup raises a critical notification (and an e-mail
   when e-mail is set up).

Local copies are kept `BACKUP_KEEP_DAYS` days (default 14), Drive copies `DRIVE_KEEP_DAYS` (default 60).

## Connect Google Drive (once)

On a computer with a browser:

```sh
rclone authorize drive "eyJzY29wZSI6ImRyaXZlLmZpbGUifQ"   # base64 of {"scope":"drive.file"}
```

Sign in with the Google account that should hold the backups. `drive.file` means Vorzex can only see the files it
creates itself. Then write the config into the backup container (it owns that folder; no sudo needed):

```sh
docker exec -i vorzex-backup sh -c 'umask 077 && cat > /config/rclone.conf' <<'CONF'
[gdrive]
type = drive
scope = drive.file
token = {"access_token":"...","token_type":"Bearer","refresh_token":"...","expiry":"..."}
CONF
docker exec vorzex-backup rclone lsd gdrive:     # check it works
```

## Restore

```sh
docker compose stop vorzex-backend
gunzip -c backups/<name>.sql.gz | docker exec -i vorzex-db psql -U vorzex -d vorzex
docker compose start vorzex-backend
```

## Locked out of the owner account

```sh
docker exec -it vorzex-backend python -m app.cli reset-password <username>
```

Prints a temporary password; it must be changed after signing in.
