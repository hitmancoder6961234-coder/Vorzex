#!/usr/bin/env bash
# Vorzex Monitoring Agent installer (Ubuntu, Debian, Fedora, RHEL/Rocky/Alma, openSUSE; needs systemd).
#   sudo bash vorzex-install.sh --server-id 12                 # asks for the token (hidden)
#   sudo bash vorzex-install.sh --server-id 12 --token vzx_... # non-interactive
#   sudo bash vorzex-install.sh --uninstall
set -euo pipefail

VORZEX_URL="${VORZEX_URL:-__VORZEX_URL__}"
SERVER_ID=""; TOKEN="${VORZEX_TOKEN:-}"; ACTION=install
INSTALL_DIR=/opt/vorzex-agent; CONF_DIR=/etc/vorzex-agent; UNIT=/etc/systemd/system/vorzex-agent.service; SVC_USER=vorzex-agent

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m ok\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --server-id) SERVER_ID="${2:-}"; shift 2 ;;
    --token) TOKEN="${2:-}"; shift 2 ;;
    --url) VORZEX_URL="${2:-}"; shift 2 ;;
    --uninstall) ACTION=uninstall; shift ;;
    -h|--help) sed -n '2,5p' "$0"; exit 0 ;;
    *) die "unknown option $1" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "run with sudo"
command -v systemctl >/dev/null || die "systemd is required"

if [ "$ACTION" = uninstall ]; then
  say "Removing the Vorzex agent"
  systemctl disable --now vorzex-agent 2>/dev/null || true
  rm -f "$UNIT"; systemctl daemon-reload
  rm -rf "$INSTALL_DIR" "$CONF_DIR" /var/lib/vorzex-agent
  id "$SVC_USER" >/dev/null 2>&1 && userdel "$SVC_USER" 2>/dev/null || true
  ok "removed"; exit 0
fi

[[ "$SERVER_ID" =~ ^[0-9]+$ ]] || die "--server-id <number> is required (shown in Vorzex after adding the server)"
[[ "$VORZEX_URL" =~ ^https?:// ]] || die "--url https://your-vorzex-address is required"
if [ -z "$TOKEN" ]; then
  [ -r /dev/tty ] || die "pass --token (no terminal to ask for it)"
  printf 'Paste the agent token for server %s (input hidden): ' "$SERVER_ID" > /dev/tty
  IFS= read -rs TOKEN < /dev/tty; echo > /dev/tty
fi
[[ "$TOKEN" =~ ^vzx_[A-Za-z0-9_-]{20,}$ ]] || die "that does not look like a Vorzex agent token (vzx_...)"

say "Checking prerequisites"
if ! command -v python3 >/dev/null || ! python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 6) else 1)'; then
  say "Installing python3"
  if command -v apt-get >/dev/null; then apt-get update -qq && apt-get install -y -qq python3
  elif command -v dnf >/dev/null; then dnf install -y -q python3
  elif command -v yum >/dev/null; then yum install -y -q python3
  elif command -v zypper >/dev/null; then zypper -q install -y python3
  else die "install python3 (3.6 or newer) and run this again"; fi
fi
ok "python $(python3 -c 'import platform; print(platform.python_version())')"
fetch() { if command -v curl >/dev/null; then curl -fsSL "$1" -o "$2"; else wget -qO "$2" "$1"; fi; }

say "Installing the agent to $INSTALL_DIR"
mkdir -p "$INSTALL_DIR" "$CONF_DIR"
fetch "$VORZEX_URL/api/v1/agent/vorzex-agent.py" "$INSTALL_DIR/vorzex_agent.py.new"
python3 -m py_compile "$INSTALL_DIR/vorzex_agent.py.new" || die "downloaded agent is damaged"
mv "$INSTALL_DIR/vorzex_agent.py.new" "$INSTALL_DIR/vorzex_agent.py"
rm -rf "$INSTALL_DIR/__pycache__"
chmod 755 "$INSTALL_DIR/vorzex_agent.py"
ok "agent $(python3 "$INSTALL_DIR/vorzex_agent.py" --version)"

say "Creating the service account (read-only access)"
id "$SVC_USER" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$SVC_USER"
GROUPS_EXTRA=""
for g in systemd-journal adm; do getent group "$g" >/dev/null && GROUPS_EXTRA="$GROUPS_EXTRA $g"; done

umask 077
cat > "$CONF_DIR/agent.conf" <<CONF
VORZEX_URL=$VORZEX_URL
VORZEX_SERVER_ID=$SERVER_ID
VORZEX_TOKEN=$TOKEN
CONF
chown root:"$SVC_USER" "$CONF_DIR/agent.conf"; chmod 640 "$CONF_DIR/agent.conf"
umask 022

cat > "$UNIT" <<UNITFILE
[Unit]
Description=Vorzex Monitoring Agent
Documentation=$VORZEX_URL
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=600
StartLimitBurst=10

[Service]
User=$SVC_USER
SupplementaryGroups=$GROUPS_EXTRA
ExecStart=/usr/bin/env python3 $INSTALL_DIR/vorzex_agent.py
Restart=on-failure
RestartSec=15
StateDirectory=vorzex-agent
Environment=VORZEX_STATE_DIR=/var/lib/vorzex-agent PYTHONDONTWRITEBYTECODE=1
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
MemoryMax=64M
CPUQuota=10%
Nice=10

[Install]
WantedBy=multi-user.target
UNITFILE

say "Starting the service"
systemctl daemon-reload
systemctl enable --now vorzex-agent >/dev/null
systemctl restart vorzex-agent
sleep 5
if systemctl is-active --quiet vorzex-agent; then
  ok "vorzex-agent is running"
  journalctl -u vorzex-agent -n 5 --no-pager 2>/dev/null || true
  echo
  echo "Go back to Vorzex: this server changes to Connected within a minute."
  echo "Status:    systemctl status vorzex-agent"
  echo "Logs:      journalctl -u vorzex-agent -f"
  echo "Uninstall: sudo bash $0 --uninstall"
else
  journalctl -u vorzex-agent -n 30 --no-pager || true
  die "the agent did not start - see the log above"
fi
