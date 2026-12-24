import os
import tempfile

_tmp = tempfile.mkdtemp(prefix="vorzex-test-")
os.environ.update({
    "DATABASE_URL": f"sqlite:///{_tmp}/test.db".replace("\\", "/"),
    "SCHEDULER_ENABLED": "false",
    "REPORTS_DIR": os.path.join(_tmp, "reports"),
    "PROMETHEUS_URL": "http://127.0.0.1:9",
    "PROMETHEUS_TARGETS_FILE": os.path.join(_tmp, "targets", "targets.json"),
    "ADMIN_USERNAME": "admin",
    "ADMIN_PASSWORD": "Sup3r-Secret-Pass",
    "SECRET_KEY": "test-secret-key-0123456789abcdef",
    "LOG_INGEST_TOKEN": "ingest-token",
    "ENVIRONMENT": "test",
    "ML_API_URL": "",
    "BACKUP_DIR": os.path.join(_tmp, "backups"),
    "PUBLIC_URL": "https://vorzex.test",
})

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        r = c.post("/api/auth/login", json={"username": "admin", "password": "Sup3r-Secret-Pass"})
        assert r.status_code == 200, r.text
        yield c


@pytest.fixture(scope="session")
def tmpdir_path():
    return _tmp
