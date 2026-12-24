"""owner role + user profile fields

Revision ID: 0002
Revises: 0001
"""
from alembic import op
import sqlalchemy as sa

revision = '0002'
down_revision = '0001'
branch_labels = None
depends_on = None

PROFILE = [("email", 254), ("phone", 40), ("job_title", 120), ("organization", 120), ("location", 120)]


def upgrade() -> None:
    with op.batch_alter_table("users") as b:
        for name, size in PROFILE:
            b.add_column(sa.Column(name, sa.String(size), nullable=False, server_default=""))
        b.add_column(sa.Column("bio", sa.Text(), nullable=False, server_default=""))
    # Exactly one owner: promote the oldest active administrator of an existing install.
    users = sa.table("users", sa.column("id", sa.Integer), sa.column("role", sa.String),
                     sa.column("is_active", sa.Boolean))
    conn = op.get_bind()
    if conn.execute(sa.select(users.c.id).where(users.c.role == "owner")).first() is None:
        first = conn.execute(sa.select(users.c.id).where(users.c.role == "admin", users.c.is_active.is_(True))
                             .order_by(users.c.id).limit(1)).scalar()
        if first is not None:
            conn.execute(users.update().where(users.c.id == first).values(role="owner"))


def downgrade() -> None:
    op.execute("UPDATE users SET role = 'admin' WHERE role = 'owner'")
    with op.batch_alter_table("users") as b:
        for name, _ in PROFILE + [("bio", 0)]:
            b.drop_column(name)
