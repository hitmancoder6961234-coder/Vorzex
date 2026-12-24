"""push agents (per-server token), process snapshots, five alert severities, AI diagnosis fields

Revision ID: 0005
Revises: 0004
"""
from alembic import op
import sqlalchemy as sa

revision = '0005'
down_revision = '0004'
branch_labels = None
depends_on = None

SERVER_COLS = [
    ("source", sa.String(20), "prometheus"), ("distro", sa.String(40), ""), ("location", sa.String(120), ""),
    ("agent_token_hash", sa.String(64), ""), ("agent_token_hint", sa.String(16), ""),
    ("agent_status", sa.String(20), ""), ("agent_version", sa.String(20), ""), ("agent_error", sa.String(500), ""),
    ("os_name", sa.String(120), ""), ("kernel", sa.String(120), ""), ("arch", sa.String(40), ""),
]
SERVER_TS = ["agent_token_created_at", "first_contact_at", "last_heartbeat", "last_report_at", "last_auth_failure_at"]


def upgrade() -> None:
    with op.batch_alter_table("servers") as b:
        for name, typ, default in SERVER_COLS:
            b.add_column(sa.Column(name, typ, nullable=False, server_default=default))
        for name in SERVER_TS:
            b.add_column(sa.Column(name, sa.DateTime(timezone=True), nullable=True))
        b.add_column(sa.Column("system_info", sa.JSON(), nullable=True))
        b.create_index("ix_servers_agent_token_hash", ["agent_token_hash"])
    with op.batch_alter_table("metric_samples") as b:
        for name in ("iowait_pct", "temp_c", "net_drop_ps"):
            b.add_column(sa.Column(name, sa.Float(), nullable=True))
    op.create_table(
        "process_snapshots",
        sa.Column("id", sa.BigInteger().with_variant(sa.Integer(), "sqlite"), primary_key=True),
        sa.Column("server_id", sa.Integer(), sa.ForeignKey("servers.id", ondelete="CASCADE"), nullable=False),
        sa.Column("ts", sa.DateTime(timezone=True), nullable=False),
        sa.Column("total", sa.Integer(), nullable=True),
        sa.Column("top_cpu", sa.JSON(), nullable=True),
        sa.Column("top_mem", sa.JSON(), nullable=True),
    )
    op.create_index("ix_proc_server_ts", "process_snapshots", ["server_id", "ts"])
    with op.batch_alter_table("investigations") as b:
        b.add_column(sa.Column("diagnosis_status", sa.String(20), nullable=False, server_default="investigating"))
        b.add_column(sa.Column("diagnosis", sa.JSON(), nullable=True))
    # five severities: critical, high, medium, low, info ("warning" becomes "medium")
    op.execute("UPDATE alerts SET severity = 'medium' WHERE severity = 'warning'")
    op.execute("UPDATE incidents SET severity = 'medium' WHERE severity = 'warning'")
    # finished investigations get a status matching their confidence
    op.execute("UPDATE investigations SET diagnosis_status = CASE "
               "WHEN confidence IN ('confirmed', 'probable') THEN 'identified' "
               "WHEN status IN ('collecting_evidence', 'pending') THEN 'investigating' ELSE 'unconfirmed' END")
    op.execute("UPDATE investigations SET diagnosis_status = 'resolved' WHERE incident_id IN "
               "(SELECT id FROM incidents WHERE status = 'resolved')")


def downgrade() -> None:
    op.execute("UPDATE alerts SET severity = 'warning' WHERE severity IN ('high', 'medium')")
    op.execute("UPDATE incidents SET severity = 'warning' WHERE severity IN ('high', 'medium')")
    op.execute("UPDATE alerts SET severity = 'info' WHERE severity = 'low'")
    with op.batch_alter_table("investigations") as b:
        b.drop_column("diagnosis")
        b.drop_column("diagnosis_status")
    op.drop_table("process_snapshots")
    with op.batch_alter_table("metric_samples") as b:
        for name in ("iowait_pct", "temp_c", "net_drop_ps"):
            b.drop_column(name)
    with op.batch_alter_table("servers") as b:
        b.drop_index("ix_servers_agent_token_hash")
        for name in ["system_info", *SERVER_TS, *[c[0] for c in SERVER_COLS]]:
            b.drop_column(name)
