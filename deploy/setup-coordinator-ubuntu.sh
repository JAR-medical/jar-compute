#!/usr/bin/env bash
# One-command Ubuntu 22.04/24.04 deployment for the J.A.R. Compute Coordinator
# (Cloudflare Tunnel -> 127.0.0.1:8443 Worker API + Private Tailscale/SSH Admin UI on :8444).
#
# Run on ANY Ubuntu/Debian server over SSH:
#   CLOUDFLARE_TUNNEL_TOKEN="eyJ..." sudo -E bash deploy/setup-coordinator-ubuntu.sh
# (Or run without CLOUDFLARE_TUNNEL_TOKEN to configure cloudflared later.)
#
# Migrating to a different Ubuntu server later:
#   1. Copy /opt/jar-compute/coordinator/keys/{private.pem,public.pem}
#      (and optionally /opt/jar-compute/coordinator/data/state.json) to the new server.
#   2. Run this script with the same CLOUDFLARE_TUNNEL_TOKEN.
#   All volunteer PCs reconnect automatically to https://compute.jar-medical.tech!

set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run with sudo: sudo -E bash $0" >&2
  exit 1
fi

INSTALL_DIR="/opt/jar-compute"
REPO_URL="https://github.com/JAR-medical/jar-compute.git"

echo "==> Installing base packages (git, gcc, curl, ca-certificates)"
apt-get update -qq
apt-get install -y -qq git gcc curl ca-certificates gnupg

# Ensure Node.js >= 20 LTS (Ubuntu 24.04 default apt nodejs is 18.x)
NODE_MAJOR=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
fi
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "==> Installing Node.js 22 LTS from NodeSource"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
fi
echo "==> Node.js version: $(node -v)"

if ! id -u jarcompute >/dev/null 2>&1; then
  useradd --system --home "$INSTALL_DIR" --create-home --shell /usr/sbin/nologin jarcompute
fi

if [ -d "$INSTALL_DIR/.git" ]; then
  echo "==> Updating existing checkout in $INSTALL_DIR"
  chown -R jarcompute:jarcompute "$INSTALL_DIR"
  sudo -u jarcompute git -C "$INSTALL_DIR" pull --ff-only
else
  echo "==> Cloning $REPO_URL into $INSTALL_DIR"
  # Preserve pre-copied keys/data if the operator staged them before running setup
  BACKUP_DIR=""
  if [ -d "$INSTALL_DIR/coordinator/keys" ] || [ -d "$INSTALL_DIR/coordinator/data" ]; then
    BACKUP_DIR="$(mktemp -d)"
    [ -d "$INSTALL_DIR/coordinator/keys" ] && cp -a "$INSTALL_DIR/coordinator/keys" "$BACKUP_DIR/keys"
    [ -d "$INSTALL_DIR/coordinator/data" ] && cp -a "$INSTALL_DIR/coordinator/data" "$BACKUP_DIR/data"
  fi
  rm -rf "$INSTALL_DIR"
  mkdir -p "$INSTALL_DIR"
  chown jarcompute:jarcompute "$INSTALL_DIR"
  sudo -u jarcompute git clone "$REPO_URL" "$INSTALL_DIR"
  if [ -n "$BACKUP_DIR" ]; then
    [ -d "$BACKUP_DIR/keys" ] && cp -a "$BACKUP_DIR/keys/." "$INSTALL_DIR/coordinator/keys/"
    [ -d "$BACKUP_DIR/data" ] && cp -a "$BACKUP_DIR/data/." "$INSTALL_DIR/coordinator/data/"
    rm -rf "$BACKUP_DIR"
  fi
fi

echo "==> Installing dependencies & compiling WASI neural-network trainer (skipping Electron GUI binary)"
sudo -u jarcompute bash -c "cd '$INSTALL_DIR' && ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm install --no-audit --no-fund && npm run build:wasm"

mkdir -p "$INSTALL_DIR/coordinator/keys" "$INSTALL_DIR/coordinator/data"
chown -R jarcompute:jarcompute "$INSTALL_DIR/coordinator/keys" "$INSTALL_DIR/coordinator/data"
chmod 700 "$INSTALL_DIR/coordinator/keys" "$INSTALL_DIR/coordinator/data"

if [ ! -f "$INSTALL_DIR/coordinator/keys/private.pem" ]; then
  echo "==> Generating Ed25519 signing keypair"
  sudo -u jarcompute bash -c "cd '$INSTALL_DIR' && npm run keygen"
  echo ""
  echo "NOTE: To trust already-published desktop apps without rebuilding, copy your"
  echo "existing private.pem + public.pem into $INSTALL_DIR/coordinator/keys/"
  echo "and run: sudo systemctl restart jar-compute-coordinator"
  echo ""
else
  chmod 600 "$INSTALL_DIR/coordinator/keys/private.pem"
fi

TAILSCALE_IP=""
if command -v tailscale >/dev/null 2>&1; then
  TAILSCALE_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
fi
ADMIN_BIND="${ADMIN_HOST:-${TAILSCALE_IP:-127.0.0.1}}"

cat >/etc/jar-compute.env <<EOF
WORKER_HOST=127.0.0.1
WORKER_PORT=8443
ADMIN_HOST=${ADMIN_BIND}
ADMIN_PORT=8444
STATE_FILE=${INSTALL_DIR}/coordinator/data/state.json
AUTO_SEED_CAMPAIGN=false
EOF
chmod 600 /etc/jar-compute.env

cat >/etc/systemd/system/jar-compute-coordinator.service <<EOF
[Unit]
Description=J.A.R. Compute Scientific Research Coordinator
After=network-online.target tailscaled.service
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
User=jarcompute
WorkingDirectory=${INSTALL_DIR}
EnvironmentFile=/etc/jar-compute.env
ExecStart=/usr/bin/node ${INSTALL_DIR}/coordinator/server.mjs
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=${INSTALL_DIR}/coordinator/keys ${INSTALL_DIR}/coordinator/data

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now jar-compute-coordinator
sleep 2

if [ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]; then
  echo "==> Installing & enabling Cloudflare Tunnel (cloudflared) for boot persistence"
  if ! command -v cloudflared >/dev/null 2>&1; then
    ARCH="$(dpkg --print-architecture)"
    curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${ARCH}.deb" -o /tmp/cloudflared.deb
    dpkg -i /tmp/cloudflared.deb
    rm -f /tmp/cloudflared.deb
  fi
  cloudflared service uninstall >/dev/null 2>&1 || true
  cloudflared service install "$CLOUDFLARE_TUNNEL_TOKEN"
  systemctl enable --now cloudflared
fi

echo "==> Verifying local Worker API health:"
curl -fsS http://127.0.0.1:8443/health && echo ""
echo ""
echo "=================================================================="
echo "J.A.R. Compute Coordinator is LIVE & enabled across server reboots!"
echo "  Public Worker API (localhost):  http://127.0.0.1:8443"
echo "  Private Researcher Dashboard:   http://${ADMIN_BIND}:8444"
echo "  Persistent Campaign State:      ${INSTALL_DIR}/coordinator/data/state.json"
echo "  (Or via SSH tunnel: ssh -L 8444:127.0.0.1:8444 <user>@<server>)"
echo ""
echo "In Cloudflare Zero Trust -> Tunnels -> Public Hostname:"
echo "  compute.jar-medical.tech  -->  http://127.0.0.1:8443"
echo "  (NEVER expose port 8444 publicly!)"
echo "=================================================================="
