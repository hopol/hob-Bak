// Core shared state, relative API client, i18n, safe renderers, dialogs & toasts.

export const state = {
  bootstrap: null,
  settings: null,
  usage: null,
  windows: [],
  focusedWindowId: null,
  nextZ: 20,
  clipboard: null, // { mode: 'copy'|'cut', paths: [] }
  appInstances: new Map(), // winId -> controller
  onSettingsChanged: [],
  onUsageChanged: [],
  onTrashChanged: [],
  windowManager: null,
  systemSnapshot: null,
  hobApps: [], // the user's other Hob apps
  can: { apps: false, handoff: false, image: false }, // what Hob offers here
  notes: [],
};

/** The interface language: the one chosen in the settings, or the browser's. */
export const lang = () => {
  const chosen = state.settings?.locale;
  return chosen === "zh" || chosen === "en" ? chosen : /^zh/i.test(navigator.language) ? "zh" : "en";
};
/** One text in both languages, where it is used. */
export const L = (zh, en) => (lang() === "zh" ? zh : en);

export const isMobile = () => window.innerWidth <= 768;

export const I18N = {
  zh: {
    searchPlaceholder: "搜索应用与文件…",
    launcherPlaceholder: "搜索应用或输入文件名…",
    workspace: "工作区",
    recent: "最近修改",
    trash: "回收站",
    hostRo: "只读挂载",
    newFolder: "新建文件夹",
    newFile: "新建文件",
    upload: "上传",
    exportZip: "导出 ZIP",
    rename: "重命名",
    copy: "复制",
    cut: "剪切",
    paste: "粘贴",
    download: "下载",
    moveToTrash: "移入回收站",
    restore: "还原",
    deleteForever: "彻底删除",
    emptyTrash: "清空回收站",
    open: "打开",
    openInEditor: "在编辑器中打开",
    openInPreview: "在预览中打开",
    copyPath: "复制路径",
    details: "详情",
    refresh: "刷新",
    cancel: "取消",
    confirm: "确定",
    save: "保存",
    discard: "放弃更改",
    keepBoth: "保留两者",
    replace: "替换",
    noFiles: "这里还是空的",
    noFilesHint: "点击「新建文件」「新建文件夹」或拖拽文件到此处上传",
    noResults: "没有匹配的文件",
    noTrash: "回收站是空的",
    name: "名称",
    type: "类型",
    size: "大小",
    modified: "修改时间",
    conflictTitle: "检测到同名冲突",
    unsavedTitle: "有未保存的更改",
    undo: "撤销",
    more: "更多",
    apps: "应用",
    settings: "设置",
    files: "文件",
    system: "系统监控",
  },
  en: {
    searchPlaceholder: "Search apps & files…",
    launcherPlaceholder: "Search apps or files…",
    workspace: "Workspace",
    recent: "Recent",
    trash: "Trash",
    hostRo: "Read-only Mount",
    newFolder: "New Folder",
    newFile: "New File",
    upload: "Upload",
    exportZip: "Export ZIP",
    rename: "Rename",
    copy: "Copy",
    cut: "Cut",
    paste: "Paste",
    download: "Download",
    moveToTrash: "Move to Trash",
    restore: "Restore",
    deleteForever: "Delete Permanently",
    emptyTrash: "Empty Trash",
    open: "Open",
    openInEditor: "Open in Editor",
    openInPreview: "Open in Preview",
    copyPath: "Copy Path",
    details: "Details",
    refresh: "Refresh",
    cancel: "Cancel",
    confirm: "OK",
    save: "Save",
    discard: "Discard",
    keepBoth: "Keep Both",
    replace: "Replace",
    noFiles: "This folder is empty",
    noFilesHint: "Create a file/folder or drag files here to upload",
    noResults: "No matching items",
    noTrash: "Trash is empty",
    name: "Name",
    type: "Type",
    size: "Size",
    modified: "Modified",
    conflictTitle: "Name Conflict",
    unsavedTitle: "Unsaved Changes",
    undo: "Undo",
    more: "More",
    apps: "Apps",
    settings: "Settings",
    files: "Files",
    system: "System",
  },
};

export function tr(key) {
  return I18N[lang()][key] ?? I18N.en[key] ?? key;
}

export function appName(meta) {
  return typeof meta.name === "string" ? meta.name : (meta.name?.[lang()] || meta.name?.en || meta.id);
}

export function appDesc(meta) {
  return typeof meta.description === "string" ? meta.description : (meta.description?.[lang()] || meta.description?.en || "");
}

const ERRORS_ZH = {
  BINARY_FILE: "这不是文本文件，请用「预览」打开。", CONFLICT: "这里已经有同名的项目。", NOT_FOUND: "找不到这个文件或文件夹。", NOT_DIR: "目标不是文件夹。", NOT_FILE: "这不是一个文件。",
  INVALID_PATH: "这个位置不能这样操作。", INVALID_MOVE: "不能把文件夹移到它自己里面。", INVALID_NAME: "这个名称不能用。", READ_ONLY: "这里的文件只能查看，不能修改。", SENSITIVE_PATH: "这个文件可能含有密钥，不在这里显示。",
  FORBIDDEN_TYPE: "这种文件不能上传。", FORBIDDEN_CONTENT: "这种文件不能上传。", FILE_TOO_LARGE: "文件太大。", TOO_LARGE: "文件太大，无法在这里编辑。", BODY_TOO_LARGE: "内容太大。", ZIP_LIMIT: "内容太多，无法打包，请分批导出。",
  QUOTA_EXCEEDED: "空间不足，请先清理一些文件。", UPLOAD_NOT_FOUND: "上传已中断，请重新上传。", HOB_UNAVAILABLE: "暂时连接不上 Hob。", SYMLINK_DENIED: "快捷方式（符号链接）不能在这里打开。",
};

export async function apiFetch(relPath, options = {}) {
  const url = relPath.replace(/^\/+/, ""); // strictly relative
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  if (body && typeof body === "object" && !(body instanceof Blob) && !(body instanceof ArrayBuffer) && !(body instanceof Uint8Array)) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(body);
  }
  const res = await fetch(url, { ...options, headers, body });
  const ct = res.headers.get("content-type") || "";
  if (options.rawResponse) {
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        if (j?.error) msg = j.error;
      } catch { /* ignore */ }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return res;
  }
  const data = ct.includes("application/json") ? await res.json() : await res.text();
  if (!res.ok) {
    const err = new Error((lang() === "zh" && ERRORS_ZH[data?.code]) || (data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data?.code;
    err.payload = data;
    throw err;
  }
  return data;
}

export function updateUsage(usage) {
  if (!usage) return;
  state.usage = usage;
  for (const fn of state.onUsageChanged) fn(usage);
}

export function notifyTrashChanged() {
  for (const fn of state.onTrashChanged) fn();
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || !Number.isFinite(Number(bytes))) return "—";
  const b = Number(bytes);
  if (b < 1024) return `${b} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = b / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[i]}`;
}

export function formatDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch]);
}

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "html") node.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
  }
  return node;
}

export function toast(message, { type = "info", actionLabel = null, onAction = null, duration = 3500 } = {}) {
  const stack = document.getElementById("toast-stack");
  if (!stack) return;
  const node = el("div", { class: `toast ${type}` }, [
    el("span", { class: "toast-msg", text: message }),
  ]);
  if (actionLabel && onAction) {
    const btn = el("button", {
      type: "button",
      class: "btn btn-sm btn-primary",
      text: actionLabel,
      onClick: () => {
        node.remove();
        onAction();
      },
    });
    node.append(btn);
  }
  stack.append(node);
  setTimeout(() => node.remove(), duration);
}

export function openContextMenu(x, y, items) {
  const menu = document.getElementById("context-menu");
  menu.innerHTML = "";
  for (const item of items) {
    if (item === "sep") {
      menu.append(el("div", { class: "ctx-sep" }));
      continue;
    }
    const btn = el("button", {
      type: "button",
      class: `ctx-item${item.danger ? " danger" : ""}`,
      disabled: item.disabled || false,
      text: item.label,
      onClick: () => {
        closeContextMenu();
        item.action?.();
      },
    });
    menu.append(btn);
  }
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;
}

/** Right click with a mouse, long press with a finger. */
export function onMenu(node, handler) {
  let timer = 0;
  const stop = () => clearTimeout(timer);
  node.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); if (e.pointerType !== "touch") handler(e); });
  node.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    e.stopPropagation();
    const at = { clientX: e.clientX, clientY: e.clientY };
    // lifting the finger clicks whatever is under it by then, which is the menu that just opened
    const swallow = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
    timer = setTimeout(() => {
      addEventListener("click", swallow, true);
      addEventListener("pointerup", () => setTimeout(() => removeEventListener("click", swallow, true), 60), { once: true, capture: true });
      navigator.vibrate?.(8); handler(at);
    }, 430);
    const move = (ev) => { if (Math.hypot(ev.clientX - at.clientX, ev.clientY - at.clientY) > 8) stop(); };
    node.addEventListener("pointermove", move);
    for (const end of ["pointerup", "pointercancel"]) node.addEventListener(end, () => { stop(); node.removeEventListener("pointermove", move); }, { once: true });
  });
}

/** Upload one file into a workspace folder; a name that is taken gets a number. */
export async function uploadTo(file, targetDir) {
  const { uploadId } = await apiFetch("api/upload/begin", { method: "POST", body: { targetDir, name: file.name, size: file.size, onConflict: "keep-both" } });
  for (let offset = 0; offset < file.size; offset += 2 ** 21) {
    await apiFetch(`api/upload/chunk?uploadId=${encodeURIComponent(uploadId)}`, { method: "POST", body: file.slice(offset, offset + 2 ** 21) });
  }
  const { item, usage } = await apiFetch("api/upload/complete", { method: "POST", body: { uploadId } });
  updateUsage(usage);
  return item;
}

export function closeContextMenu() {
  const menu = document.getElementById("context-menu");
  if (menu) menu.hidden = true;
}

export function showModal({ title, bodyNode, buttons = [] }) {
  const root = document.getElementById("modal-root");
  root.innerHTML = "";
  const prevFocus = document.activeElement;

  const close = (val) => {
    root.hidden = true;
    root.innerHTML = "";
    prevFocus?.focus?.();
    return val;
  };

  return new Promise((resolve) => {
    const actionsEl = el("div", { class: "modal-actions" });
    for (const b of buttons) {
      actionsEl.append(
        el("button", {
          type: "button",
          class: `btn${b.primary ? " btn-primary" : ""}${b.danger ? " btn-danger" : ""}`,
          text: b.label,
          onClick: () => {
            if (b.validate && !b.validate()) return;
            const value = b.value !== undefined ? (typeof b.value === "function" ? b.value() : b.value) : b.id;
            close();
            resolve(value);
          },
        }),
      );
    }
    const card = el("div", { class: "modal-card", role: "dialog", "aria-modal": "true" }, [
      el("h3", { class: "modal-title", text: title }),
      el("div", { class: "modal-body" }, bodyNode),
      actionsEl,
    ]);
    root.append(card);
    root.hidden = false;
    root.onclick = (e) => {
      if (e.target === root) {
        close();
        resolve(null);
      }
    };
    const focusable = card.querySelector("input, textarea, select, button.btn-primary, button");
    focusable?.focus?.();
  });
}

export function confirmDialog(title, message, { danger = false, confirmLabel = null } = {}) {
  return showModal({
    title,
    bodyNode: el("div", { text: message }),
    buttons: [
      { label: tr("cancel"), id: false },
      { label: confirmLabel || tr("confirm"), id: true, primary: !danger, danger },
    ],
  });
}

export function promptDialog(title, message, defaultValue = "") {
  const input = el("input", { class: "field-input", type: "text", value: defaultValue });
  const wrap = el("div", {}, [el("div", { text: message }), input]);
  setTimeout(() => {
    input.focus();
    const dot = defaultValue.lastIndexOf(".");
    if (dot > 0) input.setSelectionRange(0, dot);
    else input.select();
  }, 10);
  const promise = showModal({
    title,
    bodyNode: wrap,
    buttons: [
      { label: tr("cancel"), value: null },
      { label: tr("confirm"), primary: true, value: () => input.value.trim(), validate: () => Boolean(input.value.trim()) },
    ],
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const ok = document.querySelector("#modal-root .btn-primary");
      ok?.click();
    }
  });
  return promise;
}

export function conflictDialog(name) {
  const msg = lang() === "en"
    ? `"${name}" already exists here. Choose how to proceed:`
    : `此处已存在「${name}」。请选择处理方式：`;
  return showModal({
    title: tr("conflictTitle"),
    bodyNode: el("div", { text: msg }),
    buttons: [
      { label: tr("cancel"), value: "cancel" },
      { label: tr("replace"), danger: true, value: "replace" },
      { label: tr("keepBoth"), primary: true, value: "keep-both" },
    ],
  });
}

// Lightweight safe regex-based syntax highlighter (returns escaped HTML string).
export function highlightCode(source, fileName = "") {
  const ext = String(fileName || "").toLowerCase().slice(String(fileName || "").lastIndexOf("."));
  const text = String(source ?? "");
  const code = escapeHtml(text);

  if (ext === ".json") {
    return code
      .replace(/("(?:\\.|[^"\\])*")(\s*:)?/g, (_, str, colon) =>
        colon ? `<span class="tok-key">${str}</span>${colon}` : `<span class="tok-str">${str}</span>`,
      )
      .replace(/\b(true|false|null)\b/g, `<span class="tok-kw">$1</span>`)
      .replace(/\b(-?\d+(?:\.\d+)?)\b/g, `<span class="tok-num">$1</span>`);
  }

  if (ext === ".md" || ext === ".markdown") {
    return code
      .replace(/^(#{1,6}\s+.*)$/gm, `<span class="tok-kw">$1</span>`)
      .replace(/(`[^`\n]+`)/g, `<span class="tok-str">$1</span>`)
      .replace(/^(\s*[-*+]\s|\s*&gt;\s)/gm, `<span class="tok-fn">$1</span>`);
  }

  if (ext === ".html" || ext === ".htm" || ext === ".xml" || ext === ".svg") {
    return code
      .replace(/(&lt;!--[\s\S]*?--&gt;)/g, `<span class="tok-cmt">$1</span>`)
      .replace(/(&lt;\/?[a-zA-Z0-9:-]+)/g, `<span class="tok-kw">$1</span>`)
      .replace(/(&quot;[^&]*?&quot;)/g, `<span class="tok-str">$1</span>`);
  }

  if (ext === ".css") {
    return code
      .replace(/(\/\*[\s\S]*?\*\/)/g, `<span class="tok-cmt">$1</span>`)
      .replace(/([a-z-]+)(\s*:)/g, `<span class="tok-key">$1</span>$2`)
      .replace(/(#[0-9a-fA-F]{3,8})\b/g, `<span class="tok-num">$1</span>`);
  }

  // JS/TS/Python/Shell/YAML/SQL/Go/Rust generic tokenizer
  const kwList = ext === ".py"
    ? "def|class|return|import|from|as|if|elif|else|for|while|break|continue|try|except|finally|with|lambda|pass|True|False|None|and|or|not|in|is|async|await|yield"
    : ext === ".sh"
      ? "if|then|elif|else|fi|for|do|done|while|case|esac|function|return|export|local|echo|exit|true|false"
      : ext === ".sql"
        ? "SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|DROP|ALTER|JOIN|LEFT|RIGHT|ON|AND|OR|NOT|NULL|AS|ORDER|BY|GROUP|LIMIT|DISTINCT"
        : "const|let|var|function|return|export|import|from|default|class|extends|new|if|else|for|of|in|while|do|switch|case|break|continue|try|catch|finally|throw|async|await|typeof|instanceof|true|false|null|undefined|this|interface|type|func|package|fn|pub|mut|match";

  const commentRe = (ext === ".py" || ext === ".sh" || ext === ".yaml" || ext === ".yml" || ext === ".toml")
    ? "(#[^\\n]*)"
    : "(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)";

  const pattern = new RegExp(
    `${commentRe}|(&quot;(?:\\\\.|[^&]|&(?!quot;))*?&quot;|&#39;(?:\\\\.|[^&]|&(?!#39;))*?&#39;|\`[^\`]*\`)|\\b(${kwList})\\b|\\b(\\d+(?:\\.\\d+)?)\\b`,
    "g",
  );
  return code.replace(pattern, (m, cmt, str, kw, num) => {
    if (cmt) return `<span class="tok-cmt">${cmt}</span>`;
    if (str) return `<span class="tok-str">${str}</span>`;
    if (kw) return `<span class="tok-kw">${kw}</span>`;
    if (num) return `<span class="tok-num">${num}</span>`;
    return m;
  });
}

// Safe Markdown renderer: raw HTML is always escaped; images render as alt-text placeholders (no network loads).
export function renderSafeMarkdown(source) {
  const lines = String(source ?? "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inCode = false;
  let codeBuf = [];
  let inList = false;

  const flushList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };

  const inlineFormat = (text) => {
    let s = escapeHtml(text);
    // Images -> safe placeholder (never load external or arbitrary URLs)
    s = s.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt) =>
      `<span class="md-img-placeholder">${alt || L("图片", "image")}</span>`,
    );
    // Links -> allow only safe https/http/mailto or relative
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, rawUrl) => {
      const u = rawUrl.replace(/&amp;/g, "&");
      if (/^(?:https?:|mailto:)/i.test(u)) {
        return `<a href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      }
      return label;
    });
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    return s;
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      flushList();
      if (inCode) {
        out.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
        codeBuf = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(line);
      continue;
    }
    if (!line.trim()) {
      flushList();
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flushList();
      const lvl = h[1].length;
      out.push(`<h${lvl}>${inlineFormat(h[2])}</h${lvl}>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      flushList();
      out.push(`<blockquote>${inlineFormat(line.replace(/^>\s?/, ""))}</blockquote>`);
      continue;
    }
    const li = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (li) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${inlineFormat(li[1])}</li>`);
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      flushList();
      out.push("<hr/>");
      continue;
    }
    flushList();
    out.push(`<p>${inlineFormat(line)}</p>`);
  }
  flushList();
  if (inCode) out.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
  return out.join("\n");
}
