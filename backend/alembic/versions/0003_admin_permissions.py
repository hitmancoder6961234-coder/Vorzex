"""per-administrator permissions chosen by the owner

Revision ID: 0003
Revises: 0002
"""
from alembic import op
import sqlalchemy as sa

revision = '0003'
down_revision = '0002'
branch_labels = None
depends_on = None

# Existing administrators keep what they could already do (everything except managing admins).
ALL = '["servers", "incidents", "settings", "ml", "data", "users", "audit"]'


def upgrade() -> None:
    with op.batch_alter_table("users") as b:
        b.add_column(sa.Column("permissions", sa.JSON(), nullable=True))
    op.execute(f"UPDATE users SET permissions = '{ALL}' WHERE role = 'admin'")
    op.execute("UPDATE users SET permissions = '[]' WHERE role <> 'admin'")


def downgrade() -> None:
    with op.batch_alter_table("users") as b:
        b.drop_column("permissions")
