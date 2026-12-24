"""Database schema. One module keeps relationships easy to follow."""
from datetime import datetime, timezone

from sqlalchemy import (JSON, BigInteger, Boolean, DateTime, Float, ForeignKey, Index, Integer,
                        String, Text, UniqueConstraint)
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.types import TypeDecorator

from .core.db import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class UTCDateTime(TypeDecorator):
    """Always returns timezone-aware UTC datetimes (SQLite drops tzinfo; PostgreSQL keeps it)."""
    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is not None and value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc) if value is not None else None

    def process_result_value(self, value, dialect):
        if value is not None and value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value


TS = UTCDateTime()
BigId = BigInteger().with_variant(Integer, "sqlite")


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    full_name: Mapped[str] = mapped_column(String(120), default="")
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(20), default="admin")  # owner (exactly one) | admin | viewer
    email: Mapped[str] = mapped_column(String(254), default="")
    phone: Mapped[str] = mapped_column(String(40), default="")
    job_title: Mapped[str] = mapped_column(String(120), default="")
    organization: Mapped[str] = mapped_column(String(120), default="")
    location: Mapped[str] = mapped_column(String(120), default="")
    bio: Mapped[str] = mapped_column(Text, default="")
    permissions: Mapped[list] = mapped_column(JSON, default=list)  # admins only: keys of deps.PERMISSIONS
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    token_version: Mapped[int] = mapped_column(Integer, default=0)
    must_change_password: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)
    last_login: Mapped[datetime | None] = mapped_column(TS, nullable=True)


class PasswordReset(Base):
    """One-time password reset link. Only a hash of the token is stored."""
    __tablename__ = "password_resets"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(TS)
    used_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    ip: Mapped[str] = mapped_column(String(64), default="")


class Server(Base):
    __tablename__ = "servers"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120), unique=True)
    hostname: Mapped[str] = mapped_column(String(255), default="")
    kind: Mapped[str] = mapped_column(String(20), default="linux")  # linux | docker
    environment: Mapped[str] = mapped_column(String(40), default="production")
    description: Mapped[str] = mapped_column(Text, default="")
    exporter_target: Mapped[str] = mapped_column(String(255), default="")  # host:port scraped by Prometheus
    monitoring_interval_s: Mapped[int | None] = mapped_column(Integer, nullable=True)  # None = global default
    status: Mapped[str] = mapped_column(String(20), default="unknown")  # healthy|warning|critical|offline|unknown
    status_reason: Mapped[str] = mapped_column(String(255), default="")
    cpu_cores: Mapped[int | None] = mapped_column(Integer, nullable=True)
    last_seen: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    last_collected: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)
    # how metrics arrive: "prometheus" (pulled from a Node Exporter) or "agent" (pushed by the Vorzex agent)
    source: Mapped[str] = mapped_column(String(20), default="prometheus")
    distro: Mapped[str] = mapped_column(String(40), default="")          # chosen when registering
    location: Mapped[str] = mapped_column(String(120), default="")
    # agent identity: only a SHA-256 of the token is stored; the token itself is shown once
    agent_token_hash: Mapped[str] = mapped_column(String(64), default="", index=True)
    agent_token_hint: Mapped[str] = mapped_column(String(16), default="")
    agent_token_created_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    # pending_setup | connected | offline | auth_failed | agent_error | revoked
    agent_status: Mapped[str] = mapped_column(String(20), default="")
    agent_version: Mapped[str] = mapped_column(String(20), default="")
    agent_error: Mapped[str] = mapped_column(String(500), default="")
    first_contact_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    last_heartbeat: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    last_report_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    last_auth_failure_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    os_name: Mapped[str] = mapped_column(String(120), default="")
    kernel: Mapped[str] = mapped_column(String(120), default="")
    arch: Mapped[str] = mapped_column(String(40), default="")
    system_info: Mapped[dict] = mapped_column(JSON, default=dict)
    services: Mapped[list["Service"]] = relationship(back_populates="server", cascade="all, delete-orphan")


class Service(Base):
    __tablename__ = "services"
    id: Mapped[int] = mapped_column(primary_key=True)
    server_id: Mapped[int | None] = mapped_column(ForeignKey("servers.id", ondelete="CASCADE"), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(30), default="application")
    health_url: Mapped[str] = mapped_column(String(500), default="")
    status: Mapped[str] = mapped_column(String(20), default="unknown")  # up|degraded|down|unknown
    last_check: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    last_latency_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    last_error: Mapped[str] = mapped_column(String(500), default="")
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)
    server: Mapped[Server | None] = relationship(back_populates="services")


class ServiceDependency(Base):
    """source depends on target (source -> target)."""
    __tablename__ = "service_dependencies"
    __table_args__ = (UniqueConstraint("source_id", "target_id", name="uq_dependency"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    source_id: Mapped[int] = mapped_column(ForeignKey("services.id", ondelete="CASCADE"), index=True)
    target_id: Mapped[int] = mapped_column(ForeignKey("services.id", ondelete="CASCADE"), index=True)
    description: Mapped[str] = mapped_column(String(255), default="")
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)


class DependencySuggestion(Base):
    """A dependency found automatically (source probably depends on target), waiting for a person to accept."""
    __tablename__ = "dependency_suggestions"
    __table_args__ = (UniqueConstraint("source_id", "target_id", name="uq_dependency_suggestion"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    source_id: Mapped[int] = mapped_column(ForeignKey("services.id", ondelete="CASCADE"), index=True)
    target_id: Mapped[int] = mapped_column(ForeignKey("services.id", ondelete="CASCADE"), index=True)
    method: Mapped[str] = mapped_column(String(30))  # health_check | failure_correlation | same_server
    confidence: Mapped[float] = mapped_column(Float, default=0.5)
    evidence: Mapped[str] = mapped_column(String(500), default="")
    status: Mapped[str] = mapped_column(String(20), default="pending")  # pending|accepted|dismissed
    first_seen: Mapped[datetime] = mapped_column(TS, default=utcnow)
    last_seen: Mapped[datetime] = mapped_column(TS, default=utcnow)
    decided_by: Mapped[str] = mapped_column(String(64), default="")


class MetricSample(Base):
    """One routine collection per server. Wide row = no duplicated telemetry."""
    __tablename__ = "metric_samples"
    __table_args__ = (Index("ix_metric_server_ts", "server_id", "ts"),)
    id: Mapped[int] = mapped_column(BigId, primary_key=True)
    server_id: Mapped[int] = mapped_column(ForeignKey("servers.id", ondelete="CASCADE"))
    ts: Mapped[datetime] = mapped_column(TS, default=utcnow, index=True)
    cpu_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    load1: Mapped[float | None] = mapped_column(Float, nullable=True)
    load5: Mapped[float | None] = mapped_column(Float, nullable=True)
    load15: Mapped[float | None] = mapped_column(Float, nullable=True)
    procs: Mapped[float | None] = mapped_column(Float, nullable=True)
    uptime_s: Mapped[float | None] = mapped_column(Float, nullable=True)
    mem_total: Mapped[float | None] = mapped_column(Float, nullable=True)
    mem_used: Mapped[float | None] = mapped_column(Float, nullable=True)
    mem_avail: Mapped[float | None] = mapped_column(Float, nullable=True)
    mem_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    swap_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    disk_total: Mapped[float | None] = mapped_column(Float, nullable=True)
    disk_used: Mapped[float | None] = mapped_column(Float, nullable=True)
    disk_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    disk_read_bps: Mapped[float | None] = mapped_column(Float, nullable=True)
    disk_write_bps: Mapped[float | None] = mapped_column(Float, nullable=True)
    net_in_bps: Mapped[float | None] = mapped_column(Float, nullable=True)
    net_out_bps: Mapped[float | None] = mapped_column(Float, nullable=True)
    net_err_ps: Mapped[float | None] = mapped_column(Float, nullable=True)
    tcp_conns: Mapped[float | None] = mapped_column(Float, nullable=True)
    iowait_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    temp_c: Mapped[float | None] = mapped_column(Float, nullable=True)
    net_drop_ps: Mapped[float | None] = mapped_column(Float, nullable=True)
    resp_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    req_count: Mapped[float | None] = mapped_column(Float, nullable=True)
    err_rate: Mapped[float | None] = mapped_column(Float, nullable=True)
    availability: Mapped[float | None] = mapped_column(Float, nullable=True)
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)


class ProcessSnapshot(Base):
    """Busiest processes reported by the agent with one metric report."""
    __tablename__ = "process_snapshots"
    __table_args__ = (Index("ix_proc_server_ts", "server_id", "ts"),)
    id: Mapped[int] = mapped_column(BigId, primary_key=True)
    server_id: Mapped[int] = mapped_column(ForeignKey("servers.id", ondelete="CASCADE"))
    ts: Mapped[datetime] = mapped_column(TS, default=utcnow)
    total: Mapped[int | None] = mapped_column(Integer, nullable=True)
    top_cpu: Mapped[list] = mapped_column(JSON, default=list)
    top_mem: Mapped[list] = mapped_column(JSON, default=list)


class ServiceCheck(Base):
    __tablename__ = "service_checks"
    __table_args__ = (Index("ix_check_service_ts", "service_id", "ts"),)
    id: Mapped[int] = mapped_column(BigId, primary_key=True)
    service_id: Mapped[int] = mapped_column(ForeignKey("services.id", ondelete="CASCADE"))
    ts: Mapped[datetime] = mapped_column(TS, default=utcnow)
    ok: Mapped[bool] = mapped_column(Boolean)
    latency_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error: Mapped[str] = mapped_column(String(500), default="")


class Anomaly(Base):
    __tablename__ = "anomalies"
    id: Mapped[int] = mapped_column(primary_key=True)
    server_id: Mapped[int] = mapped_column(ForeignKey("servers.id", ondelete="CASCADE"), index=True)
    detected_at: Mapped[datetime] = mapped_column(TS, default=utcnow, index=True)
    metric: Mapped[str] = mapped_column(String(40))
    observed: Mapped[float | None] = mapped_column(Float, nullable=True)
    baseline: Mapped[dict] = mapped_column(JSON, default=dict)
    severity: Mapped[str] = mapped_column(String(20))  # low|medium|high|critical
    method: Mapped[str] = mapped_column(String(80))
    score: Mapped[float | None] = mapped_column(Float, nullable=True)
    evidence: Mapped[dict] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(20), default="open")  # open|acknowledged|dismissed
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)

    @property
    def code(self) -> str:
        return f"ANM-{self.id:06d}"


class Prediction(Base):
    __tablename__ = "predictions"
    id: Mapped[int] = mapped_column(primary_key=True)
    server_id: Mapped[int] = mapped_column(ForeignKey("servers.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow, index=True)
    category: Mapped[str] = mapped_column(String(60))
    risk_level: Mapped[str] = mapped_column(String(20))  # low|medium|high
    horizon_minutes: Mapped[int] = mapped_column(Integer)
    supporting: Mapped[dict] = mapped_column(JSON, default=dict)
    method: Mapped[str] = mapped_column(String(40))  # ml | trend
    model_name: Mapped[str] = mapped_column(String(120), default="")
    model_version: Mapped[str] = mapped_column(String(60), default="")
    probability: Mapped[float | None] = mapped_column(Float, nullable=True)
    calibrated: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(20), default="active")  # active|expired|dismissed
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)


class Incident(Base):
    __tablename__ = "incidents"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(255))
    severity: Mapped[str] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(String(30), default="pending")
    server_id: Mapped[int | None] = mapped_column(ForeignKey("servers.id", ondelete="SET NULL"), nullable=True, index=True)
    opened_at: Mapped[datetime] = mapped_column(TS, default=utcnow, index=True)
    acknowledged_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    acknowledged_by: Mapped[str] = mapped_column(String(64), default="")
    resolved_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    resolved_by: Mapped[str] = mapped_column(String(64), default="")
    resolution_note: Mapped[str] = mapped_column(Text, default="")
    persist_status: Mapped[str] = mapped_column(String(20), default="pending")  # pending|ok|failed
    persist_error: Mapped[str] = mapped_column(String(500), default="")
    report_path: Mapped[str] = mapped_column(String(500), default="")
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)

    @property
    def code(self) -> str:
        return f"INC-{self.id:06d}"


class Alert(Base):
    __tablename__ = "alerts"
    id: Mapped[int] = mapped_column(primary_key=True)
    server_id: Mapped[int | None] = mapped_column(ForeignKey("servers.id", ondelete="CASCADE"), nullable=True, index=True)
    service_id: Mapped[int | None] = mapped_column(ForeignKey("services.id", ondelete="SET NULL"), nullable=True)
    fingerprint: Mapped[str] = mapped_column(String(160), index=True)
    rule: Mapped[str] = mapped_column(String(60))
    title: Mapped[str] = mapped_column(String(255))
    description: Mapped[str] = mapped_column(Text, default="")
    severity: Mapped[str] = mapped_column(String(20))  # info|warning|critical
    metric: Mapped[dict] = mapped_column(JSON, default=dict)
    anomaly_id: Mapped[int | None] = mapped_column(ForeignKey("anomalies.id", ondelete="SET NULL"), nullable=True)
    prediction_id: Mapped[int | None] = mapped_column(ForeignKey("predictions.id", ondelete="SET NULL"), nullable=True)
    incident_id: Mapped[int | None] = mapped_column(ForeignKey("incidents.id", ondelete="SET NULL"), nullable=True, index=True)
    first_seen: Mapped[datetime] = mapped_column(TS, default=utcnow, index=True)
    last_seen: Mapped[datetime] = mapped_column(TS, default=utcnow)
    occurrences: Mapped[int] = mapped_column(Integer, default=1)
    status: Mapped[str] = mapped_column(String(20), default="open")  # open|acknowledged|resolved
    cleared_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)

    @property
    def code(self) -> str:
        return f"ALT-{self.id:06d}"


class IncidentEvent(Base):
    __tablename__ = "incident_events"
    id: Mapped[int] = mapped_column(primary_key=True)
    incident_id: Mapped[int] = mapped_column(ForeignKey("incidents.id", ondelete="CASCADE"), index=True)
    ts: Mapped[datetime] = mapped_column(TS, default=utcnow)
    kind: Mapped[str] = mapped_column(String(40))
    message: Mapped[str] = mapped_column(Text)
    actor: Mapped[str] = mapped_column(String(64), default="system")


class Investigation(Base):
    __tablename__ = "investigations"
    id: Mapped[int] = mapped_column(primary_key=True)
    incident_id: Mapped[int] = mapped_column(ForeignKey("incidents.id", ondelete="CASCADE"), index=True)
    started_at: Mapped[datetime] = mapped_column(TS, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    status: Mapped[str] = mapped_column(String(30), default="collecting_evidence")
    root_cause: Mapped[str] = mapped_column(String(120), default="")
    root_cause_label: Mapped[str] = mapped_column(String(255), default="")
    confidence: Mapped[str] = mapped_column(String(20), default="unknown")  # confirmed|probable|suspected|unknown
    summary: Mapped[str] = mapped_column(Text, default="")
    candidates: Mapped[list] = mapped_column(JSON, default=list)
    affected: Mapped[dict] = mapped_column(JSON, default=dict)
    steps: Mapped[list] = mapped_column(JSON, default=list)
    ml_used: Mapped[bool] = mapped_column(Boolean, default=False)
    ml_note: Mapped[str] = mapped_column(String(255), default="")
    # AI Diagnosis: investigating | identified | monitoring | resolved | unconfirmed
    diagnosis_status: Mapped[str] = mapped_column(String(20), default="investigating")
    diagnosis: Mapped[dict] = mapped_column(JSON, default=dict)   # structured explanation (see services/diagnosis.py)

    @property
    def code(self) -> str:
        return f"INV-{self.id:06d}"


class Evidence(Base):
    __tablename__ = "evidence"
    id: Mapped[int] = mapped_column(primary_key=True)
    investigation_id: Mapped[int] = mapped_column(ForeignKey("investigations.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(30))  # metric|log|event|dependency|ml|probe|anomaly|prediction
    key: Mapped[str] = mapped_column(String(60))
    summary: Mapped[str] = mapped_column(String(500))
    data: Mapped[dict] = mapped_column(JSON, default=dict)
    ts: Mapped[datetime] = mapped_column(TS, default=utcnow)


class Recommendation(Base):
    __tablename__ = "recommendations"
    id: Mapped[int] = mapped_column(primary_key=True)
    incident_id: Mapped[int | None] = mapped_column(ForeignKey("incidents.id", ondelete="CASCADE"), nullable=True, index=True)
    investigation_id: Mapped[int | None] = mapped_column(ForeignKey("investigations.id", ondelete="CASCADE"), nullable=True)
    rule_key: Mapped[str] = mapped_column(String(60))
    issue: Mapped[str] = mapped_column(String(255))
    evidence_summary: Mapped[str] = mapped_column(Text, default="")
    action: Mapped[str] = mapped_column(Text)
    benefit: Mapped[str] = mapped_column(Text, default="")
    risk: Mapped[str] = mapped_column(Text, default="")
    approval: Mapped[str] = mapped_column(String(20), default="pending")  # pending|approved|rejected|done
    decided_by: Mapped[str] = mapped_column(String(64), default="")
    decided_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)


class LogEntry(Base):
    __tablename__ = "log_entries"
    __table_args__ = (Index("ix_log_server_ts", "server_id", "ts"),)
    id: Mapped[int] = mapped_column(BigId, primary_key=True)
    server_id: Mapped[int | None] = mapped_column(ForeignKey("servers.id", ondelete="CASCADE"), nullable=True)
    service_id: Mapped[int | None] = mapped_column(ForeignKey("services.id", ondelete="SET NULL"), nullable=True)
    ts: Mapped[datetime] = mapped_column(TS, default=utcnow)
    level: Mapped[str] = mapped_column(String(10), default="info")
    source: Mapped[str] = mapped_column(String(80), default="")
    message: Mapped[str] = mapped_column(Text)


class InfraEvent(Base):
    __tablename__ = "infra_events"
    id: Mapped[int] = mapped_column(primary_key=True)
    server_id: Mapped[int | None] = mapped_column(ForeignKey("servers.id", ondelete="CASCADE"), nullable=True, index=True)
    ts: Mapped[datetime] = mapped_column(TS, default=utcnow, index=True)
    kind: Mapped[str] = mapped_column(String(40))
    message: Mapped[str] = mapped_column(Text)


class ApiConfig(Base):
    __tablename__ = "api_config"
    id: Mapped[int] = mapped_column(primary_key=True)
    base_url: Mapped[str] = mapped_column(String(500), default="")
    api_key_enc: Mapped[str] = mapped_column(Text, default="")
    connected: Mapped[bool] = mapped_column(Boolean, default=False)  # admin intent: connect/disconnect
    status: Mapped[str] = mapped_column(String(20), default="disconnected")  # online|offline|disconnected|error
    last_ok_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    last_check_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    last_latency_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    last_error: Mapped[str] = mapped_column(String(500), default="")
    health: Mapped[dict] = mapped_column(JSON, default=dict)


class MlModel(Base):
    __tablename__ = "ml_models"
    __table_args__ = (UniqueConstraint("name", "version", name="uq_model_version"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(60))
    version: Mapped[str] = mapped_column(String(60))
    algorithm: Mapped[str] = mapped_column(String(80), default="")
    loaded: Mapped[bool] = mapped_column(Boolean, default=False)
    available: Mapped[bool] = mapped_column(Boolean, default=False)
    calibrated: Mapped[bool] = mapped_column(Boolean, default=False)
    trained_at: Mapped[str] = mapped_column(String(40), default="")
    last_seen: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    metrics: Mapped[dict] = mapped_column(JSON, default=dict)
    details: Mapped[dict] = mapped_column(JSON, default=dict)


class ApiRequestLog(Base):
    __tablename__ = "api_request_logs"
    id: Mapped[int] = mapped_column(BigId, primary_key=True)
    ts: Mapped[datetime] = mapped_column(TS, default=utcnow, index=True)
    endpoint: Mapped[str] = mapped_column(String(80))
    method: Mapped[str] = mapped_column(String(8))
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    duration_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    ok: Mapped[bool] = mapped_column(Boolean, default=False)
    error: Mapped[str] = mapped_column(String(500), default="")
    source: Mapped[str] = mapped_column(String(20), default="system")  # system|test


class MlJob(Base):
    __tablename__ = "ml_jobs"
    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(String(40))
    payload: Mapped[dict] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)  # pending|done|failed|expired
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[str] = mapped_column(String(500), default="")
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)
    processed_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)


class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[int] = mapped_column(primary_key=True)
    ts: Mapped[datetime] = mapped_column(TS, default=utcnow, index=True)
    level: Mapped[str] = mapped_column(String(20))  # info|warning|critical
    title: Mapped[str] = mapped_column(String(255))
    body: Mapped[str] = mapped_column(Text, default="")
    link: Mapped[str] = mapped_column(String(255), default="")
    read: Mapped[bool] = mapped_column(Boolean, default=False)
    emailed: Mapped[bool] = mapped_column(Boolean, default=False)


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id: Mapped[int] = mapped_column(BigId, primary_key=True)
    ts: Mapped[datetime] = mapped_column(TS, default=utcnow, index=True)
    user_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    username: Mapped[str] = mapped_column(String(64), default="system")
    action: Mapped[str] = mapped_column(String(60), index=True)
    target: Mapped[str] = mapped_column(String(255), default="")
    details: Mapped[dict] = mapped_column(JSON, default=dict)
    ip: Mapped[str] = mapped_column(String(64), default="")


class Setting(Base):
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(String(80), primary_key=True)
    value: Mapped[dict | list | str | int | float | bool | None] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(TS, default=utcnow, onupdate=utcnow)


class Experiment(Base):
    """A controlled experiment (e.g. CPU stress) with known start/end: ground truth for evaluation."""
    __tablename__ = "experiments"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(40))
    server_id: Mapped[int] = mapped_column(ForeignKey("servers.id", ondelete="CASCADE"))
    started_at: Mapped[datetime] = mapped_column(TS)
    ended_at: Mapped[datetime] = mapped_column(TS)
    expected_cause: Mapped[str] = mapped_column(String(60), default="")
    notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)
