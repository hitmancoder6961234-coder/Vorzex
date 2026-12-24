# Vorzex — Predictive Cloud Infrastructure Intelligence & Automated Root Cause Analysis

**Monitor. Predict. Investigate. Prevent.** A student prototype that combines Cloud Computing, Data Science and
Machine Learning: it monitors Linux servers and Docker hosts, detects abnormal behaviour, estimates failure risk,
investigates probable root causes with evidence, maps service dependencies and produces advisory recommendations.

| Part | Tech | Folder |
|---|---|---|
| Web UI (desktop + mobile, dark/light) | React 19, Vite, Tailwind CSS 4, Recharts, React Flow | `frontend/` |
| Main backend | Python 3.12, FastAPI, SQLAlchemy 2, Alembic, APScheduler | `backend/` |
| Monitoring | Prometheus + Node Exporter (file-based service discovery) | `docker-compose.yml` |
| Database | PostgreSQL 16 (SQLite for local dev/tests) | — |
| ML service (runs on a separate laptop) | FastAPI, scikit-learn (Isolation Forest, Random Forest), XGBoost | `ml-service/` |
| CI/CD | GitHub Actions → GHCR images | `.github/workflows/` |

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design, and [docs/DEPLOY.md](docs/DEPLOY.md) for the
server + Cloudflare Tunnel deployment.

## Implementation status

| Module | Status |
|---|---|
| Login, logout, bcrypt passwords, httpOnly session cookie, rate-limited login, roles (admin/viewer), user management | Implemented · tested |
| Dashboard (status cards, CPU/RAM/disk/network/response/error charts, time filters incl. custom range) | Implemented · checked in browser |
| Server management (register/edit/remove, per-server interval, Prometheus target discovery) | Implemented · tested |
| Monitoring interval: 5 min default, predefined options only, applied without restart | Implemented · tested |
| Separate 60 s health loop: `up`, critical thresholds, HTTP service probes, immediate investigation | Implemented |
| Anomaly detection — robust baseline (median/MAD, min deltas, time-of-day context) on the main server | Implemented · tested |
| Anomaly detection — Isolation Forest on the ML laptop (batched per cycle) | Implemented · tested (ML service) |
| Failure prediction — RF/XGBoost on the ML laptop; probabilities only when calibrated | Implemented · tested (ML service) |
| Capacity forecast — linear trend (labelled *statistical*, not ML) | Implemented · tested |
| Root cause analysis — 10-step evidence-based engine, confidence Confirmed/Probable/Suspected/Unknown | Implemented · tested |
| Service dependency map + impact / propagation analysis (manual configuration) | Implemented · tested |
| Alerts (de-duplication), incidents (6 statuses), persistent JSON reports with retry | Implemented · tested |
| Recommendations (curated knowledge base, approval workflow, no auto-remediation) | Implemented |
| AI Model API: URL/key (encrypted), connect/disconnect, health, model registry, API tester, activity log, offline queue | Implemented · tested |
| Model evaluation from recorded controlled experiments; monitoring overhead | Implemented (needs real experiments for numbers) |
| Historical analytics, performance reports (CSV / print) | Implemented |
| Notifications (in-app; optional SMTP e-mail) | Implemented (e-mail untested without an SMTP server) |
| Audit logs, data management (retention, cleanup, DB size, storage, demo data, training export) | Implemented |
| Platform self-monitoring (DB, backend, Prometheus, scheduler, collector, ML API, storage) | Implemented |
| Log ingestion API for agents (`POST /api/ingest/logs`, token) | Implemented (no shipping agent included) |
| Automatic dependency discovery, ML root-cause classifier training script, automated remediation | **Not implemented** (out of scope / planned) |

**Demo data** (Data Management → Load demo data) creates three servers tagged **DEMO DATA** with 7 days of synthetic
telemetry and two scenarios (memory leak, database connection saturation), then runs the *real* detection, alerting
and investigation pipeline over it. It is never used for ML training and can be removed in one click.

## Local development

```bash
# backend (SQLite, no Prometheus needed)
cd backend && python -m venv .venv && .venv/Scripts/pip install -r requirements-dev.txt   # Linux/macOS: .venv/bin/pip
ADMIN_PASSWORD='Local-Admin-2026' .venv/Scripts/python -m uvicorn app.main:app --port 8000
.venv/Scripts/python -m pytest -q

# frontend (proxies /api to :8000)
cd frontend && npm install && npm run dev        # http://localhost:5173
npm test && npm run build

# ML service (laptop)
cd ml-service && python -m venv .venv && .venv/Scripts/pip install -r requirements-dev.txt
ML_API_KEY='choose-a-long-key' .venv/Scripts/python -m uvicorn app.main:app --port 8001
.venv/Scripts/python -m pytest -q
```

API documentation (OpenAPI/Swagger) is served by the backend at `/api/docs`; the ML service at `/docs`.

## Training the models (on the laptop)

1. In Vorzex: run controlled experiments (`experiments/`), record them under **Model Evaluation**.
2. **Data Management → Training export** downloads `vorzex-telemetry.csv` (real telemetry + ground-truth labels).
3. On the laptop:
   ```bash
   cd ml-service
   python -m train.train_anomaly --csv vorzex-telemetry.csv     # Isolation Forest
   python -m train.train_failure --csv vorzex-telemetry.csv     # RF vs XGBoost, time-ordered split
   ```
   The scripts refuse to train without enough data/positive labels. Artefacts are versioned in `ml-service/models/`.
4. Restart the ML service (or `POST /reload`). Vorzex picks the new versions up at the next health check.

## Security notes

* Change every `CHANGE_ME` value in `docker-compose.yml` before the first start (the repository is public).
* The ML API key never reaches the browser; it is stored encrypted and added by the backend.
* No paid cloud services are required. Recommendations are advisory; Vorzex never changes infrastructure.
