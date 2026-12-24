"""Server-side maintenance commands (run inside the backend container).

    docker exec -it vorzex-backend python -m app.cli reset-password <username>

Prints a new temporary password; the user must change it after signing in. Every session of that user is ended.
"""
import secrets
import sys

from sqlalchemy import select

from .core.db import SessionLocal
from .core.security import hash_password
from .models import User
from .services import audit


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


def main(argv: list[str]) -> int:
    if len(argv) == 2 and argv[0] == "reset-password":
        return reset_password(argv[1])
    print(__doc__)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
