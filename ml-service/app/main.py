"""Vorzex ML service - runs on the separate laptop (Environment B).

Loads versioned, already-trained artefacts from MODELS_DIR. It never trains on a request.
If a model has not been trained, the matching endpoint answers 503 instead of inventing output.
"""
from __future__ import annotations

import hmac
import os
import time
from datetime import datetime, timezone
from typing import Literal

import numpy as np
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

from . import models as store
from .features import BASE_FEATURES, FAMILY, WINDOW_FEATURES, sample_frame, window_features
from .knowledge import KB

VERSION = "1.0.0"
MODELS_DIR = os.environ.get("MODELS_DIR", os.path.join(os.path.dirname(__file__), "..", "models"))
API_KEY = os.environ.get("ML_API_KEY", "")
STARTED = time.time()

app = FastAPI(title="Vorzex ML Service", version=VERSION, docs_url="/docs")
MODELS: dict[str, store.LoadedModel | None] = {}


def reload_models() -> None:
    for kind in ("anomaly", "failure", "classifier"):
        MODELS[kind] = store.load(MODELS_DIR, kind)


reload_models()


def require_key(x_api_key: str = Header(default="")):
    if not API_KEY:
        raise HTTPException(500, "ML_API_KEY is not configured on the ML service")
    if not hmac.compare_digest(x_api_key, API_KEY):
        raise HTTPException(401, "Invalid API key")


def need(kind: str) -> store.LoadedModel:
    m = MODELS.get(kind)
    if m is None:
        raise HTTPException(503, f"No trained '{kind}' model is loaded. Train one with train/train_{kind}.py")
    return m


# ------------------------------------------------------------------ schemas
class Features(BaseModel):
    cpu_pct: float | None = Field(default=None, ge=0, le=100)
    load1: float | None = Field(default=None, ge=0)
    mem_pct: float | None = Field(default=None, ge=0, le=100)
    swap_pct: float | None = Field(default=None, ge=0, le=100)
    disk_pct: float | None = Field(default=None, ge=0, le=100)
    disk_read_bps: float | None = Field(default=None, ge=0)
    disk_write_bps: float | None = Field(default=None, ge=0)
    net_in_bps: float | None = Field(default=None, ge=0)
    net_out_bps: float | None = Field(default=None, ge=0)
    net_err_ps: float | None = Field(default=None, ge=0)
    tcp_conns: float | None = Field(default=None, ge=0)
    resp_ms: float | None = Field(default=None, ge=0)
    err_rate: float | None = Field(default=None, ge=0, le=100)


class Sample(BaseModel):
    server_id: int
    ts: datetime
    features: Features


class DetectIn(BaseModel):
    samples: list[Sample] = Field(min_length=1, max_length=5000)


class Contribution(BaseModel):
    feature: str
    value: float | None
    z: float


class DetectResult(BaseModel):
    server_id: int
    ts: datetime
    is_anomaly: bool
    score: float
    contributing: list[Contribution]


class DetectOut(BaseModel):
    model_name: str
    model_version: str
    results: list[DetectResult]


class WindowSample(Features):
    ts: datetime | None = None


class Window(BaseModel):
    server_id: int
    samples: list[WindowSample] = Field(min_length=1, max_length=500)


class PredictIn(BaseModel):
    windows: list[Window] = Field(min_length=1, max_length=500)
    horizon_minutes: int = Field(default=60, ge=5, le=10080)


class PredictResult(BaseModel):
    server_id: int
    category: str
    risk_level: Literal["low", "medium", "high"]
    probability: float | None
    calibrated: bool
    horizon_minutes: int
    top_features: list[dict]
    explanation: str


class PredictOut(BaseModel):
    model_name: str
    model_version: str
    predictions: list[PredictResult]


class ClassifyIn(BaseModel):
    server_id: int | None = None
    features: Features


class AnalyseIn(BaseModel):
    server_id: int
    samples: list[WindowSample] = Field(min_length=1, max_length=500)


class RecIn(BaseModel):
    issue: str = Field(min_length=2, max_length=60)


# ------------------------------------------------------------------ helpers
def _contrib(model: store.LoadedModel, frame) -> list[Contribution]:
    scaler = model.pipeline.named_steps.get("scale")
    imputer = model.pipeline.named_steps.get("impute")
    row = frame.to_numpy(dtype=float)[0]
    x = imputer.transform(frame) if imputer is not None else frame.to_numpy(dtype=float)
    z = scaler.transform(x)[0] if scaler is not None else x[0]
    order = np.argsort(-np.abs(z))[:3]
    return [Contribution(feature=BASE_FEATURES[i], value=None if np.isnan(row[i]) else float(row[i]),
                         z=round(float(z[i]), 2)) for i in order]


def _predict_windows(windows: list[Window], horizon: int) -> PredictOut:
    m = need("failure")
    trained_horizon = int(m.meta.get("horizon_minutes", horizon))
    calibrated = bool(m.meta.get("calibrated"))
    hi, med = m.meta.get("thresholds", {}).get("high", 0.5), m.meta.get("thresholds", {}).get("medium", 0.25)
    out = []
    for w in windows:
        df = sample_frame([s.model_dump() for s in w.samples])
        feats = window_features(df).iloc[[-1]][WINDOW_FEATURES]
        score = float(m.pipeline.predict_proba(feats)[0, 1])
        risk = "high" if score >= hi else "medium" if score >= med else "low"
        imp = m.meta.get("feature_importance", {})
        last = df.iloc[-1]
        top = sorted(((f, imp.get(f"{f}_last", 0) + imp.get(f"{f}_mean", 0) + imp.get(f"{f}_slope", 0)) for f in BASE_FEATURES),
                     key=lambda t: -t[1])[:3]
        category = FAMILY.get(top[0][0], "failure") if top and top[0][1] > 0 else "failure"
        out.append(PredictResult(
            server_id=w.server_id, category=category, risk_level=risk, probability=round(score, 4) if calibrated else None,
            calibrated=calibrated, horizon_minutes=trained_horizon,
            top_features=[{"feature": f, "importance": round(v, 4), "last": None if np.isnan(last[f]) else float(last[f])} for f, v in top],
            explanation=f"{m.name} {m.version}: risk {risk} of a critical incident within {trained_horizon} min"
                        + ("" if calibrated else " (uncalibrated score - category only)")))
    return PredictOut(model_name=m.name, model_version=m.version, predictions=out)


# ------------------------------------------------------------------ endpoints
@app.get("/health", dependencies=[Depends(require_key)])
def health():
    return {"status": "ok", "service": "vorzex-ml", "version": VERSION, "uptime_s": round(time.time() - STARTED),
            "time": datetime.now(timezone.utc).isoformat(),
            "models": [m.describe() for m in MODELS.values() if m is not None],
            "missing": [k for k, m in MODELS.items() if m is None]}


@app.post("/reload", dependencies=[Depends(require_key)])
def reload():
    reload_models()
    return health()


@app.post("/detect-anomaly", response_model=DetectOut, dependencies=[Depends(require_key)])
def detect(body: DetectIn):
    m = need("anomaly")
    df = sample_frame([s.features.model_dump() for s in body.samples])
    scores = m.pipeline.decision_function(df[BASE_FEATURES])
    flags = m.pipeline.predict(df[BASE_FEATURES]) == -1
    results = [DetectResult(server_id=s.server_id, ts=s.ts, is_anomaly=bool(f), score=round(float(sc), 4),
                            contributing=_contrib(m, df.iloc[[i]][BASE_FEATURES]))
               for i, (s, sc, f) in enumerate(zip(body.samples, scores, flags))]
    return DetectOut(model_name=m.name, model_version=m.version, results=results)


@app.post("/predict-failure", response_model=PredictOut, dependencies=[Depends(require_key)])
def predict(body: PredictIn):
    return _predict_windows(body.windows, body.horizon_minutes)


@app.post("/classify-issue", dependencies=[Depends(require_key)])
def classify(body: ClassifyIn):
    m = need("classifier")
    df = sample_frame([body.features.model_dump()])
    proba = m.pipeline.predict_proba(df[BASE_FEATURES])[0]
    idx = int(np.argmax(proba))
    calibrated = bool(m.meta.get("calibrated"))
    return {"label": str(m.pipeline.classes_[idx]), "confidence": round(float(proba[idx]), 4) if calibrated else None,
            "model_name": m.name, "model_version": m.version}


@app.post("/analyse-infrastructure", dependencies=[Depends(require_key)])
def analyse(body: AnalyseIn):
    df = sample_frame([s.model_dump() for s in body.samples])
    summary = {f: {"last": None if np.isnan(df[f].iloc[-1]) else float(df[f].iloc[-1]),
                   "mean": None if df[f].isna().all() else round(float(df[f].mean()), 3),
                   "max": None if df[f].isna().all() else float(df[f].max())} for f in BASE_FEATURES}
    out = {"server_id": body.server_id, "summary": summary, "anomaly": None, "prediction": None, "notes": []}
    if MODELS.get("anomaly"):
        m = MODELS["anomaly"]
        sc = m.pipeline.decision_function(df[BASE_FEATURES])
        out["anomaly"] = {"model_version": m.version, "anomalous_samples": int((m.pipeline.predict(df[BASE_FEATURES]) == -1).sum()),
                          "min_score": round(float(sc.min()), 4)}
    else:
        out["notes"].append("anomaly model not trained")
    if MODELS.get("failure"):
        out["prediction"] = _predict_windows([Window(server_id=body.server_id, samples=body.samples)], 60).predictions[0].model_dump()
    else:
        out["notes"].append("failure model not trained")
    return out


@app.post("/get-recommendations", dependencies=[Depends(require_key)])
def recommendations(body: RecIn):
    if body.issue not in KB:
        raise HTTPException(404, f"No curated recommendations for '{body.issue}'. Known: {sorted(KB)}")
    return {"issue": body.issue, "recommendations": KB[body.issue], "source": "curated knowledge base"}


@app.get("/evaluation", dependencies=[Depends(require_key)])
def evaluation():
    return {k: ({"model": m.name, "version": m.version, "metrics": m.meta.get("metrics", {}),
                 "evaluated_on": m.meta.get("evaluation_note", "")} if m else None) for k, m in MODELS.items()}
