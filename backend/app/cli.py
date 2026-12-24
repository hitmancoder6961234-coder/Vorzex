"""Server-side maintenance commands (run inside the backend container).

    docker exec -it vorzex-backend python -m app.cli reset-password <username>
        Prints a new temporary password; the user must change it after signing in. Every session is ended.

    docker exec -it vorzex-backend python -m app.cli register-agent <server-name> [distro]
        Registers a server for the Vorzex agent and prints its server ID and token (shown once).
"""
import secrets
import sys

from sqlalchemy import select

from .core.db import SessionLocal
from .core.security import hash_password
from .models import InfraEvent, Server, User
from .services import agent, audit


def reset_password(username: str) -> int:
    db = SessionLocal()
    try:
        user = db.scalar(select(User).where(User.username == username))
        if not user:
            print(f"No user called {username!r}.", file=sys.stderr)
            return 1
        temp = secrets.token_urlsafe(12)
        user.password_hash = hash_password(temp)
        user.must_change_password = True
        user.token_version += 1
        user.is_active = True
        audit.record(db, "password_reset_cli", user.username, {"via": "server console"})
        print(f"Temporary password for {user.username}: {temp}")
        print("Sign in with it and choose a new password straight away.")
        return 0
    finally:
        db.close()


def register_agent(name: str, distro: str = "") -> int:
    db = SessionLocal()
    try:
        if db.scalar(select(Server).where(Server.name == name)):
            print(f"A server called {name!r} already exists.", file=sys.stderr)
            return 1
        s = Server(name=name, source="agent", distro=distro, agent_status="pending_setup",
                   status_reason="Waiting for the agent to connect")
        token = agent.issue_token(s)
        db.add(s)
        db.flush()
        db.add(InfraEvent(server_id=s.id, kind="server_registered", message=f"Server {name} registered from the server console"))
        audit.record(db, "server_registered", name, {"source": "agent", "via": "server console"})
        print(f"VORZEX_SERVER_ID={s.id}")
        print(f"VORZEX_TOKEN={token}")
        return 0
    finally:
        db.close()


def main(argv: list[str]) -> int:
    if len(argv) == 2 and argv[0] == "reset-password":
        return reset_password(argv[1])
    if len(argv) in (2, 3) and argv[0] == "register-agent":
        return register_agent(argv[1], argv[2] if len(argv) == 3 else "")
    print(__doc__)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
