// Re-export from shared/sandbox-runner.mjs so packaged Electron builds
// always resolve the module from inside app.asar while sandbox/ stays in extraResources.
export * from '../shared/sandbox-runner.mjs';
