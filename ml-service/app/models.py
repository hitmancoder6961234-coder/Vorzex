"""Loading of versioned model artefacts produced by the train/ scripts."""
from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path

import joblib


@dataclass
class LoadedModel:
    kind: str
    name: str
    version: str
    algorithm: str
    pipeline: object
    meta: dict = field(default_factory=dict)

    def describe(self) -> dict:
        return {"name": self.name, "kind": self.kind, "version": self.version, "algorithm": self.algorithm,
                "loaded": True, "calibrated": bool(self.meta.get("calibrated")),
                "trained_at": self.meta.get("trained_at", ""), "features": self.meta.get("features", []),
                "metrics": self.meta.get("metrics", {}), "training_rows": self.meta.get("training_rows")}


def latest_version_dir(root: Path) -> Path | None:
    if not root.exists():
        return None
    versions = sorted([p for p in root.iterdir() if (p / "model.joblib").exists() and (p / "meta.json").exists()])
    return versions[-1] if versions else None


def load(models_dir: str, kind: str) -> LoadedModel | None:
    d = latest_version_dir(Path(models_dir) / kind)
    if d is None:
        return None
    meta = json.loads((d / "meta.json").read_text())
    return LoadedModel(kind=kind, name=meta.get("name", kind), version=meta.get("version", d.name),
                       algorithm=meta.get("algorithm", ""), pipeline=joblib.load(d / "model.joblib"), meta=meta)


def save(models_dir: str, kind: str, version: str, pipeline, meta: dict) -> Path:
    d = Path(models_dir) / kind / version
    os.makedirs(d, exist_ok=True)
    joblib.dump(pipeline, d / "model.joblib")
    (d / "meta.json").write_text(json.dumps(meta, indent=2, default=str))
    return d
