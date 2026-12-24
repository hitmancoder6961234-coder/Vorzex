"""Curated recommendations returned by /get-recommendations. Never generated free-form."""
KB = {
    "memory_exhaustion": ["Investigate memory-consuming processes and containers.",
                          "Check for leaks or unbounded caches; set container memory limits."],
    "disk_capacity": ["Review storage usage and capacity.", "Rotate/compress logs and prune unused Docker data."],
    "disk_saturation": ["Review storage usage and capacity.", "Rotate/compress logs and prune unused Docker data."],
    "resource_saturation": ["Identify the top CPU/IO consumers.", "Consider scaling out or adding resource limits."],
    "db_connection_saturation": ["Inspect database connection limits and pool sizes.", "Look for long-running queries."],
    "service_degradation": ["Examine application and dependency latency.", "Check recent deployments."],
    "application_failure": ["Inspect application error logs.", "Check health of upstream dependencies."],
    "network_issue": ["Check interface errors, DNS and firewall changes."],
}
