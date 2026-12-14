#!/usr/bin/env bash
# One-command Ubuntu 24.04 deployment for the J.A.R. Compute Coordinator.
#
# Sets up:
#   - Dedicated unprivileged system user `jarcompute`
#   - Compiled WASI trainer + Ed25519 signing keypair (kept in /opt/jar-compute/coordinator/keys/private.pem)
#   - Public Worker API bound to 127.0.0.1:8443 (expose ONLY this via Cloudflare Tunnel -> compute.jar-medical.tech)
#   - Private Researcher Admin Dashboard bound to your Tailscale IPv4 on :8444 (or 127.0.0.1 if Tailscale absent)
#   - Hardened systemd unit `jar-compute-coordinator.service`
#
# Run on your Ubuntu compute server:
#   sudo bash deploy/setup-coordinator-ubuntu.sh

set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run with sudo: sudo bash $0" >&2
  exit 1
fi

INSTALL_DIR="/opt/jar-compute"
REPO_URL="https://github.com/JAR-medical/jar-compute.git"

echo "==> Installing prerequisites (nodejs, npm, git, gcc)"
apt-get update -qq
apt-get install -y -qq nodejs npm git gcc curl

if ! id -u jarcompute >/dev/null 2>&1; then
  useradd --system --home "$INSTALL_DIR" --create-home --shell /usr/sbin/nologin jarcompute
fi

if [ -d "$INSTALL_DIR/.git" ]; then
  echo "==> Updating existing checkout in $INSTALL_DIR"
  sudo -u jarcompute git -C "$INSTALL_DIR" pull --ff-only
else
  echo "==> Cloning $REPO_URL into $INSTALL_DIR"
  rm -rf "$INSTALL_DIR"
  sudo -u jarcompute git clone "$REPO_URL" "$INSTALL_DIR"
fi

echo "==> Installing dependencies & compiling WASI neural-network trainer"
sudo -u jarcompute bash -c "cd '$INSTALL_DIR' && npm install --no-audit --no-fund && npm run build:wasm"

if [ ! -f "$INSTALL_DIR/coordinator/keys/private.pem" ]; then
  echo "==> Generating Ed25519 signing keypair"
  sudo -u jarcompute bash -c "cd '$INSTALL_DIR' && npm run keygen"
  echo ""
  echo "IMPORTANT: Commit $INSTALL_DIR/shared/trusted-public-key.mjs back to JAR-medical/jar-compute"
  echo "and tag a release so all downloaded volunteer apps trust THIS server's Ed25519 key!"
  echo ""
fi

TAILSCALE_IP=""
if command -v tailscale >/dev/null 2>&1; then
  TAILSCALE_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
fi
ADMIN_BIND="${TAILSCALE_IP:-127.0.0.1}"

cat >/etc/jar-compute.env <<EOF
WORKER_HOST=127.0.0.1
WORKER_PORT=8443
ADMIN_HOST=${ADMIN_BIND}
ADMIN_PORT=8444
EOF
chmod 600 /etc/jar-compute.env

cat >/etc/systemd/system/jar-compute-coordinator.service <<EOF
[Unit]
Description=J.A.R. Compute Scientific Research Coordinator
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
Type=simple
User=jarcompute
WorkingDirectory=${INSTALL_DIR}
EnvironmentFile=/etc/jar-compute.env
ExecStart=/usr/bin/node ${INSTALL_DIR}/coordinator/server.mjs
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=${INSTALL_DIR}/coordinator/keys

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now jar-compute-coordinator
sleep 2

echo "==> Verifying local Worker API health:"
curl -fsS http://127.0.0.1:8443/health && echo ""
echo ""
echo "=================================================================="
echo "J.A.R. Compute Coordinator is LIVE!"
echo "  Public Worker API (localhost):  http://127.0.0.1:8443"
echo "  Private Researcher Dashboard:   http://${ADMIN_BIND}:8444"
echo ""
echo "Final manual step in Cloudflare Zero Trust Dashboard:"
echo "  Add Public Hostname:  compute.jar-medical.tech -> http://127.0.0.1:8443"
echo "  (NEVER expose port 8444 — keep it strictly on Tailscale!)"
echo "=================================================================="
