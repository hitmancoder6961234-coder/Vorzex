# Deploying Vorzex (Docker + Cloudflare Tunnel)

Images are built by GitHub Actions on every push to `main` and published to GHCR:

* `ghcr.io/hitmancoder6961234-coder/vorzex-backend:latest`
* `ghcr.io/hitmancoder6961234-coder/vorzex-frontend:latest`
* `ghcr.io/hitmancoder6961234-coder/vorzex-ml:latest` (for the laptop)

## 1. Server: folder and compose file

```bash
mkdir -p ~/vorzex && cd ~/vorzex
curl -fsSLo docker-compose.yml https://raw.githubusercontent.com/hitmancoder6961234-coder/Vorzex/main/docker-compose.yml
chmod 600 docker-compose.yml
nano docker-compose.yml        # replace every CHANGE_ME value (see below)
```

Generate random values with `openssl rand -hex 32`:

| Key | Where |
|---|---|
| `x-db-password` (top of file) | used by both the DB and the backend |
| `SECRET_KEY` | backend (sessions + encryption of the ML API key) |
| `ADMIN_PASSWORD` | first administrator login (change it again in the UI) |
| `LOG_INGEST_TOKEN` | only needed if you push logs to `/api/ingest/logs` |

## 2. Start

```bash
docker network inspect proxy >/dev/null   # must exist (shared with cloudflared)
docker compose pull
docker compose up -d
docker compose ps                          # init = exited 0, others running/healthy
docker compose logs -f vorzex-backend      # "scheduler started"
```

Data is stored in `~/vorzex/data/` (postgres, prometheus, prom-targets, alert-reports) — back up this folder.

## 3. Cloudflare Tunnel public hostname

In Cloudflare Zero Trust → *Networks → Tunnels →* your tunnel → *Public Hostname → Add*:

* Subdomain `vorzex`, domain `opscloud.eu.cc`
* Service type `HTTP`, URL `vorzex-web:8080`

`cloudflared` and `vorzex-web` share the external `proxy` network, so the tunnel reaches the container by name.
HTTPS is terminated by Cloudflare. Open `https://vorzex.opscloud.eu.cc` and sign in as `admin`.

The Traefik labels are included as requested; they are only used if Traefik serves this hostname.

## 4. ML laptop (Environment B)

```bash
mkdir vorzex-ml && cd vorzex-ml && mkdir ml-models
# copy docker-compose.yml here, set ML_API_KEY under vorzex-ml, then:
docker compose --profile ml up -d vorzex-ml           # listens on 127.0.0.1:8001
cloudflared tunnel --url http://localhost:8001        # free quick tunnel -> https://xxxx.trycloudflare.com
```

In Vorzex → **AI Model API**: paste the HTTPS URL and the same API key → *Save* → *Connect*.
When the laptop is off, Vorzex shows *ML Service Unavailable* and keeps monitoring.

## 5. Monitoring more servers

On each extra Linux server run Node Exporter and make port 9100 reachable from the Vorzex host only, then register
it in **Server Management** with target `IP:9100`. Prometheus discovers it automatically (no restart).

## Updating

```bash
cd ~/vorzex && docker compose pull && docker compose up -d
```
