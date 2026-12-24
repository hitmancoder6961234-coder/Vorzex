# Vorzex agent

A small read-only Linux program (`backend/app/agent_files/vorzex_agent.py`, Python 3.6+ standard library only)
that **pushes** a server's data to Vorzex over outbound HTTPS. The monitored server needs no public IP, open
port or tunnel; only the central Vorzex address must be reachable.

## Add a server

1. Vorzex → **Servers → Add server**, choose **Vorzex agent**. Copy the token (shown once).
2. On the server:
   ```bash
   curl -fsSL https://<vorzex>/api/v1/agent/install.sh -o vorzex-install.sh
   sudo bash vorzex-install.sh --server-id <ID>          # asks for the token, hidden
   ```
3. The wizard changes to **Connected** after the first heartbeat (within a minute).

The installer creates a `vorzex-agent` system user (read-only, journal group for error events), stores the
configuration in `/etc/vorzex-agent/agent.conf` (mode 640), and installs a hardened systemd service
(`Restart=on-failure`, `MemoryMax=64M`, `CPUQuota=10%`, `ProtectSystem=strict`). Remove with
`sudo bash vorzex-install.sh --uninstall`.

## What it sends

| Every minute (heartbeat) | Every monitoring interval (report) |
|---|---|
| OS, kernel, architecture, CPU model/cores, memory, disk, interfaces, agent version | CPU (total, per core, I/O wait), load, memory, swap, disk usage and throughput, network throughput / errors / drops, TCP connections, uptime, temperature, pressure (PSI), 5 busiest processes by CPU and by memory (**names only, never command lines**), error events from the systemd journal (failed services, OOM kills, kernel / disk errors) |

## API (`/api/v1/agent`, per-server token)

| Endpoint | Purpose |
|---|---|
| `POST /heartbeat` | proves the agent is alive, sends system info, returns its configuration |
| `POST /metrics` | one report; duplicates and late (buffered) reports are stored safely without re-alerting |
| `GET /config` | interval and what to collect - changed in the dashboard, picked up without reinstalling |
| `GET /install.sh`, `GET /vorzex-agent.py` | public downloads (no secrets) |

Headers: `X-Vorzex-Server: <id>` and `Authorization: Bearer <token>`. Only a SHA-256 of each token is stored; a
token only works for its own server and can be replaced or revoked on the server page. Requests are rate limited.

## Reliability

* Unreachable API: reports are kept in a bounded buffer (288 reports / 4 MB, `/var/lib/vorzex-agent`) and
  delivered when the connection returns.
* Wrong or revoked token: the agent backs off for 5 minutes instead of retrying constantly.
* A metric the machine does not support is skipped and reported as a collection note; the rest still works.
* Offline detection: no contact for 5 minutes (setting `agent_offline_after_s`) → server **offline** + critical
  alert; it returns to **Connected** automatically.

## Command line on the Vorzex server

```bash
docker exec vorzex-backend python -m app.cli register-agent <name> [distro]   # prints ID + token
```
