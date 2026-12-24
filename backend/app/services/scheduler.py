"""Background scheduler. Interval changes take effect without restarting: the routine job runs
every minute and checks per-server due-ness against the persisted interval."""
import logging

from apscheduler.schedulers.background import BackgroundScheduler

from ..core.config import get_settings
from ..core.db import SessionLocal
from . import backup, discovery, monitor, retention

log = logging.getLogger("vorzex.scheduler")
_scheduler: BackgroundScheduler | None = None


def _cleanup():
    db = SessionLocal()
    try:
        res = retention.run_cleanup(db)
        monitor._mark("cleanup", True, str(res))
    except Exception as exc:  # noqa: BLE001
        log.exception("cleanup failed")
        monitor._mark("cleanup", False, str(exc))
    finally:
        db.close()


def _job(name: str, fn):
    db = SessionLocal()
    try:
        res = fn(db)
        monitor._mark(name, True, str(res)[:300])
    except Exception as exc:  # noqa: BLE001
        log.exception("%s failed", name)
        monitor._mark(name, False, str(exc)[:300])
        if name == "backup":
            try:
                from . import notifier
                notifier.notify(db, "critical", "Daily backup could not be prepared", str(exc)[:500], link="/data")
                db.commit()
            except Exception:  # noqa: BLE001
                log.exception("could not report backup failure")
    finally:
        db.close()


def start() -> None:
    global _scheduler
    s = get_settings()
    if not s.scheduler_enabled or _scheduler:
        return
    _scheduler = BackgroundScheduler(timezone="UTC", job_defaults={"coalesce": True, "max_instances": 1,
                                                                   "misfire_grace_time": 30})
    _scheduler.add_job(monitor.health_loop, "interval", seconds=s.health_check_seconds, id="health",
                       next_run_time=None)
    _scheduler.add_job(monitor.collector_loop, "interval", seconds=60, id="collector")
    _scheduler.add_job(_cleanup, "cron", hour=3, minute=17, id="cleanup")
    try:
        hh, mm = (int(x) for x in s.backup_time.split(":"))
    except ValueError:
        hh, mm = 20, 30
    _scheduler.add_job(_job, "cron", hour=hh, minute=mm, id="backup", args=["backup", backup.run],
                       misfire_grace_time=3600)
    _scheduler.add_job(_job, "interval", minutes=2, id="backup-results", args=["backup-results", backup.check_results])
    _scheduler.add_job(_job, "interval", minutes=30, id="discovery", args=["discovery", discovery.discover])
    _scheduler.start()
    from datetime import datetime, timedelta, timezone
    _scheduler.modify_job("health", next_run_time=datetime.now(timezone.utc) + timedelta(seconds=5))
    log.info("scheduler started")


def running() -> bool:
    return bool(_scheduler and _scheduler.running)


def jobs() -> list[dict]:
    if not _scheduler:
        return []
    return [{"id": j.id, "next_run": j.next_run_time.isoformat() if j.next_run_time else None}
            for j in _scheduler.get_jobs()]


def shutdown() -> None:
    global _scheduler
    if _scheduler:
        _scheduler.shutdown(wait=False)
        _scheduler = None
