# J.A.R. Compute — Coordinator Deployment Guide (Cloudflare Tunnel + Tailscale)

This follows the exact same security pattern as `website_setup/corporate/tools/transcription-server/`:

```text
Volunteer PC (macOS / Win / Linux)
   ── Outbound HTTPS only ──▶ Cloudflare Tunnel (compute.jar-medical.tech)
                                      │
                                      ▼
                            Coordinator: 127.0.0.1:8443  (Public Worker API)
                            Coordinator: <tailscale-ip>:8444 (Private Research Admin UI)
                                      ▲
                                      │
                  J.A.R. Team (over private Tailscale tailnet ONLY)
```

Volunteers **never** join your Tailscale network, never open a port, and never need a Tailscale account. Meanwhile, your team reaches the Admin UI, launches new signed training campaigns, and downloads trained weights privately over Tailscale.

---

## 1. Prepare the Server (Ubuntu 24.04)

```bash
sudo apt update && sudo apt install -y nodejs npm gcc
sudo useradd --system --home /opt/jar-compute --create-home --shell /usr/sbin/nologin jarcompute
```

Copy this repository to `/opt/jar-compute`, install dev dependencies to compile the WASI kernel, and generate the Ed25519 signing keypair:

```bash
cd /opt/jar-compute
sudo -u jarcompute npm install --no-audit --no-fund
sudo -u jarcompute npm run build:wasm
sudo -u jarcompute npm run keygen
```

> [!IMPORTANT]
> `coordinator/keys/private.pem` must **never** be committed or shared.
> Commit the generated `shared/trusted-public-key.mjs` BEFORE tagging a desktop app release so every downloaded app verifies jobs against your production public key.

---

## 2. Bind Private Admin UI to Tailscale Only

Find your server's Tailscale IPv4 address:

```bash
tailscale ip -4
# Example: 100.64.12.34
```

Create `/etc/jar-compute.env` (readable only by root):

```ini
WORKER_HOST=127.0.0.1
WORKER_PORT=8443
ADMIN_HOST=100.64.12.34
ADMIN_PORT=8444
```

Create `/etc/systemd/system/jar-compute-coordinator.service`:

```ini
[Unit]
Description=J.A.R. Compute Scientific Research Coordinator
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
Type=simple
User=jarcompute
WorkingDirectory=/opt/jar-compute
EnvironmentFile=/etc/jar-compute.env
ExecStart=/usr/bin/node /opt/jar-compute/coordinator/server.mjs
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/jar-compute/coordinator/keys

[Install]
WantedBy=multi-user.target
```

Enable and verify:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now jar-compute-coordinator
curl http://127.0.0.1:8443/health
```

From any team laptop on Tailscale, open: `http://100.64.12.34:8444/` (or use Tailscale MagicDNS, e.g. `http://jar-server:8444/`).

---

## 3. Expose ONLY the Worker API via Cloudflare Tunnel

In Cloudflare Zero Trust → Networks → Tunnels → add a Public Hostname:

- **Subdomain:** `compute`
- **Domain:** `jar-medical.tech`
- **Type:** `HTTP`
- **URL:** `127.0.0.1:8443`

Verify publicly:

```bash
curl https://compute.jar-medical.tech/health
curl https://compute.jar-medical.tech/v1/stats
```

Port `8444` (the Admin Dashboard) is **never** mapped in Cloudflare Tunnel and stays reachable strictly over Tailscale.

---

## 4. Publishing Cross-Platform Installers (GitHub Actions)

1. Push `jar-compute` to `https://github.com/JAR-medical/jar-compute`.
2. (Recommended for zero-warning 3-click install) Add GitHub Actions repository secrets:
   - macOS: `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`
   - Windows: `CSC_LINK` / `CSC_KEY_PASSWORD` (or Azure Trusted Signing)
3. Tag a release:
   ```bash
   git tag v1.0.0 && git push origin v1.0.0
   ```
4. `.github/workflows/release.yml` automatically builds `.dmg` (Apple Silicon + Intel), `.exe` (Windows x64), `.AppImage` & `.deb` (Linux x64/arm64), plus `SHA256SUMS.txt`, and publishes them to `https://github.com/JAR-medical/jar-compute/releases/latest` — which `jar-medical.tech/get-involved.html` links to directly.
