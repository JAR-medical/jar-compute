# J.A.R. Compute

Cross-platform (**macOS, Windows, Linux**) volunteer scientific computing desktop app and coordinator server for **J.A.R. Medical** research.

## Architecture & Security Guarantees

1. **Informed Consent Gate:** Nothing runs, connects, or registers autostart until the user explicitly agrees on first launch.
2. **Always Under User Control:** Lives in the menu bar / system tray, starts automatically at login after consent (toggleable), pauses on laptop battery, runs at lowest OS scheduling priority, and offers one-click **Stop Current Process** (kills worker & wipes sandbox) and **Postpone** (30m / 1h / 2h / 4h / until tomorrow with auto-resume).
3. **Strict Multi-Layer Isolation (No Access to the Rest of the PC):**
   - **Ed25519 Signed Payloads:** Supervisor verifies every job manifest + WASM SHA-256 + tensor input SHA-256 against J.A.R.'s pinned public key before touching disk.
   - **WebAssembly WASI Capability Sandbox:** Compute kernels are pure `.wasm` modules with only one preopened folder (`/work`), zero env vars, and zero non-WASI imports.
   - **OS Kernel Sandbox (Unprivileged, Zero Docker/Admin Required):**
     - **macOS:** Seatbelt deny-default profile (`(deny network*)`, `(deny process-fork)`, write allowed ONLY inside `job-<uuid>/out`).
     - **Windows:** Non-admin **AppContainer** (`CapabilityCount = 0` → zero network & isolated profile/registry) + **Windows Job Object** (`KILL_ON_JOB_CLOSE`, CPU cap, idle priority).
     - **Linux:** Unprivileged **Landlock LSM** (works on Ubuntu 24.04+ even with restricted user namespaces) + **seccomp-bpf** network socket blocker + `setrlimit` + `nice 19`.
   - **Ephemeral Job Folders:** Each shard runs in its own fresh `sandbox/job-<uuid>/` directory that is immediately deleted on completion, stop, or error.
4. **Tailscale-Friendly Operations:**
   - Volunteer PCs make **outbound HTTPS** calls only (`https://compute.jar-medical.tech` via Cloudflare Tunnel) — zero open ports, unlimited scale, no Tailscale account needed.
   - Researchers manage the Coordinator, launch training campaigns, and download aggregated weights privately over **Tailscale** (`ADMIN_HOST=<tailscale-ip>:8444`).

## Quick Local Demo (Two Terminals)

```bash
npm install
npm run build:wasm
npm run keygen
npm test
```

Terminal 1 — start the Coordinator (Public Worker API on `:8443`, Private Admin UI on `:8444`):
```bash
npm run coordinator
# Open http://127.0.0.1:8444 in your browser to see the Researcher Dashboard
```

Terminal 2 — launch the Desktop App pointed at your local Coordinator:
```bash
JAR_COMPUTE_URL=http://127.0.0.1:8443 npm start
```

See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for production Cloudflare Tunnel, Tailscale admin binding, and GitHub Actions release builds.
