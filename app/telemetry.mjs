import os from 'node:os';
import { execFile } from 'node:child_process';

function sampleProcessStats(pid) {
  if (!pid) return Promise.resolve({ cpuPercent: 0, memoryMb: 0 });

  if (process.platform === 'darwin' || process.platform === 'linux') {
    const args = process.platform === 'darwin'
      ? ['-ax', '-o', 'pgid=,%cpu=,rss=']
      : ['-eo', 'pgid=,%cpu=,rss='];
    return new Promise((resolve) => {
      execFile('ps', args, { timeout: 1500 }, (err, stdout) => {
        if (err || !stdout) return resolve({ cpuPercent: 0, memoryMb: 0 });
        const targetPgid = Number(pid);
        let sumCpu = 0;
        let sumRssKb = 0;
        for (const line of stdout.split('\n')) {
          const parts = line.trim().split(/\s+/);
          if (parts.length < 3) continue;
          if (Number(parts[0]) !== targetPgid) continue;
          sumCpu += Number.parseFloat(parts[1]) || 0;
          sumRssKb += Number.parseFloat(parts[2]) || 0;
        }
        resolve({
          cpuPercent: Math.min(100, Math.round((sumCpu / Math.max(1, os.cpus().length)) * 10) / 10),
          memoryMb: Math.round((sumRssKb / 1024) * 10) / 10,
        });
      });
    });
  }

  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      const id = Number(pid);
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `$ps=Get-CimInstance Win32_Process -Filter "ProcessId=${id} OR ParentProcessId=${id}" -ErrorAction SilentlyContinue; if($ps){[math]::Round((($ps | Measure-Object -Property WorkingSetSize -Sum).Sum)/1MB,1)}else{0}`,
        ],
        { timeout: 2500, windowsHide: true },
        (err, stdout) => {
          const mem = !err && stdout ? Number.parseFloat(stdout.trim()) || 0 : 0;
          resolve({ cpuPercent: mem > 0 ? 15 : 0, memoryMb: mem });
        }
      );
    });
  }

  return Promise.resolve({ cpuPercent: 0, memoryMb: 0 });
}

/**
 * Collects lightweight live resource usage for the Dashboard panel.
 * In standby (no active worker PID), does zero subprocess spawning so idle CPU stays near 0%.
 */
export async function collectResourceTelemetry({ electronApp, activeWorkerPid, cpuLimitPercent, memLimitMb = 512 }) {
  let appCpuPercent = 0;
  let appMemoryMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;

  if (electronApp && typeof electronApp.getAppMetrics === 'function') {
    try {
      const metrics = electronApp.getAppMetrics();
      const mainMetric = metrics.find((m) => m.type === 'Browser') || metrics[0];
      if (mainMetric) {
        appCpuPercent = Math.round((mainMetric.cpu?.percentCPUUsage || 0) * 10) / 10;
        if (mainMetric.memory?.privateBytes) {
          appMemoryMb = Math.round((mainMetric.memory.privateBytes / 1024) * 10) / 10;
        }
      }
    } catch {}
  }

  const worker = activeWorkerPid
    ? await sampleProcessStats(activeWorkerPid)
    : { cpuPercent: 0, memoryMb: 0 };

  const totalCpuPercent = Math.min(100, Math.round((appCpuPercent + worker.cpuPercent) * 10) / 10);
  const totalMemoryMb = Math.round((appMemoryMb + worker.memoryMb) * 10) / 10;

  return {
    sampledAt: Date.now(),
    workerActive: Boolean(activeWorkerPid),
    workerPid: activeWorkerPid || null,
    workerCpuPercent: worker.cpuPercent,
    workerMemoryMb: worker.memoryMb,
    appCpuPercent,
    appMemoryMb,
    totalCpuPercent,
    totalMemoryMb,
    cpuLimitPercent,
    memLimitMb,
    cpuCores: os.cpus().length,
    systemTotalMemGb: Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10,
  };
}
