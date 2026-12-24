"""Background scheduler. Interval changes take effect without restarting: the routine job runs
every minute and checks per-server due-ness against the persisted interval."""
import logging

from apscheduler.schedulers.background import BackgroundScheduler

from ..core.config import get_settings
from ..core.db import SessionLocal
from . import monitor, retention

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
