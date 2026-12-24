"""Shared preprocessing: identical in training and inference (versioned with the model)."""
from __future__ import annotations

import numpy as np
import pandas as pd

BASE_FEATURES = ["cpu_pct", "load1", "mem_pct", "swap_pct", "disk_pct", "disk_read_bps", "disk_write_bps",
                 "net_in_bps", "net_out_bps", "net_err_ps", "tcp_conns", "resp_ms", "err_rate"]
FAMILY = {"cpu_pct": "resource_saturation", "load1": "resource_saturation", "mem_pct": "memory_exhaustion",
          "swap_pct": "memory_exhaustion", "disk_pct": "disk_capacity", "disk_read_bps": "resource_saturation",
          "disk_write_bps": "resource_saturation", "net_in_bps": "service_degradation",
          "net_out_bps": "service_degradation", "net_err_ps": "service_degradation", "tcp_conns": "service_degradation",
          "resp_ms": "service_degradation", "err_rate": "application_failure"}
WINDOW = 12  # samples (1 h at the default 5-minute interval)


def sample_frame(samples: list[dict]) -> pd.DataFrame:
    df = pd.DataFrame([{f: s.get(f) for f in BASE_FEATURES} for s in samples], columns=BASE_FEATURES)
    return df.apply(pd.to_numeric, errors="coerce").astype(float)


def window_features(df: pd.DataFrame) -> pd.DataFrame:
    """Per-row features from the trailing window: last value, mean and slope of each base feature."""
    out = {}
    for f in BASE_FEATURES:
        s = df[f]
        out[f"{f}_last"] = s
        out[f"{f}_mean"] = s.rolling(WINDOW, min_periods=1).mean()
        out[f"{f}_slope"] = s.rolling(WINDOW, min_periods=2).apply(_slope, raw=True)
    return pd.DataFrame(out)


def _slope(arr: np.ndarray) -> float:
    y = arr[~np.isnan(arr)]
    if len(y) < 2:
        return 0.0
    x = np.arange(len(y), dtype=float)
    return float(np.polyfit(x, y, 1)[0])


WINDOW_FEATURES = [f"{f}_{k}" for f in BASE_FEATURES for k in ("last", "mean", "slope")]
