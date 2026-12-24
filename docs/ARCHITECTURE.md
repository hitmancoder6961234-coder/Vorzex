# Architecture

```
            Environment A — main cloud server (docker-compose.yml)                         Environment B — ML laptop
 ┌──────────────────────────────────────────────────────────────────────────┐         ┌───────────────────────────────┐
 │ vorzex-web (nginx + React)  ──/api──▶  vorzex-backend (FastAPI)            │  HTTPS  │ vorzex-ml (FastAPI)           │
 │                                        ├─ health loop   (60 s, cheap)      │ X-API-  │  /health /detect-anomaly      │
 │                                        ├─ routine loop  (5 min default)    │  Key    │  /predict-failure /classify…  │
 │                                        ├─ baseline detector, trend forecast├────────▶│  Isolation Forest, RF/XGBoost │
 │                                        ├─ alerts → incidents → RCA engine  │         │  versioned artefacts (models/)│
 │                                        └─ reports: data/alert-reports/…    │         └───────────────────────────────┘
 │ vorzex-prometheus ◀── file_sd targets written by backend                   │
 │     └─ scrapes node-exporter on each registered server (host:9100)         │
 │ vorzex-db (PostgreSQL) — telemetry, anomalies, incidents, evidence, audit  │
 └──────────────────────────────────────────────────────────────────────────┘
```

* **Routine vs critical:** routine samples follow the configured interval (5/10/15/30/60/120 min); the 60-second
  health loop checks `up`, critical thresholds and service probes and opens an incident + investigation
  immediately. ML inference is batched once per routine cycle.
* **ML offline:** monitoring continues; ML calls are queued (`ml_jobs`) for up to 1 h and processed when the laptop
  is back, otherwise expired. Nothing is fabricated.
* **Anomaly ≠ prediction ≠ root cause:** separate tables, modules and pages.
* **RCA:** rules + metric correlation + logs + events + dependency graph + (optional) ML classification. Each cause
  references evidence rows; ML alone cannot create a cause; only an administrator can mark a cause *confirmed*.
* **Persistence:** the database is the source of truth; every incident is also written to
  `data/alert-reports/YYYY/MM/INC-xxxxxx/{alert,investigation,evidence}.json`. A failed write is flagged and can be
  retried from the UI.
