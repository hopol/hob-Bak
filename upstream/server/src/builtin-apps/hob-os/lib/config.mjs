import { existsSync, mkdirSync, realpathSync, statfsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, isAbsolute, join, resolve } from "node:path";

export const APP_VERSION = "1.1.0";
export const SPEC_VERSION = "1.0";

export const MAX_UPLOAD_FILE_BYTES = 256 * 1024 * 1024; // 256 MiB
export const MAX_TEXT_EDIT_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_ZIP_EXPORT_BYTES = 256 * 1024 * 1024; // 256 MiB
export const MAX_ZIP_EXPORT_ENTRIES = 2000;
export const MAX_ZIP_LIST_ENTRIES = 1000;
export const MAX_SEARCH_RESULTS = 200;
export const MAX_AUDIT_ENTRIES = 1000;
export const MAX_TERMINAL_OUTPUT_BYTES = 64 * 1024;
export const UPLOAD_TTL_MS = 60 * 60 * 1000; // 1 hour

export const DEFAULT_SETTINGS = Object.freeze({
  locale: "auto",
  theme: "auto",
  accentColor: "#E8652A",
  wallpaper: "camp",
  wallpaperPath: "",
  desktopClock: true,
  fontScale: 1.0,
  windowAnimations: true,
  editorVimMode: false,
  editorWordWrap: false,
  editorMinimap: false,
  editorTabSize: 2,
  terminalFontSize: 13,
  dockPosition: "bottom",
  layoutRestore: true,
  pinnedApps: ["files", "notes", "editor", "terminal", "settings"],
  desktopPositions: {},
});

export const ALLOWED_WALLPAPERS = new Set(["camp", "camp-day", "camp-sunset", "camp-night", "paper", "ink", "photo"]);
export const ALLOWED_DOCK_POSITIONS = new Set(["bottom", "left", "right"]);
export const ALLOWED_THEMES = new Set(["light", "dark", "auto"]);
export const ALLOWED_LOCALES = new Set(["auto", "zh", "en"]);

const FORBIDDEN_UPLOAD_EXT = new Set([
  ".exe", ".dll", ".msi", ".dmg", ".pkg", ".app", ".deb", ".rpm",
  ".jar", ".bat", ".cmd", ".ps1", ".sh", ".bash", ".zsh", ".fish",
  ".com", ".scr", ".vbs", ".vbe", ".pif", ".pem", ".key", ".p12", ".pfx", ".kdbx",
]);

const FORBIDDEN_UPLOAD_NAMES = new Set([
  ".env", ".env.local", ".env.production", ".env.development", ".env.staging", ".env.test",
  "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa",
  "credentials.json", "secrets.json", ".htpasswd", ".netrc", "authorized_keys", "known_hosts",
]);

const SENSITIVE_HOST_EXT = new Set([
  ".pem", ".key", ".p12", ".pfx", ".kdbx", ".jks", ".keystore", ".crt",
]);

const SENSITIVE_HOST_NAMES = new Set([
  ".env", ".netrc", ".htpasswd", ".npmrc", ".pypirc", ".git-credentials",
  "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa",
  "credentials.json", "secrets.json", "config.json", "shadow", "passwd",
]);

const SENSITIVE_HOST_DIRS = new Set([
  ".ssh", ".gnupg", ".aws", ".kube", ".docker", ".config",
]);

const PRIV_KEY_MARKERS = [
  ["-----BEG", "IN ", "PRIVATE", " KEY-----"].join(""),
  ["-----BEG", "IN RSA ", "PRIVATE", " KEY-----"].join(""),
  ["-----BEG", "IN EC ", "PRIVATE", " KEY-----"].join(""),
  ["-----BEG", "IN DSA ", "PRIVATE", " KEY-----"].join(""),
  ["-----BEG", "IN OPENSSH ", "PRIVATE", " KEY-----"].join(""),
  ["-----BEG", "IN PGP ", "PRIVATE", " KEY BLOCK-----"].join(""),
  ["-----BEG", "IN ENCRYPTED ", "PRIVATE", " KEY-----"].join(""),
];

export function loadConfig() {
  const port = Number(process.env.PORT || 3000);
  const title = String(process.env.HOBOS_TITLE || "Hob OS").trim().slice(0, 64) || "Hob OS";
  const rawDataDir = String(process.env.HOB_APP_DATA || "").trim();
  const dataDir = resolve(rawDataDir || join(tmpdir(), "hob-os-data"));
  const workspaceDir = join(dataDir, "workspace");
  const trashDir = join(dataDir, "trash");
  const uploadsDir = join(dataDir, "uploads");
  const settingsFile = join(dataDir, "settings.json");
  const layoutFile = join(dataDir, "layout.json");
  const trashMetaFile = join(dataDir, "trash.json");
  const auditFile = join(dataDir, "audit.jsonl");

  mkdirSync(workspaceDir, { recursive: true });
  mkdirSync(trashDir, { recursive: true });
  mkdirSync(uploadsDir, { recursive: true });

  // The folder chosen in the settings, or else the assistant's own work folder.
  const chosen = String(process.env.HOBOS_READONLY_DIR || "").trim();
  const readonlyRaw = chosen || String(process.env.HOB_WORK_DIR || "").trim();
  let readonlyRoot = null;
  let readonlyLabel = null;
  if (readonlyRaw && isAbsolute(readonlyRaw) && existsSync(readonlyRaw)) {
    try {
      const real = realpathSync(readonlyRaw);
      if (statSync(real).isDirectory()) {
        readonlyRoot = real;
        readonlyLabel = chosen ? basename(real) || real : null;
      }
    } catch {
      readonlyRoot = null;
    }
  }

  const quotaInfo = computeQuota(dataDir, String(process.env.HOBOS_QUOTA_GB || "").trim());

  return {
    port,
    title,
    dataDir,
    dataIsolated: Boolean(rawDataDir),
    workspaceDir,
    trashDir,
    uploadsDir,
    settingsFile,
    layoutFile,
    trashMetaFile,
    auditFile,
    readonlyRoot,
    readonlyLabel,
    quotaInfo,
    terminalUsername: "hob",
    assistantName: "hob-os",
  };
}

export function computeQuota(dataDir, quotaGbEnv) {
  let fsTotalBytes = null;
  let fsFreeBytes = null;
  let fsAvailBytes = null;
  let fsSource = "Unavailable in this runtime";
  try {
    const stats = statfsSync(dataDir);
    const bsize = Number(stats.bsize || stats.frsize || 0);
    if (bsize > 0) {
      fsTotalBytes = Number(stats.blocks) * bsize;
      fsFreeBytes = Number(stats.bfree) * bsize;
      fsAvailBytes = Number(stats.bavail) * bsize;
      fsSource = "Node.js fs.statfsSync(HOB_APP_DATA)";
    }
  } catch {
    // honestly report unavailable
  }

  const manualGb = quotaGbEnv ? Number(quotaGbEnv) : NaN;
  if (Number.isFinite(manualGb) && manualGb > 0) {
    return {
      quotaBytes: Math.round(manualGb * 1024 * 1024 * 1024),
      basis: "manual",
      basisLabel: `Manual HOBOS_QUOTA_GB (${manualGb} GiB)`,
      fsTotalBytes,
      fsFreeBytes,
      fsAvailBytes,
      fsSource,
    };
  }

  if (fsAvailBytes !== null && fsAvailBytes > 0) {
    const half = Math.floor(fsAvailBytes * 0.5);
    return {
      quotaBytes: Math.max(half, 64 * 1024 * 1024),
      basis: "half-of-runtime-available",
      basisLabel: "50% of measured runtime filesystem available space",
      fsTotalBytes,
      fsFreeBytes,
      fsAvailBytes,
      fsSource,
    };
  }

  return {
    quotaBytes: 512 * 1024 * 1024,
    basis: "fallback-512mib",
    basisLabel: "Fallback 512 MiB (runtime filesystem capacity unavailable)",
    fsTotalBytes,
    fsFreeBytes,
    fsAvailBytes,
    fsSource,
  };
}

export function isForbiddenUploadName(fileName) {
  const lower = String(fileName || "").toLowerCase().trim();
  if (!lower) return "Empty filename";
  if (FORBIDDEN_UPLOAD_NAMES.has(lower) || lower.startsWith(".env.")) {
    return `Credential or environment file blocked (${fileName})`;
  }
  const ext = extname(lower);
  if (FORBIDDEN_UPLOAD_EXT.has(ext)) {
    return `Executable, script, or key file extension blocked (${ext})`;
  }
  return null;
}

export function sniffForbiddenContent(buffer) {
  if (!buffer || buffer.length === 0) return null;
  const head = buffer.subarray(0, Math.min(buffer.length, 4096));

  if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) {
    return "Detected Windows PE/MZ executable signature";
  }
  if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) {
    return "Detected Linux ELF binary signature";
  }
  if (head.length >= 4) {
    const magic = head.readUInt32BE(0);
    if (
      magic === 0xfeedface ||
      magic === 0xfeedfacf ||
      magic === 0xcefaedfe ||
      magic === 0xcffaedfe ||
      magic === 0xcafebabe
    ) {
      return "Detected Mach-O executable signature";
    }
  }
  if (head.length >= 2 && head[0] === 0x23 && head[1] === 0x21) {
    return "Detected shell/script shebang (#!)";
  }
  const textSample = head.toString("latin1");
  for (const marker of PRIV_KEY_MARKERS) {
    if (textSample.includes(marker)) {
      return "Detected private key material inside file";
    }
  }
  return null;
}

export function isSensitiveHostSegment(name, isDir = false) {
  const lower = String(name || "").toLowerCase();
  if (isDir && SENSITIVE_HOST_DIRS.has(lower)) return true;
  if (SENSITIVE_HOST_NAMES.has(lower) || lower.startsWith(".env.")) return true;
  if (!isDir && SENSITIVE_HOST_EXT.has(extname(lower))) return true;
  return false;
}

export function validateFilename(rawName) {
  if (typeof rawName !== "string") return { ok: false, error: "Invalid filename" };
  // Preserve dotfiles like .gitignore, trim trailing spaces/dots and leading spaces
  const name = rawName.replace(/^\s+/, "").replace(/[\s.]+$/, "");
  if (!name || name === "." || name === "..") {
    return { ok: false, error: "Filename cannot be empty, '.', or '..'" };
  }
  if (/[\x00-\x1f\x7f/\\:]/.test(name)) {
    return { ok: false, error: "Filename contains forbidden characters (/ \\ : or control chars)" };
  }
  if (name.length > 255) {
    return { ok: false, error: "Filename exceeds 255 characters" };
  }
  return { ok: true, name };
}

const MIME_MAP = {
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".ts": "text/typescript; charset=utf-8",
  ".tsx": "text/typescript; charset=utf-8",
  ".jsx": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".csv": "text/csv; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".toml": "text/plain; charset=utf-8",
  ".ini": "text/plain; charset=utf-8",
  ".conf": "text/plain; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
  ".go": "text/x-go; charset=utf-8",
  ".rs": "text/x-rust; charset=utf-8",
  ".java": "text/x-java; charset=utf-8",
  ".c": "text/x-c; charset=utf-8",
  ".h": "text/x-c; charset=utf-8",
  ".cpp": "text/x-c++; charset=utf-8",
  ".sql": "text/x-sql; charset=utf-8",
  ".sh": "text/x-shellscript; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".zip": "application/zip",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
  ".7z": "application/x-7z-compressed",
  ".rar": "application/vnd.rar",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".epub": "application/epub+zip",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

export function mimeFromName(name) {
  const ext = extname(String(name || "")).toLowerCase();
  return MIME_MAP[ext] || "application/octet-stream";
}

export function classifyFile(name) {
  const ext = extname(String(name || "")).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico", ".svg"].includes(ext)) return "images";
  if ([".mp4", ".webm", ".mov", ".mkv", ".avi"].includes(ext)) return "video";
  if ([".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac"].includes(ext)) return "audio";
  if ([".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".epub"].includes(ext)) return "documents";
  if ([".zip", ".tar", ".gz", ".7z", ".rar", ".bz2", ".xz"].includes(ext)) return "archives";
  if ([
    ".txt", ".md", ".markdown", ".json", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
    ".css", ".html", ".htm", ".xml", ".csv", ".yaml", ".yml", ".toml", ".ini", ".conf",
    ".py", ".go", ".rs", ".java", ".c", ".h", ".cpp", ".sql", ".sh", ".log",
  ].includes(ext)) return "code";
  return "other";
}

export function isTextLike(name) {
  const ext = extname(String(name || "")).toLowerCase();
  if (!ext) return false;
  return [
    ".txt", ".md", ".markdown", ".json", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
    ".css", ".html", ".htm", ".xml", ".svg", ".csv", ".yaml", ".yml", ".toml", ".ini",
    ".conf", ".py", ".go", ".rs", ".java", ".c", ".h", ".cpp", ".sql", ".sh", ".log",
  ].includes(ext);
}

export function isSafePreviewInlineMime(name) {
  const ext = extname(String(name || "")).toLowerCase();
  // HTML/XML/JS/SVG MUST NOT be served script-capably from origin
  if ([".html", ".htm", ".xhtml", ".xml", ".svg", ".js", ".mjs", ".cjs"].includes(ext)) {
    return "text/plain; charset=utf-8";
  }
  return mimeFromName(name);
}

/** A built-in app ("files") or one of the user's Hob apps ("hob:my-notes"). */
const APP_KEY = /^(?:hob:)?[a-z0-9-]{1,80}$/;

export function sanitizeSettings(raw, current = DEFAULT_SETTINGS) {
  const next = { ...current };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return next;
  if (ALLOWED_LOCALES.has(raw.locale)) next.locale = raw.locale;
  if (ALLOWED_THEMES.has(raw.theme)) next.theme = raw.theme;
  if (typeof raw.accentColor === "string" && /^#[0-9a-fA-F]{6}$/.test(raw.accentColor)) {
    next.accentColor = raw.accentColor.toUpperCase();
  }
  if (ALLOWED_WALLPAPERS.has(raw.wallpaper)) next.wallpaper = raw.wallpaper;
  if (typeof raw.wallpaperPath === "string") next.wallpaperPath = raw.wallpaperPath.slice(0, 1024);
  if (typeof raw.desktopClock === "boolean") next.desktopClock = raw.desktopClock;
  if (typeof raw.fontScale === "number" && Number.isFinite(raw.fontScale)) {
    next.fontScale = Math.min(1.3, Math.max(0.85, Math.round(raw.fontScale * 100) / 100));
  }
  if (typeof raw.windowAnimations === "boolean") next.windowAnimations = raw.windowAnimations;
  if (typeof raw.editorVimMode === "boolean") next.editorVimMode = raw.editorVimMode;
  if (typeof raw.editorWordWrap === "boolean") next.editorWordWrap = raw.editorWordWrap;
  if (typeof raw.editorMinimap === "boolean") next.editorMinimap = raw.editorMinimap;
  if (typeof raw.editorTabSize === "number" && [2, 4, 8].includes(raw.editorTabSize)) {
    next.editorTabSize = raw.editorTabSize;
  }
  if (typeof raw.terminalFontSize === "number" && Number.isFinite(raw.terminalFontSize)) {
    next.terminalFontSize = Math.min(20, Math.max(11, Math.round(raw.terminalFontSize)));
  }
  if (ALLOWED_DOCK_POSITIONS.has(raw.dockPosition)) next.dockPosition = raw.dockPosition;
  if (typeof raw.layoutRestore === "boolean") next.layoutRestore = raw.layoutRestore;
  if (Array.isArray(raw.pinnedApps)) {
    next.pinnedApps = raw.pinnedApps.filter((x) => typeof x === "string" && APP_KEY.test(x));
  }
  if (raw.desktopPositions && typeof raw.desktopPositions === "object" && !Array.isArray(raw.desktopPositions)) {
    const clean = {};
    for (const [k, v] of Object.entries(raw.desktopPositions)) {
      if (APP_KEY.test(k) && v && typeof v.x === "number" && typeof v.y === "number" && Number.isFinite(v.x) && Number.isFinite(v.y)) {
        clean[k] = { x: Math.max(0, Math.round(v.x)), y: Math.max(0, Math.round(v.y)) };
      }
    }
    next.desktopPositions = clean;
  }
  return next;
}
