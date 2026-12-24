"""Environment-based configuration. Every value can be set from docker-compose `environment:`."""
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="", case_sensitive=False, extra="ignore")

    app_name: str = "Vorzex"
    environment: str = "development"  # development | production | test
    database_url: str = ""  # full SQLAlchemy URL; if empty it is built from POSTGRES_* (or falls back to SQLite)
    postgres_host: str = ""
    postgres_port: int = 5432
    postgres_db: str = "vorzex"
    postgres_user: str = "vorzex"
    postgres_password: str = ""
    secret_key: str = "dev-only-change-me"
    access_token_minutes: int = 720
    cookie_secure: bool = False

    admin_username: str = "admin"
    admin_password: str = "change-me-now"

    prometheus_url: str = "http://prometheus:9090"
    prometheus_targets_file: str = "/prom-targets/targets.json"
    # When set, a server for the Docker host itself is registered on first start.
    self_server_name: str = ""
    self_server_target: str = ""

    reports_dir: str = "./data/alert-reports"
    log_ingest_token: str = ""

    # ML API defaults (can be changed in the UI; the key is stored encrypted server-side)
    ml_api_url: str = ""
    ml_api_key: str = ""
    ml_timeout_seconds: float = 15.0

    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from: str = ""
    smtp_to: str = ""

    # Public address of the site, used in e-mailed links (password reset). No trailing slash.
    public_url: str = ""

    # Backups: the backend writes the PDF report and asks the vorzex-backup container (pg_dump + Google
    # Drive upload) to do the rest through files in this shared folder.
    backup_dir: str = "./data/backups"
    backup_time: str = "20:30"  # daily, UTC (20:30 UTC = 02:00 India time)
    backup_keep_days: int = 14

    scheduler_enabled: bool = True
    health_check_seconds: int = 60
    log_level: str = "INFO"
    cors_origins: str = ""  # comma separated; empty = same-origin only


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    if not s.database_url:
        if s.postgres_host:
            from urllib.parse import quote
            s.database_url = (f"postgresql+psycopg://{quote(s.postgres_user)}:{quote(s.postgres_password)}"
                              f"@{s.postgres_host}:{s.postgres_port}/{s.postgres_db}")
        else:
            s.database_url = "sqlite:///./vorzex.db"
    return s
