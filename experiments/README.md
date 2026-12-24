# Controlled experiments (ground truth for evaluation)

Run these on a **monitored test server** (never on production), note the exact start and end time, then record the
experiment in Vorzex → *Model Evaluation → Record experiment* with the matching type and expected root cause.
Evaluation metrics (precision, recall, F1, false-positive rate, lead time, root-cause accuracy) are computed only from
these recorded windows.

| Experiment | Command (Docker) | Expected cause |
|---|---|---|
| CPU stress | `./cpu-stress.sh 600` | `cpu_saturation` |
| Memory pressure | `./memory-pressure.sh 600 1500M` | `memory_exhaustion` |
| Disk exhaustion | `./disk-fill.sh 5G` then `./disk-fill.sh clean` | `disk_saturation` |
| DB connection saturation | `./db-saturation.sh 600` | `db_connection_saturation` |
| Application degradation | point a Vorzex service health URL at `http://<host>:8099/delay/3` while `./slow-app.sh` runs | `app_degradation` |
| Network interruption | `docker network disconnect <net> <container>` for a few minutes | `network_issue` |

Keep the Monitoring interval at 5 minutes and run each experiment for at least 15–20 minutes so several routine
samples fall inside the window.
