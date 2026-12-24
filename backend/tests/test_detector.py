from datetime import datetime, timedelta, timezone

from app.models import MetricSample
from app.services import detector
from app.services.settings_store import DEFAULTS


def _hist(values, metric="cpu_pct", start=None):
    start = start or datetime(2026, 12, 1, tzinfo=timezone.utc)
    return [MetricSample(ts=start + timedelta(minutes=5 * i), **{metric: v}) for i, v in enumerate(values)]


def test_stable_high_cpu_is_not_anomaly():
    hist = _hist([88 + (i % 3) for i in range(60)])
    cur = MetricSample(ts=hist[-1].ts + timedelta(minutes=5), cpu_pct=90)
    assert detector.evaluate(hist, cur, DEFAULTS["anomaly"], DEFAULTS["thresholds"]) == []


def test_spike_is_anomaly():
    hist = _hist([20 + (i % 5) for i in range(60)])
    cur = MetricSample(ts=hist[-1].ts + timedelta(minutes=5), cpu_pct=85)
    found = detector.evaluate(hist, cur, DEFAULTS["anomaly"], DEFAULTS["thresholds"])
    assert len(found) == 1 and found[0].metric == "cpu_pct" and found[0].evidence["explanation"]


def test_small_deviation_ignored():
    hist = _hist([20.0] * 60)
    cur = MetricSample(ts=hist[-1].ts + timedelta(minutes=5), cpu_pct=30)  # +10 < 15 min delta
    assert detector.evaluate(hist, cur, DEFAULTS["anomaly"], DEFAULTS["thresholds"]) == []


def test_needs_minimum_history():
    hist = _hist([20.0] * 5)
    cur = MetricSample(ts=hist[-1].ts + timedelta(minutes=5), cpu_pct=99)
    assert detector.evaluate(hist, cur, DEFAULTS["anomaly"], DEFAULTS["thresholds"]) == []
