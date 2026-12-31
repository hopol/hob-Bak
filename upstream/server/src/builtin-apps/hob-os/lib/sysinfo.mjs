import { existsSync, readFileSync, statfsSync } from "node:fs";
import os from "node:os";

let prevCpuSnapshot = null;

function snapshotCpus() {
  return os.cpus().map((c) => {
    const t = c.times;
    const total = t.user + t.nice + t.sys + t.idle + t.irq;
    return { idle: t.idle, total };
  });
}

function readCpuUsage() {
  const cur = snapshotCpus();
  if (!prevCpuSnapshot || prevCpuSnapshot.length !== cur.length) {
    prevCpuSnapshot = cur;
    return {
      totalPct: null,
      perCorePct: cur.map(() => null),
      source: "Node.js os.cpus() (sampling baseline; next read computes delta)",
    };
  }
  const perCorePct = cur.map((c, idx) => {
    const p = prevCpuSnapshot[idx];
    const dt = c.total - p.total;
    const di = c.idle - p.idle;
    if (dt <= 0) return null;
    return Math.round(((dt - di) / dt) * 1000) / 10;
  });
  let totalDt = 0;
  let totalDi = 0;
  for (let i = 0; i < cur.length; i++) {
    totalDt += cur[i].total - prevCpuSnapshot[i].total;
    totalDi += cur[i].idle - prevCpuSnapshot[i].idle;
  }
  prevCpuSnapshot = cur;
  const totalPct = totalDt > 0 ? Math.round(((totalDt - totalDi) / totalDt) * 1000) / 10 : null;
  return {
    totalPct,
    perCorePct,
    source: "Node.js os.cpus() delta",
  };
}

function readProcMeminfo() {
  if (process.platform !== "linux" || !existsSync("/proc/meminfo")) return null;
  try {
    const txt = readFileSync("/proc/meminfo", "utf8");
    const map = {};
    for (const line of txt.split("\n")) {
      const m = /^([A-Za-z0-9_()]+):\s+(\d+)\s*kB/.exec(line);
      if (m) map[m[1]] = Number(m[2]) * 1024;
    }
    if (!map.MemTotal) return null;
    const total = map.MemTotal;
    const free = map.MemFree ?? 0;
    const buffers = map.Buffers ?? 0;
    const cached = (map.Cached ?? 0) + (map.SReclaimable ?? 0);
    const available = map.MemAvailable ?? (free + buffers + cached);
    const used = Math.max(0, total - available);
    const swapTotal = map.SwapTotal ?? 0;
    const swapFree = map.SwapFree ?? 0;
    return {
      totalBytes: total,
      usedBytes: used,
      freeBytes: free,
      availableBytes: available,
      buffersBytes: buffers,
      cachedBytes: cached,
      swapTotalBytes: swapTotal,
      swapUsedBytes: Math.max(0, swapTotal - swapFree),
      source: "/proc/meminfo",
    };
  } catch {
    return null;
  }
}

function readMemory() {
  const procMem = readProcMeminfo();
  if (procMem) return procMem;
  const total = os.totalmem();
  const free = os.freemem();
  return {
    totalBytes: total,
    usedBytes: Math.max(0, total - free),
    freeBytes: free,
    availableBytes: free,
    buffersBytes: null,
    cachedBytes: null,
    swapTotalBytes: null,
    swapUsedBytes: null,
    source: "Node.js os.totalmem()/freemem()",
  };
}

function readRuntimeDisk(dataDir) {
  try {
    const s = statfsSync(dataDir);
    const bsize = Number(s.bsize || s.frsize || 0);
    if (bsize <= 0) throw new Error("invalid block size");
    const totalBytes = Number(s.blocks) * bsize;
    const freeBytes = Number(s.bfree) * bsize;
    const availBytes = Number(s.bavail) * bsize;
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    return {
      totalBytes,
      usedBytes,
      freeBytes,
      availBytes,
      source: "Node.js fs.statfsSync(HOB_APP_DATA)",
      note: "Runtime filesystem capacity, not whole physical host disk",
    };
  } catch {
    return {
      totalBytes: null,
      usedBytes: null,
      freeBytes: null,
      availBytes: null,
      source: "Not available in this runtime",
      note: "fs.statfsSync failed",
    };
  }
}

export function collectSystemStatus(cfg, workspaceUsage) {
  const capturedAt = new Date().toISOString();
  const cpus = os.cpus();
  const cpuUsage = readCpuUsage();
  const load = os.loadavg();
  const loadAvailable = process.platform !== "win32" && Array.isArray(load);
  const memory = readMemory();
  const runtimeDisk = readRuntimeDisk(cfg.dataDir);
  const uptimeSeconds = os.uptime();

  return {
    capturedAt,
    platform: {
      os: os.platform(),
      type: os.type(),
      release: os.release(),
      arch: os.arch(),
      nodeVersion: process.version,
      hostname: cfg.assistantName,
      source: "Node.js os module",
    },
    cpu: {
      cores: cpus.length,
      model: cpus[0]?.model || "Unknown",
      totalPct: cpuUsage.totalPct,
      perCorePct: cpuUsage.perCorePct,
      loadAvg: loadAvailable ? load.map((v) => Math.round(v * 100) / 100) : null,
      source: cpuUsage.source,
    },
    memory,
    uptime: {
      seconds: Math.round(uptimeSeconds),
      source: "Node.js os.uptime()",
    },
    runtimeDisk,
    workspace: {
      quotaBytes: cfg.quotaInfo.quotaBytes,
      basis: cfg.quotaInfo.basis,
      basisLabel: cfg.quotaInfo.basisLabel,
      usedBytes: workspaceUsage.totalUsedBytes,
      activeBytes: workspaceUsage.activeBytes,
      trashBytes: workspaceUsage.trashBytes,
      fileCount: workspaceUsage.fileCount,
      folderCount: workspaceUsage.folderCount,
      trashCount: workspaceUsage.trashCount,
      breakdown: workspaceUsage.breakdown,
      largestFiles: workspaceUsage.largestFiles,
      source: "Measured from HOB_APP_DATA/workspace & trash",
    },
  };
}
