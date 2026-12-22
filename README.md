# J.A.R. Compute desktop

Download the installer for your system from [GitHub Releases](https://github.com/JAR-medical/jar-compute/releases).
Review the consent screen and sign in with J.A.R. Medical to open the dashboard.
Sessions end on exit. Private model weights stay on managed infrastructure.

Signed releases starting with 1.5.0 check for stable updates at startup and every six hours.
Use the tray menu to check manually. Quit the app from the tray to apply a downloaded update.
Linux package installation may request system authorization. Older installations need a one-time manual upgrade.

## Development

Use Node.js 22, run `npm ci`, then `npm run build:wasm` and `npm start`.
The release workflow builds the native sandbox helper for each target before testing.
Development builds without a pinned update public key have automatic updates disabled.
Never commit credentials, server code, model files, clinical data or private keys.
