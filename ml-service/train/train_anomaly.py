"""Train the Isolation Forest anomaly detector from a Vorzex telemetry export.

  python -m train.train_anomaly --csv vorzex-telemetry.csv [--contamination auto]

Input: CSV from Vorzex  Data Management -> Export telemetry (real, non-demo samples).
If the CSV has `in_experiment` labels (recorded controlled experiments), the model trains on
normal rows only and is evaluated on all labelled rows; otherwise metrics stay empty
("not measured") - nothing is invented.
"""
import argparse
import os
import sys
from datetime import datetime, timezone

import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.impute import SimpleImputer
from sklearn.metrics import confusion_matrix, f1_score, precision_score, recall_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import models as store  # noqa: E402
from app.features import BASE_FEATURES  # noqa: E402


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", required=True)
    ap.add_argument("--models-dir", default=os.environ.get("MODELS_DIR", "models"))
    ap.add_argument("--contamination", default="auto")
    ap.add_argument("--min-rows", type=int, default=200)
    a = ap.parse_args(argv)
    df = pd.read_csv(a.csv)
    missing = [f for f in BASE_FEATURES if f not in df.columns]
    if missing:
        sys.exit(f"CSV is missing columns: {missing}")
    labelled = "in_experiment" in df.columns and df["in_experiment"].sum() > 0
    train = df[df["in_experiment"] == 0] if labelled else df
    if len(train) < a.min_rows:
        sys.exit(f"Only {len(train)} usable rows; need at least {a.min_rows}. Collect more telemetry first.")
    cont = a.contamination if a.contamination == "auto" else float(a.contamination)
    pipe = Pipeline([("impute", SimpleImputer(strategy="median", keep_empty_features=True)),
                     ("scale", StandardScaler()),
                     ("model", IsolationForest(n_estimators=300, contamination=cont, random_state=42))])
    pipe.fit(train[BASE_FEATURES].astype(float))
    metrics, note = {}, "not evaluated: no labelled experiment rows in the CSV"
    if labelled:
        y = df["in_experiment"].astype(int).to_numpy()
        pred = (pipe.predict(df[BASE_FEATURES].astype(float)) == -1).astype(int)
        tn, fp, fn, tp = confusion_matrix(y, pred, labels=[0, 1]).ravel()
        metrics = {"precision": round(precision_score(y, pred, zero_division=0), 4),
                   "recall": round(recall_score(y, pred, zero_division=0), 4),
                   "f1": round(f1_score(y, pred, zero_division=0), 4),
                   "false_positive_rate": round(fp / (fp + tn), 4) if (fp + tn) else None,
                   "tp": int(tp), "fp": int(fp), "fn": int(fn), "tn": int(tn)}
        note = f"{int(y.sum())} experiment rows vs {int(len(y) - y.sum())} normal rows (in-sample for normal rows)"
    version = datetime.now(timezone.utc).strftime("v%Y%m%d-%H%M%S")
    meta = {"name": "Isolation Forest anomaly detector", "version": version, "algorithm": "IsolationForest",
            "kind": "anomaly", "trained_at": datetime.now(timezone.utc).isoformat(), "features": BASE_FEATURES,
            "training_rows": int(len(train)), "metrics": metrics, "evaluation_note": note,
            "source_csv": os.path.basename(a.csv), "calibrated": False}
    path = store.save(a.models_dir, "anomaly", version, pipe, meta)
    print(f"saved {path}\nmetrics: {metrics or 'not measured'}")
    return path


if __name__ == "__main__":
    main()
