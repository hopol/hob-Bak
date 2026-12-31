// Single authoritative app registry for Hob OS (desktop, dock, launcher, window manager), plus the user's own Hob apps.
import { state } from "./core.js";

/** An app icon: a coloured tile with a white line drawing, the same language as the icons of Hob's own apps. */
const tile = (a, b, paths, ink = "#fff") => `<span class="tile" style="--a:${a};--b:${b}"><svg viewBox="0 0 24 24" fill="none" stroke="${ink}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${paths}</svg></span>`;

export const APP_ICONS = {
  files: tile("#ffb057", "#f0692a", `<path d="M3.5 8A2.5 2.5 0 0 1 6 5.5h3.2l2.1 2.2H18a2.5 2.5 0 0 1 2.5 2.5V16a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 16z" fill="rgba(255,255,255,.22)"/><path d="M3.5 11h17"/>`),
  notes: tile("#ffe07a", "#f7b72c", `<path d="M6.5 4.5h11a2 2 0 0 1 2 2v7l-6 6h-7a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2z" fill="rgba(255,255,255,.45)"/><path d="M19.5 13.5h-4a2 2 0 0 0-2 2v4M8 9h8M8 12.5h3.5"/>`, "#7a4b05"),
  editor: tile("#6bb4ff", "#2f6fed", `<path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4M13.4 5.8l-2.8 12.4"/>`),
  preview: tile("#ff9fbd", "#dd527f", `<rect x="3.5" y="5" width="17" height="14" rx="2.6"/><circle cx="8.6" cy="9.8" r="1.6"/><path d="m4 17 4.6-4.2 3.2 2.8 3.4-3.6 5 4.8"/>`),
  terminal: tile("#4a5060", "#15171d", `<path d="m5.5 8 4 4-4 4"/><path d="M12.5 16.5h6" stroke="#7ee2a0"/>`),
  system: tile("#4ad3c0", "#12857f", `<path d="M3.5 12.5h3.6l2.4-6.5 4.2 12 2.6-7.5 1.2 2h3"/>`),
  mines: tile("#a59bff", "#5b4bd0", `<circle cx="11" cy="13.5" r="5.8" fill="rgba(255,255,255,.22)"/><path d="m15.2 9.3 1.8-1.8M17 7.5c.6-1.6 1.9-1.5 2.6-.6M9 11.6a3 3 0 0 1 2-1.4"/><path d="M20.5 4.2v.01M18.4 3.4v.01M21.3 6.3v.01" stroke-width="2"/>`),
  trash: tile("#c3cad6", "#7d8695", `<path d="M5 7.2h14M9.5 7V5.2h5V7M6.6 7.2l.8 11a1.6 1.6 0 0 0 1.6 1.5h6a1.6 1.6 0 0 0 1.6-1.5l.8-11"/><path d="M10.2 10.8v5M13.8 10.8v5"/>`),
  settings: tile("#96a1b3", "#4a5467", `<circle cx="12" cy="12" r="3"/><path d="M12 3.8v2.4M12 17.8v2.4M3.8 12h2.4M17.8 12h2.4M6.2 6.2l1.7 1.7M16.1 16.1l1.7 1.7M17.8 6.2l-1.7 1.7M7.9 16.1l-1.7 1.7"/>`),
};

export const UI_ICONS = {
  back: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>`,
  launch: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 4.5h6v6M19.5 4.5 11 13M10 5.5H7A2.5 2.5 0 0 0 4.5 8v9A2.5 2.5 0 0 0 7 19.5h9a2.5 2.5 0 0 0 2.5-2.5v-3"/></svg>`,
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="6.2"/><path d="m15.8 15.8 4 4"/></svg>`,
  pin: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h6l-.8 6 3 3.2H6.8l3-3.2zM12 13.2V20"/></svg>`,
  flag: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 20V4.5c4-2 7 2 11 0v8.5c-4 2-7-2-11 0"/></svg>`,
  folder: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" fill="color-mix(in srgb, #E8652A 18%, transparent)" stroke="#E8652A"/></svg>`,
  file: `<svg viewBox="0 0 24 24" fill="none"><path d="M6 3h8l4 4v14H6V3Z" fill="#EFECE6" stroke="#7A7168" stroke-width="1.6" stroke-linejoin="round"/><path d="M14 3v4h4" stroke="#7A7168" stroke-width="1.6" stroke-linejoin="round"/><path d="M9 11h6M9 14.5h6M9 18h4" stroke="#9C9288" stroke-width="1.4" stroke-linecap="round"/></svg>`,
  image: `<svg viewBox="0 0 24 24" fill="none" stroke="#5E8A6E" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="m21 15-5-5-8 8"/></svg>`,
  archive: `<svg viewBox="0 0 24 24" fill="none" stroke="#A87032" stroke-width="1.8"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M12 4v16M9 8h3M12 12h3M9 16h3"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>`,
  harddrive: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 13h18M7 15.5h.01M10 15.5h.01"/></svg>`,
  sun: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`,
  moon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a7 7 0 1 0 10.5 10.5Z"/></svg>`,
  min: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 8h10"/></svg>`,
  max: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3.5" y="3.5" width="9" height="9" rx="1.2"/></svg>`,
  close: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="m4 4 8 8M12 4l-8 8"/></svg>`,
  grid: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>`,
  list: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg>`,
  upload: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5M4 18v2h16v-2"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9M19.5 4.5V9H15"/></svg>`,
  more: `<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="6" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="18" cy="12" r="1.8"/></svg>`,
};

export const APP_REGISTRY = [
  { id: "files", name: { zh: "文件", en: "Files" }, description: { zh: "工作区、助手的文件、上传和下载", en: "Your workspace, the assistant's files, uploads" }, icon: APP_ICONS.files, singleton: false, defaultSize: { width: 860, height: 540 }, minSize: { width: 420, height: 320 } },
  { id: "notes", name: { zh: "便签", en: "Notes" }, description: { zh: "随手记，可以贴在桌面上", en: "Quick notes that can stick to the desktop" }, icon: APP_ICONS.notes, singleton: true, defaultSize: { width: 640, height: 480 }, minSize: { width: 300, height: 260 } },
  { id: "editor", name: { zh: "编辑器", en: "Editor" }, description: { zh: "文本、代码和 Markdown", en: "Text, code and Markdown" }, icon: APP_ICONS.editor, singleton: true, defaultSize: { width: 860, height: 540 }, minSize: { width: 440, height: 320 },
    opensFileTypes: [".txt", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".json", ".css", ".xml", ".yaml", ".yml", ".toml", ".ini", ".py", ".go", ".rs", ".java", ".c", ".h", ".cpp", ".sql", ".sh", ".log"] },
  { id: "terminal", name: { zh: "终端", en: "Terminal" }, description: { zh: "浏览和整理文件的命令行", en: "A command line for your files" }, icon: APP_ICONS.terminal, singleton: false, dark: true, defaultSize: { width: 700, height: 440 }, minSize: { width: 380, height: 260 } },
  { id: "system", name: { zh: "系统监控", en: "System" }, description: { zh: "处理器、内存和存储空间", en: "Processor, memory and storage" }, icon: APP_ICONS.system, singleton: true, defaultSize: { width: 720, height: 540 }, minSize: { width: 340, height: 320 } },
  { id: "mines", name: { zh: "扫雷", en: "Mines" }, description: { zh: "经典小游戏", en: "The classic" }, icon: APP_ICONS.mines, singleton: true, defaultSize: { width: 380, height: 500 }, minSize: { width: 330, height: 420 } },
  { id: "trash", name: { zh: "回收站", en: "Trash" }, description: { zh: "还原或彻底删除", en: "Restore or delete for good" }, icon: APP_ICONS.trash, singleton: true, defaultSize: { width: 720, height: 440 }, minSize: { width: 380, height: 280 } },
  { id: "settings", name: { zh: "设置", en: "Settings" }, description: { zh: "壁纸、外观、编辑器和存储", en: "Wallpaper, appearance, editor and storage" }, icon: APP_ICONS.settings, singleton: true, defaultSize: { width: 760, height: 560 }, minSize: { width: 400, height: 320 } },
  // opened by files, never on its own
  { id: "preview", name: { zh: "预览", en: "Preview" }, description: { zh: "图片、PDF、音视频和压缩包", en: "Pictures, PDF, media and archives" }, icon: APP_ICONS.preview, inner: true, singleton: false, defaultSize: { width: 760, height: 540 }, minSize: { width: 320, height: 280 },
    opensFileTypes: [".md", ".markdown", ".html", ".htm", ".csv", ".tsv", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico", ".svg", ".pdf", ".mp3", ".wav", ".ogg", ".flac", ".m4a", ".mp4", ".webm", ".mov", ".zip"] },
];

const hobMeta = (app) => ({
  id: `hob:${app.id}`, hob: app, name: app.name, description: app.summary, singleton: true,
  icon: `<span class="tile"><img src="${app.icon}" alt="" draggable="false"></span>`,
  defaultSize: { width: 960, height: 640 }, minSize: { width: 320, height: 260 },
});

export function getAppMeta(id) {
  if (!id.startsWith("hob:")) return APP_REGISTRY.find((a) => a.id === id) || null;
  const app = state.hobApps.find((a) => `hob:${a.id}` === id);
  return app ? hobMeta(app) : null;
}

/** Everything that can be opened: the built-in apps, then the user's Hob apps. */
export const allApps = () => [...APP_REGISTRY.filter((a) => !a.inner), ...state.hobApps.map(hobMeta)];

export function routeAppForItem(item) {
  if (!item) return "preview";
  if (item.kind === "folder") return "files";
  const lower = String(item.name || "").toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot) : "";
  const previewApp = getAppMeta("preview");
  if (previewApp && previewApp.opensFileTypes.includes(ext)) return "preview";
  const editorApp = getAppMeta("editor");
  if (editorApp && editorApp.opensFileTypes.includes(ext)) return "editor";
  if (item.mime && item.mime.startsWith("text/")) return "editor";
  return "preview";
}

const FILE_TINTS = { images: "#4f9d7b", video: "#c2583f", audio: "#8a63c9", documents: "#c98a2b", archives: "#a0713a", code: "#3f7bd9", other: "#8b8f98" };
/** A sheet of paper with the file's extension on it, or a folder. */
export function fileIcon(item) {
  if (item.kind === "folder") return `<svg viewBox="0 0 48 48"><path d="M5 13a4 4 0 0 1 4-4h9.4a4 4 0 0 1 2.9 1.2L24 13h15a4 4 0 0 1 4 4v3H5z" fill="#e8772f"/><rect x="5" y="17" width="38" height="23" rx="4" fill="#ffab57"/><rect x="5" y="17" width="38" height="2" fill="#ffc98d" opacity=".8"/></svg>`;
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(item.name || "")?.[1] || "").toUpperCase().slice(0, 4);
  const tint = FILE_TINTS[item.category] || FILE_TINTS.other;
  return `<svg viewBox="0 0 48 48"><path d="M11 8a4 4 0 0 1 4-4h13l10 10v26a4 4 0 0 1-4 4H15a4 4 0 0 1-4-4z" fill="#fff"/><path d="M28 4l10 10h-7a3 3 0 0 1-3-3z" fill="#d9dde4"/><path d="M11 8a4 4 0 0 1 4-4h13l10 10v26a4 4 0 0 1-4 4H15a4 4 0 0 1-4-4z" fill="none" stroke="rgba(20,20,40,.14)"/><path d="M16.5 17.5h11M16.5 22h15" stroke="#c9ced8" stroke-width="1.8" stroke-linecap="round"/>${ext ? `<rect x="7" y="28" width="${10 + ext.length * 5.4}" height="11" rx="3" fill="${tint}"/><text x="12" y="36.2" font-family="ui-sans-serif,system-ui,sans-serif" font-size="8" font-weight="700" fill="#fff">${ext}</text>` : ""}</svg>`;
}
