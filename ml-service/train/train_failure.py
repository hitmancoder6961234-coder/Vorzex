"""Train the failure-risk model (Random Forest vs XGBoost) from a Vorzex telemetry export.

  python -m train.train_failure --csv vorzex-telemetry.csv

Label: `failure_within_horizon` (a critical incident opened within the export horizon after the
sample). Refuses to train without enough positive examples. The split is time-ordered (no
shuffling) to avoid leaking the future. Probabilities are only exposed when calibrated.
"""
import argparse
import os
import sys
from datetime import datetime, timezone

import numpy as np
import pandas as pd
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.metrics import f1_score, precision_recall_curve, precision_score, recall_score
from sklearn.pipeline import Pipeline

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import models as store  # noqa: E402
from app.features import BASE_FEATURES, WINDOW_FEATURES, window_features  # noqa: E402


def build(df: pd.DataFrame) -> tuple[pd.DataFrame, np.ndarray, pd.Series]:
    parts, ys, ts = [], [], []
    for _, g in df.sort_values("ts").groupby("server_id"):
        parts.append(window_features(g[BASE_FEATURES].astype(float).reset_index(drop=True)))
        ys.append(g["failure_within_horizon"].astype(int).to_numpy())
        ts.append(g["ts"].reset_index(drop=True))
    X = pd.concat(parts, ignore_index=True)[WINDOW_FEATURES]
    return X, np.concatenate(ys), pd.concat(ts, ignore_index=True)


def candidates():
    yield "RandomForest", RandomForestClassifier(n_estimators=300, class_weight="balanced", min_samples_leaf=3,
                                                 random_state=42, n_jobs=-1)
    try:
        from xgboost import XGBClassifier
        yield "XGBoost", XGBClassifier(n_estimators=300, max_depth=4, learning_rate=0.05, subsample=0.9,
                                       eval_metric="logloss", random_state=42)
    except ImportError:
        pass


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", required=True)
    ap.add_argument("--models-dir", default=os.environ.get("MODELS_DIR", "models"))
    ap.add_argument("--horizon-minutes", type=int, default=60)
    ap.add_argument("--min-positives", type=int, default=20)
    a = ap.parse_args(argv)
    df = pd.read_csv(a.csv)
    if "failure_within_horizon" not in df.columns:
        sys.exit("CSV has no failure_within_horizon column - export it from Vorzex Data Management")
    X, y, ts = build(df)
    order = np.argsort(ts.to_numpy())
    X, y = X.iloc[order].reset_index(drop=True), y[order]
    if y.sum() < a.min_positives:
        sys.exit(f"Only {int(y.sum())} positive examples; need >= {a.min_positives}. Run more controlled experiments.")
    cut = int(len(X) * 0.8)
    Xtr, Xte, ytr, yte = X.iloc[:cut], X.iloc[cut:], y[:cut], y[cut:]
    if ytr.sum() == 0 or yte.sum() == 0:
        sys.exit("The time-ordered split leaves no positives in train or test; collect more incidents spread over time.")
    best = None
    for name, clf in candidates():
        pipe = Pipeline([("impute", SimpleImputer(strategy="median", keep_empty_features=True)), ("model", clf)])
        pipe.fit(Xtr, ytr)
        score = pipe.predict_proba(Xte)[:, 1]
        p, r, thr = precision_recall_curve(yte, score)
        f1s = 2 * p * r / np.clip(p + r, 1e-9, None)
        i = int(np.nanargmax(f1s[:-1])) if len(thr) else 0
        t = float(thr[i]) if len(thr) else 0.5
        pred = (score >= t).astype(int)
        res = {"precision": round(precision_score(yte, pred, zero_division=0), 4),
               "recall": round(recall_score(yte, pred, zero_division=0), 4),
               "f1": round(f1_score(yte, pred, zero_division=0), 4), "threshold": round(t, 4)}
        print(name, res)
        if best is None or res["f1"] > best[2]["f1"]:
            best = (name, pipe, res)
    name, pipe, res = best
    calibrated = ytr.sum() >= 30
    if calibrated:
        pipe = CalibratedClassifierCV(pipe, method="sigmoid", cv=3).fit(Xtr, ytr)
    raw = best[1].named_steps["model"]
    importance = dict(zip(WINDOW_FEATURES, getattr(raw, "feature_importances_", np.zeros(len(WINDOW_FEATURES))).tolist()))
    version = datetime.now(timezone.utc).strftime("v%Y%m%d-%H%M%S")
    meta = {"name": f"{name} failure-risk model", "version": version, "algorithm": name, "kind": "failure",
            "trained_at": datetime.now(timezone.utc).isoformat(), "features": WINDOW_FEATURES,
            "training_rows": int(len(Xtr)), "horizon_minutes": a.horizon_minutes, "calibrated": bool(calibrated),
            "thresholds": {"high": res["threshold"], "medium": res["threshold"] / 2},
            "metrics": res | {"test_rows": int(len(Xte)), "test_positives": int(yte.sum())},
            "evaluation_note": "time-ordered 80/20 hold-out", "feature_importance": importance,
            "source_csv": os.path.basename(a.csv)}
    path = store.save(a.models_dir, "failure", version, pipe, meta)
    print(f"saved {path} ({'calibrated' if calibrated else 'uncalibrated - API returns risk categories only'})")
    return path


if __name__ == "__main__":
    main()
