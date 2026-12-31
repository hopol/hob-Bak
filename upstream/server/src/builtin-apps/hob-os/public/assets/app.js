// The desktop itself: wallpaper, icons, dock, windows, launcher; on a phone a home screen with full-screen apps.
import { apiFetch, appDesc, appName, closeContextMenu, el, formatBytes, isMobile, L, onMenu, openContextMenu, state, toast, tr, uploadTo } from "./core.js";
import { createEditorApp } from "./editor.js";
import { createFilesApp } from "./files.js";
import { askAssistant, createHobApp, draggedPaths, loadHobApps } from "./hob.js";
import { createMinesApp } from "./mines.js";
import { addNote, createNotesApp, loadNotes, renderStickies } from "./notes.js";
import { createPreviewApp } from "./preview.js";
import { allApps, fileIcon, getAppMeta, UI_ICONS } from "./registry.js";
import { createScene } from "./scene.js";
import { createSettingsApp } from "./settings.js";
import { createSystemApp } from "./system.js";
import { createTerminalApp } from "./terminal.js";

const FACTORIES = {
  files: createFilesApp,
  notes: createNotesApp,
  editor: createEditorApp,
  preview: createPreviewApp,
  terminal: createTerminalApp,
  system: createSystemApp,
  mines: createMinesApp,
  trash: (container, win) => createFilesApp(container, { ...win, appState: { mode: "trash", path: "v:/", view: "list" } }),
  settings: createSettingsApp,
};
const $ = (id) => document.getElementById(id);
const nodeOf = (win) => document.querySelector(`.os-window[data-win-id="${win.id}"]`);
const winById = (id) => state.windows.find((w) => w.id === id);

/* ---------- appearance ---------- */

let scene = null;
const darkQuery = matchMedia("(prefers-color-scheme: dark)");

function applySettings() {
  const s = state.settings;
  const theme = s.theme === "auto" ? (darkQuery.matches ? "dark" : "light") : s.theme;
  const { body, documentElement: root } = document;
  root.lang = L("zh-CN", "en");
  body.dataset.theme = theme;
  body.dataset.dock = isMobile() ? "bottom" : s.dockPosition;
  body.classList.toggle("anim", Boolean(s.windowAnimations));
  root.style.setProperty("--accent", s.accentColor);
  root.style.setProperty("--font-scale", String(s.fontScale));
  const photo = s.wallpaper === "photo" && s.wallpaperPath;
  const paper = $("wallpaper");
  paper.dataset.kind = photo ? "photo" : s.wallpaper;
  paper.style.backgroundImage = photo ? `url("api/files/raw?path=${encodeURIComponent(s.wallpaperPath)}")` : "";
  if (!s.wallpaper.startsWith("camp")) body.dataset.sky = s.wallpaper === "paper" ? "paper" : "dark";
  scene.set(s.wallpaper, s.desktopClock);
  $("hearth").hidden = !s.wallpaper.startsWith("camp");
  $("hearth").setAttribute("aria-label", state.can.handoff ? L("交给助手", "Ask your assistant") : L("火苗", "The flame"));
  $("search-label").textContent = L("搜索", "Search");
  $("btn-search").setAttribute("aria-label", tr("searchPlaceholder"));
  $("launcher-input").placeholder = L("搜索应用和文件", "Search apps and files");
  $("btn-theme").innerHTML = theme === "dark" ? UI_ICONS.sun : UI_ICONS.moon;
  $("btn-theme").setAttribute("aria-label", L("切换浅色和深色", "Switch light and dark"));
  document.querySelectorAll(".glyph").forEach((n) => { n.innerHTML = UI_ICONS.search; });
  updateClock();
  renderDesktopIcons();
  renderDock();
  syncTitles();
}

async function saveSettings(patch) {
  const { settings } = await apiFetch("api/settings", { method: "PUT", body: patch });
  state.settings = settings;
  for (const fn of state.onSettingsChanged) fn(settings);
}

/* ---------- windows ---------- */

function syncTitles() {
  for (const win of state.windows) {
    const meta = getAppMeta(win.appId); const node = nodeOf(win);
    if (!meta || !node) continue;
    node.querySelector(".win-title").textContent = win.title || appName(meta);
    node.querySelector(".win-dirty").hidden = !win.dirty;
  }
}

let saveTimer = 0;
function scheduleSaveLayout() {
  clearTimeout(saveTimer);
  // a phone shows one app at a time and always starts on its home screen: it must not rearrange the desktop's windows
  if (isMobile() || !state.settings?.layoutRestore) return;
  saveTimer = setTimeout(() => {
    const windows = state.windows.map(({ id, appId, x, y, width, height, minimized, maximized, z, appState }) => ({ id, appId, x, y, width, height, minimized: Boolean(minimized), maximized: Boolean(maximized), z, appState: appState || {} }));
    apiFetch("api/layout", { method: "PUT", body: { nextZ: state.nextZ, windows } }).catch(() => {});
  }, 350);
}

const area = () => $("desktop").getBoundingClientRect();
function clampRect({ x, y, width, height }) {
  const desk = area();
  const w = Math.min(width, desk.width - 12); const h = Math.min(height, desk.height - 12);
  return { x: Math.round(Math.max(80 - w, Math.min(x, desk.width - 80))), y: Math.round(Math.max(0, Math.min(y, desk.height - 44))), width: Math.round(w), height: Math.round(h) };
}
function place(win, rect) {
  Object.assign(win, clampRect({ ...win, ...rect }));
  Object.assign(nodeOf(win).style, { left: `${win.x}px`, top: `${win.y}px`, width: `${win.width}px`, height: `${win.height}px` });
}

/** Follow the pointer until it is released. Frames would swallow the movement, so they are switched off meanwhile. */
function track(e, onMove, onEnd) {
  document.body.classList.add("tracking");
  const move = (ev) => onMove(ev.clientX - e.clientX, ev.clientY - e.clientY, ev);
  const end = (ev) => {
    document.body.classList.remove("tracking");
    removeEventListener("pointermove", move); removeEventListener("pointerup", end); removeEventListener("pointercancel", end);
    onEnd?.(ev);
  };
  addEventListener("pointermove", move); addEventListener("pointerup", end); addEventListener("pointercancel", end);
}

function focusWindow(id) {
  const win = winById(id);
  if (!win) return;
  const mobile = isMobile();
  if (state.focusedWindowId !== id || win.minimized) {
    win.z = ++state.nextZ; win.minimized = false;
    state.focusedWindowId = id;
    for (const other of state.windows) {
      const node = nodeOf(other);
      if (other !== win && mobile) other.minimized = true;
      node.classList.toggle("focused", other === win);
      node.classList.toggle("minimized", Boolean(other.minimized));
    }
    nodeOf(win).style.zIndex = String(win.z);
    renderDock();
    scheduleSaveLayout();
  }
  if (mobile) enterApp();
  else state.appInstances.get(id)?.focus?.();
}

function focusNext() {
  const next = state.windows.filter((w) => !w.minimized).sort((a, b) => b.z - a.z)[0];
  state.focusedWindowId = null;
  if (next) focusWindow(next.id);
  else renderDock();
  document.body.classList.toggle("in-app", isMobile() && Boolean(next));
}

/** Away from the screen with a small movement, then really gone. */
function leave(win, done) {
  const node = nodeOf(win);
  if (!document.body.classList.contains("anim") || !node) { done(); return; }
  node.classList.add("leaving");
  setTimeout(() => { node.classList.remove("leaving"); done(); }, 150);
}

function minimizeWindow(id) {
  const win = winById(id);
  if (!win || win.minimized) return;
  leave(win, () => {
    win.minimized = true;
    nodeOf(win)?.classList.add("minimized");
    if (state.focusedWindowId === id) focusNext();
    renderDock(); scheduleSaveLayout();
  });
}

function setMaximized(win, on) {
  win.maximized = on;
  nodeOf(win).classList.toggle("maximized", on);
  scheduleSaveLayout();
}

async function closeWindow(id, { ask = true } = {}) {
  const win = winById(id);
  if (!win) return;
  const app = state.appInstances.get(id);
  if (ask && app?.confirmClose && !(await app.confirmClose())) return;
  leave(win, () => {
    app?.destroy?.();
    state.appInstances.delete(id);
    nodeOf(win)?.remove();
    state.windows = state.windows.filter((w) => w !== win);
    if (state.focusedWindowId === id) focusNext();
    renderDock(); scheduleSaveLayout();
  });
}

/* A phone: one app fills the screen; "home" and the browser's own back both lead to the icons. */
let entered = false;
function enterApp() {
  document.body.classList.add("in-app");
  if (!entered) { entered = true; history.pushState({ app: true }, ""); }
}
function goHome() {
  for (const win of state.windows.filter((w) => !w.minimized)) {
    leave(win, () => { win.minimized = true; nodeOf(win)?.classList.add("minimized"); });
  }
  state.focusedWindowId = null;
  document.body.classList.remove("in-app");
  document.activeElement?.blur?.();
  renderDock();
}
addEventListener("popstate", () => { entered = false; if (isMobile()) goHome(); });

function createWindow(win, meta) {
  const act = (name, label, html, fn) => el("button", { type: "button", class: `win-ctrl ${name}`, "aria-label": label, title: label, html, onClick: fn });
  const tools = el("div", { class: "win-tools" });
  const bar = el("div", { class: "win-bar" }, [
    el("div", { class: "win-lights" }, [
      act("close", L("关闭", "Close"), UI_ICONS.close, () => closeWindow(win.id)),
      act("min", L("最小化", "Minimize"), UI_ICONS.min, () => minimizeWindow(win.id)),
      act("max", L("最大化", "Maximize"), UI_ICONS.max, () => setMaximized(win, !win.maximized)),
    ]),
    el("button", { type: "button", class: "win-home", html: `${UI_ICONS.back}<span>${L("桌面", "Home")}</span>`, onClick: goHome }),
    el("div", { class: "win-name" }, [el("span", { class: "win-icon", html: meta.icon }), el("span", { class: "win-title", text: appName(meta) }), el("span", { class: "win-dirty", hidden: true })]),
    tools,
  ]);
  const body = el("div", { class: "win-body" });
  const handles = ["n", "s", "e", "w", "nw", "ne", "sw", "se"].map((dir) => el("div", { class: `win-resize ${dir}`, "data-dir": dir }));
  const swipe = el("button", { type: "button", class: "home-bar", "aria-label": L("回到桌面", "Home"), onClick: goHome });
  const node = el("section", {
    class: `os-window opening${meta.dark ? " dark" : ""}${win.maximized ? " maximized" : ""}${win.minimized ? " minimized" : ""}`,
    "data-win-id": win.id, "data-app": meta.hob ? "hob" : win.appId, role: "region", "aria-label": appName(meta),
    style: { left: `${win.x}px`, top: `${win.y}px`, width: `${win.width}px`, height: `${win.height}px`, zIndex: String(win.z) },
  }, [bar, body, swipe, ...handles]);

  node.addEventListener("pointerdown", () => focusWindow(win.id));
  swipe.addEventListener("pointerdown", (e) => track(e, (_, dy) => { node.style.translate = `0 ${Math.min(0, dy)}px`; }, (ev) => { node.style.translate = ""; if (e.clientY - ev.clientY > 40) goHome(); }));

  const free = (e) => !isMobile() && e.button === 0 && !e.target.closest("button");
  bar.addEventListener("dblclick", (e) => { if (free(e)) setMaximized(win, !win.maximized); });
  bar.addEventListener("pointerdown", (e) => {
    if (!free(e)) return;
    focusWindow(win.id);
    const from = { x: win.x, y: win.y }; const desk = area(); let half = null;
    track(e, (dx, dy, ev) => {
      if (win.maximized) { // pull it off the edge: it returns to its own size under the pointer
        if (Math.hypot(dx, dy) < 6) return;
        setMaximized(win, false);
        from.x = ev.clientX - desk.left - win.width / 2 - dx; from.y = 0;
      }
      place(win, { x: from.x + dx, y: from.y + dy });
      const x = ev.clientX - desk.left;
      half = ev.clientY - desk.top < 4 ? "max" : x < 12 ? "left" : x > desk.width - 12 ? "right" : null;
      $("snap").hidden = !half; $("snap").dataset.side = half || "";
    }, () => {
      $("snap").hidden = true;
      if (half === "max") setMaximized(win, true);
      else if (half) place(win, { x: half === "left" ? 8 : desk.width / 2 + 4, y: 8, width: desk.width / 2 - 12, height: desk.height - 16 });
      scheduleSaveLayout();
    });
  });

  for (const handle of handles) handle.addEventListener("pointerdown", (e) => {
    if (isMobile() || win.maximized) return;
    e.stopPropagation(); e.preventDefault(); focusWindow(win.id);
    const { dir } = handle.dataset; const from = { x: win.x, y: win.y, w: win.width, h: win.height };
    const minW = meta.minSize.width; const minH = meta.minSize.height;
    track(e, (dx, dy) => {
      const width = dir.includes("e") ? Math.max(minW, from.w + dx) : dir.includes("w") ? Math.max(minW, from.w - dx) : from.w;
      const height = dir.includes("s") ? Math.max(minH, from.h + dy) : dir.includes("n") ? Math.max(minH, from.h - dy) : from.h;
      place(win, { width, height, x: dir.includes("w") ? from.x + from.w - width : from.x, y: dir.includes("n") ? from.y + from.h - height : from.y });
    }, scheduleSaveLayout);
  });

  $("windows-layer").append(node);
  win.setTitle = (title) => { win.title = title; syncTitles(); };
  state.appInstances.set(win.id, (meta.hob ? createHobApp : FACTORIES[win.appId])(body, win, tools) || {});
  setTimeout(() => node.classList.remove("opening"), 240);
}

function openApp(appId, initial = {}, saved = null) {
  const meta = getAppMeta(appId);
  if (!meta) return null;
  if (meta.hob?.unavailable) { toast(L(`「${meta.name}」现在打不开，稍后再试。`, `“${meta.name}” is not reachable right now.`)); return null; }
  // on a phone one window per app is enough: a second one would have no way back
  const existing = !saved && (meta.singleton || isMobile()) && state.windows.find((w) => w.appId === appId);
  if (existing) {
    focusWindow(existing.id);
    if (initial.path) state.appInstances.get(existing.id)?.openPath?.(initial.path, initial.mode);
    return existing;
  }
  const desk = area(); const step = (state.windows.length % 6) * 26; const size = meta.defaultSize;
  const rect = clampRect(saved || { x: Math.max(24, (desk.width - size.width) / 2 - 60) + step, y: Math.max(16, (desk.height - size.height) / 2 - 60) + step, ...size });
  const win = {
    id: saved?.id || `${appId.replace(":", "_")}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    appId, ...rect, minimized: Boolean(saved?.minimized), maximized: Boolean(saved?.maximized), z: saved?.z || ++state.nextZ, dirty: false, appState: { ...initial },
  };
  state.nextZ = Math.max(state.nextZ, win.z);
  state.windows.push(win);
  createWindow(win, meta);
  if (!win.minimized) focusWindow(win.id);
  renderDock(); scheduleSaveLayout();
  return win;
}

/* ---------- icons on the desktop ---------- */

const CELL = { w: 92, h: 98, x: 14, y: 14 };

function appMenu(meta, e) {
  const running = state.windows.filter((w) => w.appId === meta.id); const pinned = dockIds().includes(meta.id);
  openContextMenu(e.clientX, e.clientY, [
    { label: tr("open"), action: () => openApp(meta.id) },
    ...(!isMobile() && !meta.inner ? [{ label: pinned ? L("从程序坞移除", "Remove from Dock") : L("固定到程序坞", "Keep in Dock"), action: () => saveSettings({ pinnedApps: pinned ? dockIds().filter((id) => id !== meta.id) : [...dockIds(), meta.id] }) }] : []),
    ...(meta.id === "trash" && state.usage?.trashCount ? ["sep", { label: tr("emptyTrash"), action: () => openApp("trash") }] : []),
    ...(running.length ? ["sep", { label: L("关闭", "Close"), danger: true, action: () => running.forEach((w) => closeWindow(w.id)) }] : []),
  ]);
}

function renderDesktopIcons() {
  const layer = $("desktop-icons"); const mobile = isMobile(); const docked = mobile ? phoneDock() : []; const apps = allApps().filter((a) => !docked.includes(a.id));
  layer.replaceChildren();
  const rows = Math.max(2, Math.floor((area().height - 96) / CELL.h)); const cols = Math.max(1, Math.floor(area().width / CELL.w));
  const taken = new Map(); const saved = state.settings.desktopPositions || {};
  const spot = (col, row) => `${col},${row}`;
  const put = (id, col, row) => { taken.set(spot(col, row), id); return [col, row]; };
  const cells = new Map();
  for (const { id } of apps) if (saved[id]) {
    const col = Math.min(cols - 1, saved[id].x); const row = Math.min(rows - 1, saved[id].y);
    if (!taken.has(spot(col, row))) cells.set(id, put(id, col, row));
  }
  for (const { id } of apps) if (!cells.has(id)) for (let i = 0; ; i++) {
    const col = Math.floor(i / rows); const row = i % rows;
    if (!taken.has(spot(col, row))) { cells.set(id, put(id, col, row)); break; }
  }
  for (const meta of apps) {
    const [col, row] = cells.get(meta.id); const trash = meta.id === "trash" && state.usage?.trashCount;
    const icon = el("button", { type: "button", class: `desk-icon${meta.hob?.unavailable ? " off" : ""}`, style: mobile ? {} : { left: `${CELL.x + col * CELL.w}px`, top: `${CELL.y + row * CELL.h}px` } }, [
      el("span", { class: "desk-art", html: meta.icon }), el("span", { class: "desk-label", text: appName(meta) }), trash ? el("span", { class: "badge", text: String(trash) }) : null,
    ]);
    let touch = false;
    icon.addEventListener("click", (e) => {
      e.stopPropagation(); closeContextMenu();
      if (icon.dataset.moved) return;
      layer.querySelectorAll(".selected").forEach((n) => n.classList.remove("selected"));
      if (mobile || touch || e.detail === 0) openApp(meta.id); // e.detail 0: Enter on the keyboard
      else icon.classList.add("selected");
    });
    icon.addEventListener("dblclick", () => { if (!mobile && !touch) openApp(meta.id); });
    onMenu(icon, (e) => appMenu(meta, e));
    icon.addEventListener("pointerdown", (e) => {
      touch = e.pointerType === "touch";
      if (mobile || touch || e.button !== 0) return;
      track(e, (dx, dy) => {
        if (!icon.dataset.moved && Math.hypot(dx, dy) < 5) return;
        icon.dataset.moved = "1"; icon.style.translate = `${dx}px ${dy}px`;
      }, (ev) => {
        if (!icon.dataset.moved) return;
        const to = [Math.round(col + (ev.clientX - e.clientX) / CELL.w), Math.round(row + (ev.clientY - e.clientY) / CELL.h)];
        const x = Math.max(0, Math.min(cols - 1, to[0])); const y = Math.max(0, Math.min(rows - 1, to[1])); const there = taken.get(spot(x, y));
        const desktopPositions = Object.fromEntries([...cells].map(([id, [c, r]]) => [id, { x: c, y: r }]));
        desktopPositions[meta.id] = { x, y };
        if (there && there !== meta.id) desktopPositions[there] = { x: col, y: row }; // trade places
        setTimeout(() => saveSettings({ desktopPositions }).catch((err) => toast(err.message, { type: "error" })), 0);
      });
    });
    layer.append(icon);
  }
}

/* ---------- dock ---------- */

/** Apps pinned in Hob itself are in the dock as well. */
const pinnedInHob = () => state.hobApps.map((a) => (a.pinned ? `hob:${a.id}` : "")).filter((id) => id && !dockIds().includes(id));
/** The four a thumb reaches first: the user's own pinned apps, then the built-in ones. */
const phoneDock = () => [...new Set([...pinnedInHob().slice(0, 2), ...dockIds()])].slice(0, 4);
const dockIds = () => state.settings.pinnedApps.filter((id) => id !== "trash" && getAppMeta(id));

function renderDock() {
  if (!state.settings) return;
  const dock = $("dock"); const mobile = isMobile();
  const fixed = dockIds(); const hobPinned = pinnedInHob();
  const pinned = mobile ? phoneDock() : [...fixed, ...hobPinned];
  const running = mobile ? [] : [...new Set(state.windows.map((w) => w.appId))].filter((id) => id !== "trash" && !pinned.includes(id));
  const item = (id) => {
    const meta = getAppMeta(id);
    if (!meta) return null;
    const wins = state.windows.filter((w) => w.appId === id); const front = wins.find((w) => w.id === state.focusedWindowId && !w.minimized);
    const btn = el("button", {
      type: "button", class: `dock-item${wins.length ? " running" : ""}${front ? " front" : ""}`, "aria-label": appName(meta), "data-name": appName(meta),
      onClick: () => { if (!wins.length) openApp(id); else if (front) (mobile ? goHome() : minimizeWindow(front.id)); else focusWindow(wins.sort((a, b) => b.z - a.z)[0].id); },
    }, [el("span", { html: meta.icon }), id === "trash" && state.usage?.trashCount ? el("span", { class: "badge", text: String(state.usage.trashCount) }) : null]);
    onMenu(btn, (e) => appMenu(meta, e));
    return btn;
  };
  dock.replaceChildren(...[...pinned.map(item), running.length ? el("span", { class: "dock-line" }) : null, ...running.map(item), mobile ? null : el("span", { class: "dock-line" }), mobile ? null : item("trash")].filter(Boolean));
}

/* ---------- launcher, menus, status ---------- */

function openLauncher() {
  const overlay = $("launcher"); const input = $("launcher-input"); const results = $("launcher-results");
  let turn = 0;
  const go = (fn) => () => { overlay.hidden = true; fn(); };
  const row = (icon, title, sub, fn) => el("button", { type: "button", class: "launcher-row", onClick: go(fn) }, [el("span", { class: "launcher-icon", html: icon }), el("span", { class: "launcher-text" }, [el("b", { text: title }), sub ? el("small", { text: sub }) : null])]);
  const render = async () => {
    const mine = ++turn; const q = input.value.trim(); const low = q.toLowerCase();
    const apps = allApps().filter((a) => !low || appName(a).toLowerCase().includes(low) || a.id.includes(low) || appDesc(a).toLowerCase().includes(low));
    results.classList.toggle("grid", !low);
    results.replaceChildren(...apps.map((a) => row(a.icon, appName(a), low ? appDesc(a) : "", () => openApp(a.id))));
    if (low && state.can.handoff) results.append(row(`<span class="launcher-flame"></span>`, L(`交给助手：${q}`, `Ask your assistant: ${q}`), "", () => askAssistant([], q, scene)));
    if (low.length >= 1) {
      const { items = [] } = await apiFetch(`api/files/search?path=v:/&q=${encodeURIComponent(q)}&recursive=1`).catch(() => ({}));
      if (mine !== turn) return;
      const ask = low && state.can.handoff ? results.lastElementChild : null;
      for (const f of items.slice(0, 8)) results.insertBefore(row(fileIcon(f), f.name, f.path.slice(3, -f.name.length - 1) || tr("workspace"), () => openApp(f.kind === "folder" ? "files" : "preview", { path: f.path })), ask);
    }
  };
  overlay.hidden = false; input.value = ""; input.oninput = render; render(); input.focus();
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    const rows = [...results.children]; const now = rows.findIndex((n) => n.classList.contains("on"));
    if (e.key === "Enter") rows[Math.max(0, now)]?.click();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); rows[now]?.classList.remove("on");
      const next = rows[(now + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]; next?.classList.add("on"); next?.scrollIntoView({ block: "nearest" });
    }
  };
  overlay.onclick = (e) => { if (e.target === overlay) overlay.hidden = true; };
}

function updateClock() {
  const now = new Date();
  $("clock").textContent = now.toLocaleString(L("zh-CN", "en-US"), { month: "short", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
}

async function pollStatus() {
  if (document.hidden) return;
  try {
    const data = await apiFetch("api/system/status"); const { totalBytes, usedBytes } = data.memory;
    state.systemSnapshot = data;
    $("pill-cpu").textContent = data.cpu.totalPct === null ? "CPU" : `CPU ${Math.round(data.cpu.totalPct)}%`;
    $("pill-mem").textContent = totalBytes ? L(`内存 ${Math.round((usedBytes / totalBytes) * 100)}%`, `MEM ${Math.round((usedBytes / totalBytes) * 100)}%`) : "";
  } catch { /* the next round tries again */ }
}

function toggleStatus() {
  const pop = $("status-popover");
  if (!pop.hidden) { pop.hidden = true; return; }
  const meter = (label, used, total) => el("div", { class: "meter" }, [
    el("div", { class: "meter-head" }, [el("span", { text: label }), el("span", { text: `${formatBytes(used)} / ${formatBytes(total)}` })]),
    el("div", { class: "meter-track" }, [el("div", { class: "meter-fill", style: { width: `${total ? Math.min(100, (used / total) * 100) : 0}%` } })]),
  ]);
  const { usage, systemSnapshot: sys } = state;
  pop.replaceChildren(...[
    sys?.memory?.totalBytes ? meter(L("内存", "Memory"), sys.memory.usedBytes, sys.memory.totalBytes) : null,
    usage ? meter(L("工作区", "Workspace"), usage.totalUsedBytes, usage.quotaBytes) : null,
    el("button", { type: "button", class: "btn wide", text: L("打开系统监控", "Open System"), onClick: () => { pop.hidden = true; openApp("system"); } }),
  ].filter(Boolean));
  pop.hidden = false;
}

/* ---------- drops on the desktop and on the flame ---------- */

function bindDrops() {
  const desk = $("desktop"); const hearth = $("hearth"); const hint = $("drop-hint");
  const carries = (e) => e.dataTransfer?.types.includes("Files") || e.dataTransfer?.types.includes("application/x-hob-paths");
  const near = (e) => { if (hearth.hidden || !state.can.handoff) return false; const r = hearth.getBoundingClientRect(); return Math.hypot(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2) < r.width * 1.6; };
  const show = (e) => {
    const fire = near(e); const fromComputer = e.dataTransfer.types.includes("Files");
    scene.hungry(fire); hearth.classList.toggle("fed", fire);
    hint.hidden = !(fire || fromComputer);
    hint.textContent = fire ? L("松手，交给助手", "Drop to hand it to your assistant") : L("松手，放进工作区", "Drop to keep it in the workspace");
  };
  const clear = () => { scene.hungry(false); hearth.classList.remove("fed"); hint.hidden = true; };
  desk.addEventListener("dragover", (e) => { if (!carries(e) || e.target.closest(".os-window")) { clear(); return; } e.preventDefault(); show(e); });
  desk.addEventListener("dragleave", (e) => { if (!desk.contains(e.relatedTarget)) clear(); });
  desk.addEventListener("drop", async (e) => {
    if (!carries(e) || e.target.closest(".os-window")) return;
    e.preventDefault();
    const fire = near(e); const files = [...e.dataTransfer.files]; let paths = draggedPaths(e);
    clear();
    if (files.length) {
      try { paths = []; for (const file of files) paths.push((await uploadTo(file, "v:/")).path); }
      catch (err) { toast(err.message, { type: "error" }); return; }
      state.windows.filter((w) => w.appId === "files").forEach((w) => state.appInstances.get(w.id)?.refresh?.());
      if (!fire) toast(L(`已放进工作区：${files.map((f) => f.name).join("、")}`, `In your workspace: ${files.map((f) => f.name).join(", ")}`), { type: "ok" });
    }
    if (fire && paths.length) askAssistant(paths, "", scene);
  });
  addEventListener("dragend", clear);
}

/* ---------- start ---------- */

/** Bring the desktop in line with the apps Hob has right now. */
async function refreshHobApps() {
  if (!(await loadHobApps())) return;
  for (const win of state.windows.filter((w) => !getAppMeta(w.appId))) closeWindow(win.id, { ask: false });
  renderDesktopIcons(); renderDock(); syncTitles();
}

async function boot() {
  state.windowManager = { openApp, focusWindow, closeWindow, scheduleSaveLayout, syncWindowMeta: syncTitles, saveSettings, ask: (paths, text) => askAssistant(paths, text, scene) };
  scene = createScene($("scene"), { onLayout: ({ left, top, size }) => { const top0 = area().top; Object.assign($("hearth").style, { left: `${left - size * 0.25}px`, top: `${top - top0 - size * 0.25}px`, width: `${size * 1.5}px`, height: `${size * 1.5}px` }); } });
  const [data] = await Promise.all([apiFetch("api/bootstrap"), loadHobApps(), loadNotes()]);
  Object.assign(state, { bootstrap: data, settings: data.settings, usage: data.usage });
  document.title = data.app.title; $("os-title").textContent = data.app.title;
  state.onSettingsChanged.push(applySettings);
  const counted = () => { renderDesktopIcons(); renderDock(); };
  let trash = data.usage?.trashCount;
  state.onUsageChanged.push((usage) => { if (usage?.trashCount !== trash) { trash = usage?.trashCount; counted(); } });
  state.onTrashChanged.push(counted);
  applySettings(); renderStickies();

  if (!isMobile() && data.settings.layoutRestore) {
    for (const w of [...(data.layout?.windows || [])].sort((a, b) => a.z - b.z)) if (getAppMeta(w.appId)) openApp(w.appId, w.appState || {}, w);
  }

  $("btn-launcher").addEventListener("click", openLauncher);
  $("btn-search").addEventListener("click", openLauncher);
  $("btn-status").addEventListener("click", (e) => { e.stopPropagation(); toggleStatus(); });
  $("btn-theme").addEventListener("click", () => saveSettings({ theme: document.body.dataset.theme === "dark" ? "light" : "dark" }).catch((err) => toast(err.message, { type: "error" })));
  $("hearth").addEventListener("click", () => { scene.poke(); if (state.can.handoff) askAssistant([], "", scene); });
  darkQuery.addEventListener("change", applySettings);
  bindDrops();

  const desk = $("desktop"); const bare = (e) => !e.target.closest(".os-window, .desk-icon, .sticky, .hearth");
  desk.addEventListener("click", (e) => { if (bare(e)) document.querySelectorAll(".desk-icon.selected").forEach((n) => n.classList.remove("selected")); });
  onMenu(desk, (e) => {
    if (e.target && !bare(e)) return;
    openContextMenu(e.clientX, e.clientY, [
      { label: L("新建便签", "New note"), action: () => { if (isMobile()) openApp("notes"); addNote({ x: Math.round(e.clientX), y: Math.round(e.clientY - area().top) }); } },
      { label: L("整理图标", "Tidy up icons"), disabled: isMobile(), action: () => saveSettings({ desktopPositions: {} }) },
      "sep",
      { label: L("更换壁纸", "Change wallpaper"), action: () => openApp("settings") },
    ]);
  });
  document.addEventListener("pointerdown", (e) => {
    if (!e.target.closest("#context-menu")) closeContextMenu();
    if (!e.target.closest("#status-popover, #btn-status")) $("status-popover").hidden = true;
  }, true);
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openLauncher(); }
    else if (e.key === "Escape") { $("launcher").hidden = true; $("status-popover").hidden = true; closeContextMenu(); }
  });
  // a click inside a framed app never reaches this page; the frame taking the focus tells that its window was meant
  addEventListener("blur", () => setTimeout(() => { const win = document.activeElement?.closest?.(".os-window"); if (document.activeElement?.tagName === "IFRAME" && win) focusWindow(win.dataset.winId); }, 0));

  let phone = isMobile();
  addEventListener("resize", () => {
    if (phone !== isMobile()) { phone = isMobile(); if (phone) goHome(); else document.body.classList.remove("in-app"); applySettings(); }
    renderDesktopIcons();
    if (!phone) for (const w of state.windows) place(w, {});
  });

  setInterval(updateClock, 10000);
  pollStatus(); setTimeout(pollStatus, 1500); setInterval(pollStatus, 30000);
  setInterval(() => { if (!document.hidden) refreshHobApps(); }, 15000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { refreshHobApps(); loadNotes().then(renderStickies); } });
}

boot().catch((err) => toast(L(`桌面没有打开：${err.message}`, `The desktop did not start: ${err.message}`), { type: "error", duration: 15000 }));
