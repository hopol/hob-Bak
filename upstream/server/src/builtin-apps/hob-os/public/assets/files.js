// Files: the workspace, the assistant's folder (read only), recent files and the trash.
import { apiFetch, confirmDialog, conflictDialog, el, formatBytes, formatDate, isMobile, L, notifyTrashChanged, onMenu, openContextMenu, promptDialog, showModal, state, toast, tr, updateUsage } from "./core.js";
import { draggedPaths, setDragged } from "./hob.js";
import { fileIcon, routeAppForItem, UI_ICONS } from "./registry.js";

const CHUNK = 2 * 1024 * 1024;
const PICTURE = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;
const enc = encodeURIComponent;
const hostName = () => state.bootstrap?.locations?.host?.label || L("助手的文件", "Assistant's files");
const fail = (err) => toast(err.message, { type: "error" });
const count = (n) => L(`${n} 项`, `${n} item${n === 1 ? "" : "s"}`);

export function createFilesApp(container, win) {
  const from = win.appState || {};
  const s = { mode: from.mode || "browse", path: from.path || "v:/", view: from.view || "grid", sortBy: "name", dir: 1, q: "", items: [], trash: [], selected: new Set(), error: null, loaded: false, uploads: [] };
  const picker = el("input", { type: "file", multiple: true, hidden: true });
  const side = el("aside", { class: "files-sidebar" });
  const bar = el("div", { class: "files-toolbar" });
  const search = el("input", { class: "field files-search", type: "search", placeholder: L("搜索", "Search"), "aria-label": L("搜索文件", "Search files") });
  const view = el("div", { class: "files-viewport", tabindex: "-1" });
  const tray = el("div", { class: "upload-tray", hidden: true });
  const status = el("div", { class: "files-statusbar" });
  const drop = el("div", { class: "drop-overlay", hidden: true });
  const main = el("div", { class: "files-main" }, [bar, view, tray, status, drop]);
  container.append(el("div", { class: "files-shell" }, [side, main, picker]));

  const readOnly = () => s.mode !== "browse" || s.path.startsWith("host:/");
  const remember = () => { win.appState = { mode: s.mode, path: s.path, view: s.view }; state.windowManager?.scheduleSaveLayout?.(); };

  async function fetchItems() {
    if (s.mode === "trash") { const data = await apiFetch("api/trash"); s.trash = data.items || []; updateUsage(data.usage); return; }
    const url = s.mode === "recent" ? "api/files/recent?limit=80" : s.q ? `api/files/search?path=${enc(s.path)}&q=${enc(s.q)}&recursive=1` : `api/files?path=${enc(s.path)}`;
    const data = await apiFetch(url);
    s.items = data.items || [];
    if (data.usage) updateUsage(data.usage);
  }
  async function load() {
    s.selected.clear(); s.error = null;
    try { await fetchItems(); } catch (err) { s.error = err.message; s.items = []; }
    s.loaded = true; render();
  }
  /** Files the assistant has just made appear by themselves. */
  async function follow() {
    if (document.hidden || win.minimized || s.q || s.uploads.length || state.windows.every((w) => w.id !== win.id)) return;
    const before = JSON.stringify(s.items.map((i) => [i.path, i.mtimeMs]));
    try { await fetchItems(); } catch { return; }
    if (JSON.stringify(s.items.map((i) => [i.path, i.mtimeMs])) !== before) { renderView(); renderStatus(); }
  }

  function go(path, mode = "browse") {
    s.mode = mode; s.q = search.value = "";
    if (mode === "browse") s.path = path;
    remember(); load();
  }

  function sorted() {
    const by = { name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }), size: (a, b) => a.size - b.size, mtimeMs: (a, b) => a.mtimeMs - b.mtimeMs, type: (a, b) => (a.mime || "").localeCompare(b.mime || "") }[s.sortBy];
    return s.mode === "recent" ? s.items : [...s.items].sort((a, b) => (a.kind !== b.kind ? (a.kind === "folder" ? -1 : 1) : by(a, b) * s.dir));
  }

  function renderSide() {
    const { usage } = state;
    const place = (label, icon, active, fn, badge) => el("button", { type: "button", class: `side-item${active ? " active" : ""}`, onClick: fn }, [el("span", { class: "side-icon", html: icon }), el("span", { text: label }), badge ? el("span", { class: "side-badge", text: String(badge) }) : null]);
    const inside = (root) => s.mode === "browse" && s.path.startsWith(root);
    const pct = usage?.quotaBytes ? Math.min(100, (usage.totalUsedBytes / usage.quotaBytes) * 100) : 0;
    side.replaceChildren(...[
      place(tr("workspace"), UI_ICONS.harddrive, inside("v:/"), () => go("v:/")),
      state.bootstrap?.locations?.host ? place(hostName(), UI_ICONS.folder, inside("host:/"), () => go("host:/")) : null,
      place(tr("recent"), UI_ICONS.clock, s.mode === "recent", () => go(s.path, "recent")),
      place(tr("trash"), UI_ICONS.trash, s.mode === "trash", () => go(s.path, "trash"), usage?.trashCount),
      usage ? el("div", { class: "side-quota" }, [el("div", { class: "meter-track" }, [el("div", { class: `meter-fill${pct >= 90 ? " danger" : ""}`, style: { width: `${pct}%` } })]), el("span", { text: L(`已用 ${formatBytes(usage.totalUsedBytes)}`, `${formatBytes(usage.totalUsedBytes)} used`) })]) : null,
    ].filter(Boolean));
  }

  const createMenu = (e) => openContextMenu(e.clientX, e.clientY, [
    { label: tr("newFolder"), action: () => create("mkdir") },
    { label: tr("newFile"), action: () => create("touch") },
    { label: L("上传文件", "Upload files"), action: () => picker.click() },
  ]);

  function renderBar() {
    const crumbs = el("div", { class: "breadcrumbs" });
    const crumb = (label, last, fn) => crumbs.append(...(crumbs.children.length ? [el("span", { class: "crumb-sep", text: "›" })] : []), el("button", { type: "button", class: `crumb${last ? " current" : ""}`, text: label, onClick: fn }));
    if (s.mode === "browse") {
      const root = s.path.startsWith("host:/") ? "host:/" : "v:/"; const parts = s.path.slice(root.length).split("/").filter(Boolean);
      crumb(root === "v:/" ? tr("workspace") : hostName(), !parts.length, () => go(root));
      parts.forEach((part, i) => crumb(part, i === parts.length - 1, () => go(root + parts.slice(0, i + 1).join("/"))));
    } else crumb(tr(s.mode), true, load);
    const icon = (label, html, fn, extra = "") => el("button", { type: "button", class: `win-tool${extra}`, title: label, "aria-label": label, html, onClick: fn });
    const actions = el("div", { class: "files-actions" }, [
      s.mode === "trash" ? el("button", { type: "button", class: "btn btn-sm btn-danger", disabled: !s.trash.length, text: tr("emptyTrash"), onClick: emptyTrash }) : null,
      state.clipboard?.paths.length && !readOnly() ? el("button", { type: "button", class: "btn btn-sm", text: `${tr("paste")} ${state.clipboard.paths.length}`, onClick: paste }) : null,
      s.mode === "browse" ? search : null,
      s.mode !== "trash" ? icon(s.view === "grid" ? L("列表", "List") : L("图标", "Icons"), s.view === "grid" ? UI_ICONS.list : UI_ICONS.grid, () => { s.view = s.view === "grid" ? "list" : "grid"; remember(); renderBar(); renderView(); }) : null,
      readOnly() ? null : icon(L("新建或上传", "New or upload"), UI_ICONS.plus, createMenu, " strong"),
    ]);
    const typing = document.activeElement === search;
    bar.replaceChildren(crumbs, actions);
    if (typing) search.focus();
  }

  const empty = (icon, title, hint) => view.replaceChildren(el("div", { class: "empty-state" }, [el("div", { html: icon }), el("p", { text: title }), hint ? el("p", { class: "hint", text: hint }) : null]));

  function renderView() {
    if (!s.loaded) return;
    if (s.error) { empty(UI_ICONS.folder, s.error); return; }
    if (s.mode === "trash") { renderTrash(); return; }
    const items = sorted();
    if (!items.length) { empty(fileIcon({ kind: "folder" }), s.q ? tr("noResults") : tr("noFiles"), s.q || readOnly() ? "" : L("把文件拖进来，或用右上角的加号新建", "Drop files here, or use the plus above")); return; }
    const top = view.scrollTop;
    const bind = (node, item) => {
      node.dataset.path = item.path; node.tabIndex = 0;
      let touch = false;
      node.addEventListener("pointerdown", (e) => { touch = e.pointerType === "touch"; });
      node.addEventListener("click", (e) => { e.stopPropagation(); if (touch) { if (s.selected.size > 1) select(e, item, true); else open(item); } else select(e, item); });
      node.addEventListener("dblclick", () => { if (!touch) open(item); });
      onMenu(node, (e) => itemMenu(e, item));
      node.draggable = !isMobile(); // iOS would lift the row instead of opening the menu
      node.addEventListener("dragstart", (e) => { if (!s.selected.has(item.path)) select({}, item); setDragged(e, [...s.selected]); });
      if (item.kind === "folder" && !readOnly()) {
        const ours = (e) => e.dataTransfer.types.includes("application/x-hob-paths");
        node.addEventListener("dragover", (e) => { if (ours(e)) { e.preventDefault(); e.stopPropagation(); node.classList.add("into"); } });
        node.addEventListener("dragleave", () => node.classList.remove("into"));
        node.addEventListener("drop", (e) => { if (ours(e)) { e.preventDefault(); e.stopPropagation(); node.classList.remove("into"); transfer(draggedPaths(e).filter((p) => p !== item.path), item.path, "cut"); } });
      }
      return node;
    };
    const on = (item) => (s.selected.has(item.path) ? " selected" : "");
    if (s.view === "grid") {
      view.replaceChildren(el("div", { class: "files-grid" }, items.map((item) => bind(el("div", { class: `file-tile${on(item)}` }, [
        PICTURE.test(item.name) ? el("div", { class: "file-tile-thumb" }, [el("img", { src: `api/files/raw?path=${enc(item.path)}`, loading: "lazy", alt: "", draggable: "false" })]) : el("div", { class: "file-tile-thumb", html: fileIcon(item) }),
        el("div", { class: "file-tile-name", text: item.name }),
      ]), item))));
    } else {
      const th = (key, label, cls) => el("th", { class: cls, text: label + (s.sortBy === key ? (s.dir > 0 ? " ↑" : " ↓") : ""), onClick: () => { s.dir = s.sortBy === key ? -s.dir : 1; s.sortBy = key; renderView(); } });
      view.replaceChildren(el("table", { class: "files-table" }, [
        el("thead", {}, [el("tr", {}, [th("name", tr("name")), th("mtimeMs", tr("modified"), "col-more"), th("size", tr("size"))])]),
        el("tbody", {}, items.map((item) => bind(el("tr", { class: on(item) }, [
          el("td", {}, [el("div", { class: "file-row-name" }, [el("i", { html: fileIcon(item) }), el("span", { text: item.name })])]),
          el("td", { class: "tabular col-more", text: formatDate(item.modifiedAt) }),
          el("td", { class: "tabular", text: item.kind === "folder" ? "" : formatBytes(item.size) }),
        ]), item))),
      ]));
    }
    view.scrollTop = top;
  }

  function renderTrash() {
    if (!s.trash.length) { empty(UI_ICONS.trash, tr("noTrash")); return; }
    view.replaceChildren(el("div", { class: "trash-list" }, s.trash.map((item) => el("div", { class: "trash-row" }, [
      el("i", { html: fileIcon(item) }),
      el("div", { class: "trash-text" }, [el("span", { text: item.name }), el("small", { text: `${L("删除于", "Deleted")} ${formatDate(item.deletedAt)}` })]),
      el("button", { type: "button", class: "btn btn-sm", text: tr("restore"), onClick: async () => {
        try { const res = await apiFetch("api/trash/restore", { method: "POST", body: { id: item.id, onConflict: "keep-both" } }); updateUsage(res.usage); notifyTrashChanged(); toast(L(`已还原「${item.name}」`, `Restored “${item.name}”`), { type: "ok" }); } catch (err) { fail(err); }
      } }),
      el("button", { type: "button", class: "win-tool", title: tr("deleteForever"), "aria-label": tr("deleteForever"), html: UI_ICONS.close, onClick: async () => {
        if (!await confirmDialog(tr("deleteForever"), L(`「${item.name}」删除后无法恢复。`, `“${item.name}” cannot be recovered.`), { danger: true, confirmLabel: tr("deleteForever") })) return;
        try { const res = await apiFetch("api/trash/delete", { method: "POST", body: { id: item.id } }); updateUsage(res.usage); notifyTrashChanged(); } catch (err) { fail(err); }
      } }),
    ]))));
  }
  async function emptyTrash() {
    if (!await confirmDialog(tr("emptyTrash"), L("里面的文件删除后无法恢复。", "Everything in it will be gone for good."), { danger: true, confirmLabel: tr("emptyTrash") })) return;
    try { const res = await apiFetch("api/trash/empty", { method: "POST" }); updateUsage(res.usage); notifyTrashChanged(); } catch (err) { fail(err); }
  }

  function renderStatus() {
    const n = s.mode === "trash" ? s.trash.length : s.items.length;
    status.replaceChildren(el("span", { text: count(n) + (s.selected.size ? L(`，已选 ${s.selected.size} 项`, `, ${s.selected.size} selected`) : "") }), s.mode === "browse" && readOnly() ? el("span", { text: L("只能查看和复制", "View and copy only") }) : "");
  }
  function renderTray() {
    tray.hidden = !s.uploads.length;
    tray.replaceChildren(...s.uploads.map((u) => el("div", { class: "upload-row" }, [
      el("span", { class: "upload-row-name", text: u.name }),
      el("div", { class: "meter-track" }, [el("div", { class: "meter-fill", style: { width: `${u.pct}%` } })]),
      el("button", { type: "button", class: "win-tool", "aria-label": tr("cancel"), html: UI_ICONS.close, onClick: () => u.stop() }),
    ])));
  }
  function render() { renderSide(); renderBar(); renderView(); renderStatus(); }

  function select(e, item, toggle = e.metaKey || e.ctrlKey) {
    if (e.shiftKey && s.selected.size) {
      const all = sorted().map((i) => i.path); const a = all.indexOf([...s.selected].at(-1)); const b = all.indexOf(item.path);
      for (const path of all.slice(Math.min(a, b), Math.max(a, b) + 1)) s.selected.add(path);
    } else if (toggle) { if (!s.selected.delete(item.path)) s.selected.add(item.path); } else { s.selected.clear(); s.selected.add(item.path); }
    view.querySelectorAll("[data-path]").forEach((n) => n.classList.toggle("selected", s.selected.has(n.dataset.path)));
    renderStatus();
  }
  function open(item) {
    if (item.kind === "folder") go(item.path);
    else state.windowManager.openApp(routeAppForItem(item), { path: item.path });
  }
  const download = (url, name) => { const a = el("a", { href: url, download: name }); document.body.append(a); a.click(); a.remove(); };

  function itemMenu(e, item) {
    if (!s.selected.has(item.path)) select({}, item);
    const paths = [...s.selected]; const one = paths.length === 1; const file = one && item.kind === "file"; const wm = state.windowManager;
    const clip = (mode) => () => { state.clipboard = { mode, paths }; renderBar(); toast(mode === "cut" ? L(`已剪切 ${count(paths.length)}`, `Cut ${count(paths.length)}`) : L(`已复制 ${count(paths.length)}`, `Copied ${count(paths.length)}`)); };
    openContextMenu(e.clientX, e.clientY, [
      ...(one ? [{ label: tr("open"), action: () => open(item) }] : []),
      ...(file && routeAppForItem(item) !== "editor" && !PICTURE.test(item.name) ? [{ label: tr("openInEditor"), action: () => wm.openApp("editor", { path: item.path }) }] : []),
      ...(state.can.handoff ? [{ label: L("交给助手…", "Ask your assistant…"), action: () => wm.ask(paths, "") }] : []),
      ...(one && PICTURE.test(item.name) ? [{ label: L("设为壁纸", "Use as wallpaper"), action: () => wm.saveSettings({ wallpaper: "photo", wallpaperPath: item.path }).catch(fail) }] : []),
      "sep",
      { label: tr("copy"), action: clip("copy") },
      ...(item.readOnly ? [] : [{ label: tr("cut"), action: clip("cut") }, ...(one ? [{ label: tr("rename"), action: () => rename(item) }] : [])]),
      ...(isMobile() && s.items.length > 1 && one ? [{ label: L("多选", "Select more"), action: () => { const other = sorted().find((i) => i.path !== item.path); select({}, other, true); } }] : []),
      file ? { label: tr("download"), action: () => download(`api/files/download?path=${enc(item.path)}`, item.name) } : { label: L("打包下载", "Download as ZIP"), action: () => zip(paths) },
      ...(one ? [{ label: tr("details"), action: () => details(item) }] : []),
      ...(item.readOnly ? [] : ["sep", { label: tr("moveToTrash"), danger: true, action: () => trash(paths) }]),
    ]);
  }
  function details(item) {
    const rows = [[tr("name"), item.name], [L("位置", "Where"), item.path.replace(/^v:\//, `${tr("workspace")}/`).replace(/^host:\//, `${hostName()}/`)], [tr("size"), item.kind === "folder" ? L("文件夹", "Folder") : formatBytes(item.size)], [tr("modified"), formatDate(item.modifiedAt)]];
    showModal({ title: tr("details"), bodyNode: el("dl", { class: "facts" }, rows.flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { text: v })])), buttons: [{ label: tr("confirm"), primary: true }] });
  }

  /** Run a write; if the name is taken, ask what to do and run it again that way. */
  async function settle(name, run) {
    try { return await run("ask"); }
    catch (err) {
      if (err.code !== "CONFLICT") throw err;
      const choice = await conflictDialog(name);
      return choice === "keep-both" || choice === "replace" ? run(choice) : null;
    }
  }
  async function create(kind) {
    const folder = kind === "mkdir";
    const name = await promptDialog(folder ? tr("newFolder") : tr("newFile"), "", folder ? L("新文件夹", "New folder") : L("笔记.md", "note.md"));
    if (!name) return;
    try {
      const res = await settle(name, (onConflict) => apiFetch(`api/files/${kind}`, { method: "POST", body: { parent: s.path, name, ...(folder ? {} : { content: "" }), onConflict } }));
      if (!res) return;
      updateUsage(res.usage); await load();
      if (!folder) state.windowManager.openApp("editor", { path: res.item.path });
    } catch (err) { fail(err); }
  }
  async function rename(item) {
    const newName = await promptDialog(tr("rename"), "", item.name);
    if (!newName || newName === item.name) return;
    try { const res = await apiFetch("api/files/rename", { method: "POST", body: { path: item.path, newName } }); updateUsage(res.usage); load(); } catch (err) { fail(err); }
  }
  async function transfer(paths, destDir, mode) {
    for (const path of paths) {
      const copy = mode !== "cut" || path.startsWith("host:/");
      try { const res = await settle(path.split("/").pop(), (onConflict) => apiFetch(`api/files/${copy ? "copy" : "move"}`, { method: "POST", body: { path, destDir, onConflict } })); if (res) updateUsage(res.usage); } catch (err) { fail(err); }
    }
    for (const w of state.windows) if (w.appId === "files") state.appInstances.get(w.id)?.refresh?.();
  }
  async function paste() { const { mode, paths } = state.clipboard; if (mode === "cut") state.clipboard = null; await transfer(paths, s.path, mode); }
  async function trash(paths) {
    try {
      const res = await apiFetch("api/files/trash", { method: "POST", body: { paths } });
      updateUsage(res.usage); notifyTrashChanged(); load();
      toast(L(`已移入回收站：${count(paths.length)}`, `Moved to Trash: ${count(paths.length)}`), { type: "ok", duration: 6000, actionLabel: tr("undo"), onAction: async () => {
        try { for (const t of res.trashed) await apiFetch("api/trash/restore", { method: "POST", body: { id: t.id, onConflict: "keep-both" } }); notifyTrashChanged(); load(); } catch (err) { fail(err); }
      } });
    } catch (err) { fail(err); }
  }
  async function zip(paths) {
    const name = `${(paths.length === 1 ? paths[0].split("/").pop() : "") || "files"}.zip`;
    try {
      const res = await apiFetch("api/zip/export", { method: "POST", body: { paths, name: "files.zip" }, rawResponse: true });
      const url = URL.createObjectURL(await res.blob()); download(url, name); setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) { fail(err); }
  }

  async function upload(files) {
    if (readOnly()) { toast(L("这里不能放文件，请换到工作区。", "Files go into the workspace, not here."), { type: "error" }); return; }
    const dir = s.path;
    for (const file of files) {
      const job = { name: file.name, pct: 0, stopped: false, stop() { this.stopped = true; } };
      let id = "";
      try {
        const begun = await settle(file.name, (onConflict) => apiFetch("api/upload/begin", { method: "POST", body: { targetDir: dir, name: file.name, size: file.size, onConflict } }));
        if (!begun) continue;
        id = begun.uploadId; s.uploads.push(job); renderTray();
        for (let at = 0; at < file.size && !job.stopped; at += CHUNK) {
          await apiFetch(`api/upload/chunk?uploadId=${enc(id)}`, { method: "POST", body: file.slice(at, at + CHUNK) });
          job.pct = Math.min(100, ((at + CHUNK) / file.size) * 100); renderTray();
        }
        if (job.stopped) await apiFetch("api/upload/abort", { method: "POST", body: { uploadId: id } });
        else updateUsage((await apiFetch("api/upload/complete", { method: "POST", body: { uploadId: id } })).usage);
      } catch (err) {
        toast(`${file.name}：${err.message}`, { type: "error" });
        if (id) apiFetch("api/upload/abort", { method: "POST", body: { uploadId: id } }).catch(() => {});
      }
      s.uploads = s.uploads.filter((u) => u !== job); renderTray();
    }
    load();
  }

  const kind = (e) => (e.dataTransfer?.types.includes("Files") ? "files" : e.dataTransfer?.types.includes("application/x-hob-paths") ? "paths" : null);
  main.addEventListener("dragover", (e) => {
    if (!kind(e) || readOnly()) return;
    e.preventDefault();
    drop.hidden = kind(e) !== "files"; drop.textContent = L("松手上传到这里", "Drop to upload here");
  });
  main.addEventListener("dragleave", (e) => { if (!main.contains(e.relatedTarget)) drop.hidden = true; });
  main.addEventListener("drop", (e) => {
    const what = kind(e); drop.hidden = true;
    if (!what) return;
    e.preventDefault();
    if (what === "files") { upload([...e.dataTransfer.files]); return; }
    const paths = draggedPaths(e).filter((p) => p.slice(0, p.lastIndexOf("/")).replace(/:$/, ":/") !== s.path);
    if (paths.length && !readOnly()) transfer(paths, s.path, "cut");
  });
  picker.addEventListener("change", () => { upload([...picker.files]); picker.value = ""; });
  view.addEventListener("click", () => { s.selected.clear(); view.querySelectorAll(".selected").forEach((n) => n.classList.remove("selected")); renderStatus(); });
  onMenu(view, (e) => { if (readOnly()) return; openContextMenu(e.clientX, e.clientY, [
    { label: tr("newFolder"), action: () => create("mkdir") }, { label: tr("newFile"), action: () => create("touch") }, { label: L("上传文件", "Upload files"), action: () => picker.click() },
    ...(state.clipboard?.paths.length ? ["sep", { label: tr("paste"), action: paste }] : []),
    "sep", { label: L("打包下载这个文件夹", "Download this folder as ZIP"), action: () => zip([s.path]) },
  ]); });
  view.addEventListener("keydown", (e) => {
    const item = s.items.find((i) => i.path === document.activeElement?.dataset?.path) || s.items.find((i) => s.selected.has(i.path)); const cmd = e.metaKey || e.ctrlKey; const paths = s.selected.size ? [...s.selected] : item ? [item.path] : [];
    if (e.key === "Enter" && item) open(item);
    else if ((e.key === "Delete" || (e.key === "Backspace" && e.metaKey)) && paths.length && !readOnly()) trash(paths);
    else if (e.key === "F2" && item && !readOnly()) rename(item);
    else if (cmd && (e.key === "c" || e.key === "x") && paths.length) { state.clipboard = { mode: e.key === "x" && !readOnly() ? "cut" : "copy", paths }; renderBar(); }
    else if (cmd && e.key === "v" && state.clipboard?.paths.length && !readOnly()) paste();
    else if (cmd && e.key === "a") { s.items.forEach((i) => s.selected.add(i.path)); renderView(); renderStatus(); } else return;
    e.preventDefault();
  });
  let typing = 0;
  search.addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(async () => { s.q = search.value.trim(); try { await fetchItems(); } catch (err) { s.error = err.message; } renderView(); renderStatus(); }, 200); });

  const onTrash = () => { renderSide(); if (s.mode === "trash") load(); };
  const onLook = () => render();
  state.onTrashChanged.push(onTrash); state.onUsageChanged.push(renderSide); state.onSettingsChanged.push(onLook);
  const watch = setInterval(follow, 6000);
  load();
  return {
    openPath: go, refresh: load,
    destroy() {
      clearInterval(watch);
      state.onTrashChanged = state.onTrashChanged.filter((f) => f !== onTrash); state.onUsageChanged = state.onUsageChanged.filter((f) => f !== renderSide); state.onSettingsChanged = state.onSettingsChanged.filter((f) => f !== onLook);
    },
  };
}
