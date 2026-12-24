"""Curated diagnostic knowledge base: root-cause labels and advisory recommendations.

Recommendations are only produced from this list, never generated free-form, so the
platform cannot invent actions. Nothing here is executed automatically.
"""

CAUSES: dict[str, dict] = {
    "process_cpu": {
        "label": "One process using most of the CPU",
        "action": "Look at the process named in the evidence: what is it doing and why now? Check its logs, "
                  "`ps -o pid,etime,args -p <PID>`, recent deployments, cron jobs or batch work. Limit it "
                  "(`nice`, systemd `CPUQuota=`, container CPU limits) or stop it only if it is not expected.",
        "benefit": "Gives CPU back to the rest of the system and shows whether the load is expected work or a fault.",
        "risk": "Stopping a process can interrupt legitimate work (backups, builds, reports); confirm what it is first.",
    },
    "process_memory": {
        "label": "One process using most of the memory",
        "action": "Look at the process named in the evidence: check whether its memory keeps growing (a leak) or "
                  "is expected for its workload (`ps -o pid,etime,rss,args -p <PID>`, its logs, recent changes). "
                  "Set a memory limit or restart it in a quiet period if it is leaking.",
        "benefit": "Prevents swapping and out-of-memory kills of other services.",
        "risk": "A restart frees memory but drops in-flight work, and a leak comes back until the code is fixed.",
    },
    "memory_exhaustion": {
        "label": "Memory exhaustion / memory pressure",
        "action": "Identify the processes or containers using the most memory (e.g. `ps aux --sort=-rss | head`, "
                  "`docker stats --no-stream`), check for leaks or unbounded caches, and set container memory limits.",
        "benefit": "Prevents OOM kills and swap thrashing that slow or crash services.",
        "risk": "Restarting a leaking service clears memory but interrupts its requests; limits that are too low cause OOM kills.",
    },
    "disk_saturation": {
        "label": "Disk capacity saturation",
        "action": "Review storage usage (`du -xh / --max-depth=2 | sort -h | tail`, `docker system df`), rotate or "
                  "compress logs, prune unused images/volumes, or extend the volume.",
        "benefit": "Avoids write failures (`No space left on device`) and database corruption.",
        "risk": "Pruning removes data permanently - confirm backups before deleting volumes.",
    },
    "cpu_saturation": {
        "label": "CPU saturation",
        "action": "Find the top CPU consumers (`top -o %CPU`, `docker stats`), check for runaway or unexpected "
                  "processes, and consider scaling out or adding CPU limits.",
        "benefit": "Restores scheduling headroom and request latency.",
        "risk": "Killing an unknown process may stop legitimate work; investigate before terminating.",
    },
    "db_connection_saturation": {
        "label": "Database connection saturation",
        "action": "Inspect database connection limits and active sessions (e.g. `SELECT count(*) FROM pg_stat_activity`), "
                  "check application pool sizes and long-running queries.",
        "benefit": "Removes connection-timeout errors for every service sharing the database.",
        "risk": "Raising max_connections increases memory use on the database host.",
    },
    "dependency_failure": {
        "label": "Upstream dependency failure",
        "action": "Investigate the failing upstream component first; dependent services usually recover once it does. "
                  "Check its logs, health endpoint and recent changes.",
        "benefit": "Fixes the source instead of the symptoms on every dependent service.",
        "risk": "Restarting a shared dependency affects all of its dependents at once.",
    },
    "network_issue": {
        "label": "Network connectivity problem",
        "action": "Check interface errors (`ip -s link`), DNS resolution, firewall changes and reachability of "
                  "dependencies (`curl -v`, `ss -s`).",
        "benefit": "Restores communication between services.",
        "risk": "Firewall or routing changes can lock out remote access - keep a console session open.",
    },
    "app_degradation": {
        "label": "Application latency degradation",
        "action": "Examine application and dependency latency: recent deployments, slow endpoints, and response "
                  "times of the services it calls.",
        "benefit": "Targets the actual slow component instead of adding resources blindly.",
        "risk": "Rolling back a deployment may also revert needed fixes.",
    },
    "host_unreachable": {
        "label": "Host or exporter unreachable",
        "action": "Verify the host is running and that the node exporter on the registered target is reachable "
                  "from Prometheus (`curl http://<target>/metrics`).",
        "benefit": "Restores visibility; without it no other diagnosis is possible.",
        "risk": "None from checking; rebooting a host interrupts every service on it.",
    },
    "monitoring_failure": {
        "label": "Monitoring pipeline failure (not an infrastructure fault)",
        "action": "Check the Prometheus container and the Vorzex collector; infrastructure may be healthy.",
        "benefit": "Separates a failure of the monitoring system from a failure of the infrastructure.",
        "risk": "None.",
    },
}

# Generic, finding-level guidance (used for prediction/anomaly driven recommendations)
FINDING_TO_CAUSE = {
    "cpu_pct": "cpu_saturation", "load1": "cpu_saturation",
    "mem_pct": "memory_exhaustion", "swap_pct": "memory_exhaustion",
    "disk_pct": "disk_saturation", "disk_read_bps": "disk_saturation", "disk_write_bps": "disk_saturation",
    "net_in_bps": "network_issue", "net_out_bps": "network_issue", "net_err_ps": "network_issue",
    "tcp_conns": "network_issue", "resp_ms": "app_degradation", "err_rate": "app_degradation",
    "memory_exhaustion": "memory_exhaustion", "disk_capacity": "disk_saturation",
    "resource_saturation": "cpu_saturation", "service_degradation": "app_degradation",
    "application_failure": "app_degradation",
}
