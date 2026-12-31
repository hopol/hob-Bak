// System: what the machine under Hob is doing. Every number is measured; what cannot be measured is left out.
import { apiFetch, el, formatBytes, L, state, updateUsage } from "./core.js";

const KINDS = [["images", L2("图片", "Images"), "#4f9d7b"], ["video", L2("视频", "Video"), "#c2583f"], ["audio", L2("音频", "Audio"), "#8a63c9"], ["documents", L2("文档", "Documents"), "#e0a43a"], ["code", L2("文本和代码", "Text and code"), "#3f7bd9"], ["archives", L2("压缩包", "Archives"), "#a0713a"], ["other", L2("其他", "Other"), "#9a9fa8"], ["trash", L2("回收站", "Trash"), "#d9786b"]];
function L2(zh, en) { return () => L(zh, en); }

function duration(sec) {
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? L(`${d} 天 ${h} 小时`, `${d} d ${h} h`) : h ? L(`${h} 小时 ${m} 分钟`, `${h} h ${m} min`) : L(`${m} 分钟`, `${m} min`);
}

/** The last two minutes as a filled line, newest on the right. */
function chart(samples, color) {
  const w = 300; const h = 64; const n = 60; const x = (i) => w - (samples.length - 1 - i) * (w / (n - 1)); const y = (v) => h - 2 - (Math.min(100, v || 0) / 100) * (h - 6);
  const line = samples.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${samples.length > 1 ? `<polygon points="${x(0).toFixed(1)},${h} ${line} ${w},${h}" fill="${color}" opacity=".16"/><polyline points="${line}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>` : ""}</svg>`;
}

export function renderStorageBreakdown(workspace) {
  const total = workspace?.usedBytes || 0;
  const parts = KINDS.map(([key, name, color]) => ({ name: name(), color, ...(workspace?.breakdown?.[key] || { bytes: 0, count: 0 }) })).filter((p) => p.bytes > 0);
  return el("div", {}, [
    el("div", { class: "breakdown-bar" }, parts.map((p) => el("div", { style: { width: `${Math.max(1, (p.bytes / total) * 100)}%`, background: p.color } }))),
    el("div", { class: "breakdown-legend" }, parts.map((p) => el("div", { class: "legend-item" }, [el("span", { class: "legend-dot", style: { background: p.color } }), el("span", { text: p.name }), el("b", { class: "tabular", text: formatBytes(p.bytes) })]))),
  ]);
}

export function createSystemApp(container, win) {
  const cpu = []; const mem = []; const shell = el("div", { class: "sys-shell" });
  container.append(shell);
  const card = (title, value, sub, ...more) => el("div", { class: "sys-card" }, [el("div", { class: "sys-card-title", text: title }), el("div", { class: "sys-card-val", text: value }), ...more, el("div", { class: "sys-card-sub", text: sub })]);
  const meter = (pct) => el("div", { class: "meter-track" }, [el("div", { class: `meter-fill${pct >= 90 ? " danger" : pct >= 75 ? " warn" : ""}`, style: { width: `${Math.min(100, pct)}%` } })]);

  function render(d) {
    const memPct = d.memory.totalBytes ? (d.memory.usedBytes / d.memory.totalBytes) * 100 : 0; const ws = d.workspace; const disk = d.runtimeDisk;
    shell.replaceChildren(
      el("div", { class: "sys-grid" }, [
        card(L("处理器", "Processor"), d.cpu.totalPct === null ? "…" : `${Math.round(d.cpu.totalPct)}%`, L(`${d.cpu.cores} 核`, `${d.cpu.cores} cores`), el("div", { html: chart(cpu, "#e8652a") })),
        card(L("内存", "Memory"), `${Math.round(memPct)}%`, `${formatBytes(d.memory.usedBytes)} / ${formatBytes(d.memory.totalBytes)}`, el("div", { html: chart(mem, "#3f7bd9") })),
        disk.totalBytes ? card(L("磁盘", "Disk"), `${Math.round((disk.usedBytes / disk.totalBytes) * 100)}%`, L(`还剩 ${formatBytes(disk.availBytes)}`, `${formatBytes(disk.availBytes)} free`), meter((disk.usedBytes / disk.totalBytes) * 100)) : "",
        card(L("已运行", "Up for"), duration(d.uptime.seconds), `${d.platform.type} ${d.platform.arch}`),
      ]),
      el("div", { class: "sys-card" }, [
        el("div", { class: "sys-card-title", text: L("工作区", "Workspace") }),
        el("div", { class: "sys-card-val", text: formatBytes(ws.usedBytes) }),
        renderStorageBreakdown(ws),
        el("div", { class: "sys-card-sub", text: L(`${ws.fileCount} 个文件，最多可用 ${formatBytes(ws.quotaBytes)}`, `${ws.fileCount} files, up to ${formatBytes(ws.quotaBytes)}`) }),
      ]),
    );
  }
  async function poll() {
    if (document.hidden || win.minimized) return;
    try {
      const d = await apiFetch("api/system/status"); const ws = d.workspace;
      state.systemSnapshot = d;
      if (d.cpu.totalPct !== null) cpu.push(d.cpu.totalPct);
      mem.push(d.memory.totalBytes ? (d.memory.usedBytes / d.memory.totalBytes) * 100 : 0);
      for (const list of [cpu, mem]) if (list.length > 60) list.shift();
      updateUsage({ ...state.usage, quotaBytes: ws.quotaBytes, totalUsedBytes: ws.usedBytes, fileCount: ws.fileCount, trashCount: ws.trashCount, breakdown: ws.breakdown });
      render(d);
    } catch { /* the next round tries again */ }
  }
  poll();
  const timer = setInterval(poll, 2000);
  return { destroy: () => clearInterval(timer) };
}
