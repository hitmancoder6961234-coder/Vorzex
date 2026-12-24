"""ML service tests. The CSV here is a SYNTHETIC TEST FIXTURE used only to exercise code paths;
it is not training data and says nothing about real accuracy."""
import importlib
import os

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.features import BASE_FEATURES


@pytest.fixture(scope="module")
def env(tmp_path_factory):
    d = tmp_path_factory.mktemp("ml")
    rng = np.random.default_rng(0)
    n = 900
    df = pd.DataFrame({f: rng.normal(50, 5, n).clip(0, 100) for f in BASE_FEATURES})
    df["ts"] = pd.date_range("2026-12-01", periods=n, freq="5min", tz="UTC").astype(str)
    df["server_id"] = 1
    df["in_experiment"] = 0
    df.loc[700:760, "in_experiment"] = 1
    df.loc[700:760, "mem_pct"] = 97
    df["failure_within_horizon"] = 0
    df.loc[688:760, "failure_within_horizon"] = 1
    df.loc[300:340, "failure_within_horizon"] = 1
    df.loc[300:340, "mem_pct"] = 95
    csv = d / "fixture.csv"
    df.to_csv(csv, index=False)
    os.environ["MODELS_DIR"] = str(d / "models")
    os.environ["ML_API_KEY"] = "test-key"
    return d, csv


def _client():
    import app.main as m
    importlib.reload(m)
    return TestClient(m.app)


def test_503_before_training(env):
    c = _client()
    assert c.get("/health").status_code == 401
    h = c.get("/health", headers={"X-API-Key": "test-key"}).json()
    assert h["models"] == []
    r = c.post("/predict-failure", headers={"X-API-Key": "test-key"},
               json={"windows": [{"server_id": 1, "samples": [{"cpu_pct": 10}]}]})
    assert r.status_code == 503


def test_train_and_serve(env):
    d, csv = env
    from train import train_anomaly, train_failure
    train_anomaly.main(["--csv", str(csv), "--models-dir", str(d / "models")])
    train_failure.main(["--csv", str(csv), "--models-dir", str(d / "models"), "--min-positives", "10"])
    c = _client()
    h = c.get("/health", headers={"X-API-Key": "test-key"}).json()
    assert {m["kind"] for m in h["models"]} == {"anomaly", "failure"}
    r = c.post("/detect-anomaly", headers={"X-API-Key": "test-key"}, json={"samples": [
        {"server_id": 1, "ts": "2026-12-24T00:00:00Z", "features": {f: 50 for f in BASE_FEATURES}},
        {"server_id": 1, "ts": "2026-12-24T00:05:00Z", "features": {**{f: 50 for f in BASE_FEATURES}, "mem_pct": 100, "cpu_pct": 100, "swap_pct": 100,
                                                                    "err_rate": 100, "resp_ms": 5000, "load1": 40}}]})
    assert r.status_code == 200
    res = r.json()["results"]
    assert res[1]["is_anomaly"] and res[1]["contributing"]
    r = c.post("/predict-failure", headers={"X-API-Key": "test-key"},
               json={"windows": [{"server_id": 1, "samples": [{f: 50 for f in BASE_FEATURES}] * 12}]})
    assert r.status_code == 200
    p = r.json()["predictions"][0]
    assert p["risk_level"] in ("low", "medium", "high")
    if not p["calibrated"]:
        assert p["probability"] is None
    assert c.post("/classify-issue", headers={"X-API-Key": "test-key"}, json={"features": {"cpu_pct": 1}}).status_code == 503
    assert c.post("/detect-anomaly", headers={"X-API-Key": "test-key"},
                  json={"samples": [{"server_id": 1, "ts": "x", "features": {}}]}).status_code == 422
