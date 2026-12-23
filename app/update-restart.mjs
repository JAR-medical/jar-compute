import fs from 'node:fs';

/** Seconds without keyboard or mouse before the app restarts for an update. An open window waits longer. */
export const IDLE_HIDDEN = 2 * 60;
export const IDLE_VISIBLE = 30 * 60;

/** Restarting must never interrupt anything: a dictation, a transcription, JAR Compute or someone at the computer. */
export function mayRestart({ onboarded, busy, computing, otherWindows, visible, idleSeconds }) {
  if (!onboarded || busy || computing || otherWindows) return false;
  return idleSeconds >= (visible ? IDLE_VISIBLE : IDLE_HIDDEN);
}

/** Left for the next start: { version, show, background, access } */
export function writeRestart(file, restart) {
  fs.writeFileSync(file, JSON.stringify(restart), { mode: 0o600 });
}

/**
 * Tells the new version how it was started. If the old version comes back, the update didn't work: its number is kept,
 * so that the app doesn't restart again and again for it.
 */
export function readRestart(file, version) {
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { restarted: null, failedVersion: null }; }
  if (saved?.version === version) {
    fs.rmSync(file, { force: true });
    return { restarted: saved.failed ? null : saved, failedVersion: null };
  }
  const restarted = saved?.failed ? null : saved;
  if (restarted) try { writeRestart(file, { version: saved.version, failed: true }); } catch {}
  return { restarted, failedVersion: saved?.version ?? null };
}
