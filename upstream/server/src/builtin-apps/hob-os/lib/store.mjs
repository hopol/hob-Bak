import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import {
  classifyFile,
  DEFAULT_SETTINGS,
  isForbiddenUploadName,
  isSensitiveHostSegment,
  MAX_AUDIT_ENTRIES,
  MAX_SEARCH_RESULTS,
  MAX_TEXT_EDIT_BYTES,
  MAX_UPLOAD_FILE_BYTES,
  MAX_ZIP_EXPORT_BYTES,
  MAX_ZIP_EXPORT_ENTRIES,
  mimeFromName,
  sanitizeSettings,
  sniffForbiddenContent,
  UPLOAD_TTL_MS,
  validateFilename,
} from "./config.mjs";
import {
  ensureNoSymlinkParent,
  isInsideRoot,
  joinLogical,
  normalizeLogicalPath,
  parentLogical,
  PathError,
  resolveSafeFsPath,
} from "./paths.mjs";
import { buildZipBuffer } from "./zip.mjs";

export class AppError extends Error {
  constructor(message, status = 400, code = "BAD_REQUEST", extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function createStore(cfg) {
  const uploadSessions = new Map();

  function readJson(filePath, fallback) {
    if (!existsSync(filePath)) return fallback;
    try {
      return JSON.parse(readFileSync(filePath, "utf8"));
    } catch {
      return fallback;
    }
  }

  function writeJsonAtomic(filePath, value) {
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    renameSync(tmp, filePath);
  }

  function audit(action, target, result, detail = "") {
    try {
      const entry = {
        id: randomUUID().slice(0, 8),
        ts: new Date().toISOString(),
        action: String(action || "unknown").slice(0, 64),
        target: String(target || "").slice(0, 512),
        result: String(result || "ok").slice(0, 32),
        ...(detail ? { detail: String(detail).slice(0, 200) } : {}),
      };
      appendFileSync(cfg.auditFile, `${JSON.stringify(entry)}\n`, "utf8");
      // Periodically trim if file gets large
      const st = statSync(cfg.auditFile);
      if (st.size > 512 * 1024) {
        const lines = readFileSync(cfg.auditFile, "utf8").trim().split("\n");
        const trimmed = lines.slice(-MAX_AUDIT_ENTRIES).join("\n") + "\n";
        writeFileSync(cfg.auditFile, trimmed, "utf8");
      }
    } catch {
      // Never break user operation if audit write fails
    }
  }

  function readAudit(limit = 100) {
    if (!existsSync(cfg.auditFile)) return [];
    const lines = readFileSync(cfg.auditFile, "utf8").trim().split("\n").filter(Boolean);
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < Math.min(limit, 500); i--) {
      try {
        out.push(JSON.parse(lines[i]));
      } catch {
        // skip malformed line
      }
    }
    return out;
  }

  function getSettings() {
    const saved = readJson(cfg.settingsFile, {});
    return sanitizeSettings(saved, DEFAULT_SETTINGS);
  }

  function saveSettings(patch) {
    const current = getSettings();
    const next = sanitizeSettings(patch, current);
    writeJsonAtomic(cfg.settingsFile, next);
    audit("settings.update", "settings", "ok");
    return next;
  }

  function getLayout() {
    const saved = readJson(cfg.layoutFile, null);
    if (!saved || typeof saved !== "object") {
      return { windows: [], nextZ: 10, terminalSessions: [] };
    }
    return saved;
  }

  function saveLayout(layout) {
    const safe = {
      windows: Array.isArray(layout?.windows) ? layout.windows.slice(0, 40) : [],
      nextZ: typeof layout?.nextZ === "number" ? Math.min(10000, Math.max(10, layout.nextZ)) : 10,
      terminalSessions: Array.isArray(layout?.terminalSessions)
        ? layout.terminalSessions.slice(0, 12).map((s) => ({
            id: String(s?.id || "").slice(0, 32),
            title: String(s?.title || "Terminal").slice(0, 40),
            cwd: typeof s?.cwd === "string" ? s.cwd.slice(0, 512) : "v:/",
            history: Array.isArray(s?.history) ? s.history.slice(-100).map((h) => String(h).slice(0, 512)) : [],
          }))
        : [],
    };
    writeJsonAtomic(cfg.layoutFile, safe);
    return safe;
  }

  function readTrashMeta() {
    const list = readJson(cfg.trashMetaFile, []);
    return Array.isArray(list) ? list : [];
  }

  function writeTrashMeta(list) {
    writeJsonAtomic(cfg.trashMetaFile, list);
  }

  function walkDirStats(dirPath, onFile, onDir) {
    let entries;
    try {
      entries = readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = join(dirPath, ent.name);
      let lst;
      try {
        lst = lstatSync(full);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;
      if (lst.isDirectory()) {
        onDir?.(full, lst, ent.name);
        walkDirStats(full, onFile, onDir);
      } else if (lst.isFile()) {
        onFile?.(full, lst, ent.name);
      }
    }
  }

  function computeUsage() {
    const buckets = {
      images: { bytes: 0, count: 0 },
      video: { bytes: 0, count: 0 },
      audio: { bytes: 0, count: 0 },
      documents: { bytes: 0, count: 0 },
      code: { bytes: 0, count: 0 },
      archives: { bytes: 0, count: 0 },
      other: { bytes: 0, count: 0 },
      trash: { bytes: 0, count: 0 },
    };
    let activeBytes = 0;
    let fileCount = 0;
    let folderCount = 0;
    const filesForTop = [];

    const wsRoot = cfg.workspaceDir;
    walkDirStats(
      wsRoot,
      (full, st, name) => {
        activeBytes += st.size;
        fileCount += 1;
        const cat = classifyFile(name);
        buckets[cat].bytes += st.size;
        buckets[cat].count += 1;
        const rel = full.slice(wsRoot.length).replace(/\\/g, "/").replace(/^\/+/, "");
        filesForTop.push({ name, path: `v:/${rel}`, size: st.size, mtimeMs: st.mtimeMs });
      },
      () => {
        folderCount += 1;
      },
    );

    const trashList = readTrashMeta();
    let trashBytes = 0;
    for (const item of trashList) {
      const b = Number(item.size || 0);
      trashBytes += b;
      buckets.trash.bytes += b;
      buckets.trash.count += 1;
    }

    const totalUsedBytes = activeBytes + trashBytes;
    const largestFiles = filesForTop.sort((a, b) => b.size - a.size).slice(0, 8);

    return {
      quotaBytes: cfg.quotaInfo.quotaBytes,
      basis: cfg.quotaInfo.basis,
      basisLabel: cfg.quotaInfo.basisLabel,
      activeBytes,
      trashBytes,
      totalUsedBytes,
      availableBytes: Math.max(0, cfg.quotaInfo.quotaBytes - totalUsedBytes),
      fileCount,
      folderCount,
      trashCount: trashList.length,
      breakdown: buckets,
      largestFiles,
    };
  }

  function ensureQuotaFor(additionalBytes) {
    const usage = computeUsage();
    const projected = usage.totalUsedBytes + Math.max(0, additionalBytes);
    if (projected > cfg.quotaInfo.quotaBytes) {
      const need = formatBytesPlain(additionalBytes);
      const avail = formatBytesPlain(usage.availableBytes);
      const total = formatBytesPlain(cfg.quotaInfo.quotaBytes);
      throw new AppError(
        `Storage quota exceeded: need ${need}, available ${avail} of ${total} (${cfg.quotaInfo.basisLabel})`,
        507,
        "QUOTA_EXCEEDED",
        { requiredBytes: additionalBytes, availableBytes: usage.availableBytes, quotaBytes: cfg.quotaInfo.quotaBytes },
      );
    }
  }

  function dirSizeBytes(fsPath) {
    const st = lstatSync(fsPath);
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    let total = 0;
    walkDirStats(fsPath, (_, fst) => {
      total += fst.size;
    });
    return total;
  }

  function formatItem(root, parentRel, name, lst, isReadOnly) {
    const rel = parentRel ? `${parentRel}/${name}` : name;
    const logical = `${root}:/${rel}`;
    const isDir = lst.isDirectory();
    return {
      name,
      path: logical,
      kind: isDir ? "folder" : "file",
      size: isDir ? 0 : lst.size,
      mime: isDir ? "inode/directory" : mimeFromName(name),
      category: isDir ? "folder" : classifyFile(name),
      mtimeMs: Math.round(lst.mtimeMs),
      modifiedAt: new Date(lst.mtimeMs).toISOString(),
      createdAt: new Date(lst.birthtimeMs || lst.ctimeMs || lst.mtimeMs).toISOString(),
      readOnly: isReadOnly,
      etag: `${Math.round(lst.mtimeMs)}-${lst.size}`,
    };
  }

  function findCaseInsensitiveCollision(dirFsPath, targetName) {
    if (!existsSync(dirFsPath)) return null;
    const lower = targetName.toLowerCase();
    for (const ent of readdirSync(dirFsPath)) {
      if (ent.toLowerCase() === lower) return ent;
    }
    return null;
  }

  function autoRename(dirFsPath, targetName) {
    const ext = extname(targetName);
    const stem = ext ? targetName.slice(0, -ext.length) : targetName;
    let i = 1;
    while (i < 1000) {
      const candidate = `${stem} (${i})${ext}`;
      if (!findCaseInsensitiveCollision(dirFsPath, candidate)) return candidate;
      i += 1;
    }
    return `${stem}-${randomUUID().slice(0, 6)}${ext}`;
  }

  function resolveCollision(dirFsPath, name, onConflict = "ask") {
    const existing = findCaseInsensitiveCollision(dirFsPath, name);
    if (!existing) return { finalName: name, replaced: false };
    if (onConflict === "keep-both" || onConflict === "rename") {
      return { finalName: autoRename(dirFsPath, name), replaced: false };
    }
    if (onConflict === "replace" || onConflict === "overwrite") {
      return { finalName: existing, replaced: true };
    }
    throw new AppError(`An item named "${existing}" already exists`, 409, "CONFLICT", { existingName: existing });
  }

  function listDir(logicalPath, { showHidden = false } = {}) {
    const resolved = resolveSafeFsPath(cfg, logicalPath, { mustExist: true });
    const st = lstatSync(resolved.fsPath);
    if (!st.isDirectory()) {
      throw new AppError(`Not a directory: ${resolved.logical}`, 400, "NOT_DIR");
    }
    const isReadOnly = resolved.root === "host";
    const items = [];
    for (const ent of readdirSync(resolved.fsPath)) {
      if (!showHidden && ent.startsWith(".") && resolved.root === "host") continue;
      const full = join(resolved.fsPath, ent);
      let lst;
      try {
        lst = lstatSync(full);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;
      if (isReadOnly && isSensitiveHostSegment(ent, lst.isDirectory())) continue;
      if (!lst.isDirectory() && !lst.isFile()) continue;
      items.push(formatItem(resolved.root, resolved.rel, ent, lst, isReadOnly));
    }
    items.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });
    return {
      path: resolved.logical,
      root: resolved.root,
      readOnly: isReadOnly,
      items,
      parent: resolved.parts.length ? parentLogical(resolved.logical) : null,
    };
  }

  function listRecent(limit = 50) {
    const out = [];
    const wsRoot = cfg.workspaceDir;
    walkDirStats(wsRoot, (full, st, name) => {
      const rel = full.slice(wsRoot.length).replace(/\\/g, "/").replace(/^\/+/, "");
      const parentRel = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
      out.push(formatItem("v", parentRel, name, st, false));
    });
    out.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return { items: out.slice(0, Math.min(limit, 200)) };
  }

  function searchFiles(logicalPath, query, { recursive = true } = {}) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return { items: [], truncated: false, scope: logicalPath };
    const resolved = resolveSafeFsPath(cfg, logicalPath, { mustExist: true });
    const isReadOnly = resolved.root === "host";
    const items = [];
    let truncated = false;

    const scan = (dirFs, relPrefix) => {
      if (truncated) return;
      let entries;
      try {
        entries = readdirSync(dirFs);
      } catch {
        return;
      }
      for (const ent of entries) {
        if (items.length >= MAX_SEARCH_RESULTS) {
          truncated = true;
          return;
        }
        const full = join(dirFs, ent);
        let lst;
        try {
          lst = lstatSync(full);
        } catch {
          continue;
        }
        if (lst.isSymbolicLink()) continue;
        if (isReadOnly && isSensitiveHostSegment(ent, lst.isDirectory())) continue;
        if (ent.toLowerCase().includes(q)) {
          items.push(formatItem(resolved.root, relPrefix, ent, lst, isReadOnly));
        }
        if (recursive && lst.isDirectory()) {
          scan(full, relPrefix ? `${relPrefix}/${ent}` : ent);
        }
      }
    };

    scan(resolved.fsPath, resolved.rel);
    return { items, truncated, scope: resolved.logical, recursive };
  }

  function statItem(logicalPath) {
    const resolved = resolveSafeFsPath(cfg, logicalPath, { mustExist: true });
    const lst = lstatSync(resolved.fsPath);
    const name = resolved.parts[resolved.parts.length - 1] || (resolved.root === "host" ? "host:/" : "v:/");
    const parentRel = resolved.parts.slice(0, -1).join("/");
    return {
      ...formatItem(resolved.root, parentRel, name, lst, resolved.root === "host"),
      path: resolved.logical,
      fsPath: resolved.fsPath,
    };
  }

  function readFileText(logicalPath) {
    const resolved = resolveSafeFsPath(cfg, logicalPath, { mustExist: true });
    const lst = lstatSync(resolved.fsPath);
    if (!lst.isFile()) {
      throw new AppError(`Not a file: ${resolved.logical}`, 400, "NOT_FILE");
    }
    if (lst.size > MAX_TEXT_EDIT_BYTES) {
      throw new AppError(
        `File exceeds text editor limit (${formatBytesPlain(MAX_TEXT_EDIT_BYTES)}); open read-only in Preview`,
        413,
        "TOO_LARGE",
        { size: lst.size, limit: MAX_TEXT_EDIT_BYTES },
      );
    }
    const buf = readFileSync(resolved.fsPath);
    // Detect binary NUL byte in first 8KB
    const sample = buf.subarray(0, Math.min(buf.length, 8192));
    if (sample.includes(0)) {
      throw new AppError("File appears to be binary; open in Preview instead", 415, "BINARY_FILE");
    }
    const name = resolved.parts[resolved.parts.length - 1];
    return {
      path: resolved.logical,
      name,
      content: buf.toString("utf8"),
      size: lst.size,
      mime: mimeFromName(name),
      mtimeMs: Math.round(lst.mtimeMs),
      modifiedAt: new Date(lst.mtimeMs).toISOString(),
      etag: `${Math.round(lst.mtimeMs)}-${lst.size}`,
      readOnly: resolved.root === "host",
    };
  }

  function saveFileText(logicalPath, content, { expectedMtimeMs = null, expectedEtag = null, force = false } = {}) {
    const resolved = resolveSafeFsPath(cfg, logicalPath, { requireWritable: true });
    if (resolved.parts.length === 0) throw new AppError("Cannot write to root directory", 400, "INVALID_PATH");
    const nameCheck = validateFilename(resolved.parts[resolved.parts.length - 1]);
    if (!nameCheck.ok) throw new AppError(nameCheck.error, 400, "INVALID_NAME");

    const buf = Buffer.from(String(content ?? ""), "utf8");
    if (buf.length > MAX_TEXT_EDIT_BYTES) {
      throw new AppError(`Content exceeds ${formatBytesPlain(MAX_TEXT_EDIT_BYTES)} text editing limit`, 413, "TOO_LARGE");
    }

    ensureNoSymlinkParent(resolved.realBase, resolved.fsPath);

    let prevSize = 0;
    if (existsSync(resolved.fsPath)) {
      const lst = lstatSync(resolved.fsPath);
      if (lst.isSymbolicLink()) throw new AppError("Symbolic links are not allowed", 403, "SYMLINK_DENIED");
      if (!lst.isFile()) throw new AppError("Target path is not a file", 400, "NOT_FILE");
      prevSize = lst.size;
      const curMtime = Math.round(lst.mtimeMs);
      const curEtag = `${curMtime}-${lst.size}`;
      if (!force) {
        if (expectedEtag && expectedEtag !== curEtag) {
          throw new AppError(
            "File was modified externally. Reload, save as copy, or overwrite explicitly.",
            409,
            "EDIT_CONFLICT",
            { currentEtag: curEtag, currentMtimeMs: curMtime },
          );
        }
        if (!expectedEtag && expectedMtimeMs !== null && Number.isFinite(Number(expectedMtimeMs)) && Math.abs(Number(expectedMtimeMs) - curMtime) > 1) {
          throw new AppError(
            "File was modified externally. Reload, save as copy, or overwrite explicitly.",
            409,
            "EDIT_CONFLICT",
            { currentEtag: curEtag, currentMtimeMs: curMtime },
          );
        }
      }
    }

    ensureQuotaFor(Math.max(0, buf.length - prevSize));
    mkdirSync(dirname(resolved.fsPath), { recursive: true });
    const tmp = `${resolved.fsPath}.${randomUUID()}.tmp`;
    writeFileSync(tmp, buf);
    renameSync(tmp, resolved.fsPath);
    const st = statSync(resolved.fsPath);
    audit("file.save", resolved.logical, "ok", `${buf.length} bytes`);
    return {
      path: resolved.logical,
      name: resolved.parts[resolved.parts.length - 1],
      size: st.size,
      mtimeMs: Math.round(st.mtimeMs),
      modifiedAt: new Date(st.mtimeMs).toISOString(),
      etag: `${Math.round(st.mtimeMs)}-${st.size}`,
    };
  }

  function createFolder(parentPath, rawName, { recursive = false, onConflict = "ask" } = {}) {
    const parent = resolveSafeFsPath(cfg, parentPath, { requireWritable: true });
    if (recursive) {
      if (existsSync(parent.fsPath) && !statSync(parent.fsPath).isDirectory()) {
        throw new AppError("Parent path is not a directory", 400, "NOT_DIR");
      }
      mkdirSync(parent.fsPath, { recursive: true });
    } else if (!existsSync(parent.fsPath)) {
      throw new AppError(`Parent folder does not exist: ${parent.logical}`, 404, "NOT_FOUND");
    }

    const nameCheck = validateFilename(rawName);
    if (!nameCheck.ok) throw new AppError(nameCheck.error, 400, "INVALID_NAME");
    const { finalName } = resolveCollision(parent.fsPath, nameCheck.name, onConflict === "replace" ? "ask" : onConflict);
    const targetLogical = joinLogical(parent.logical, finalName);
    const targetFs = join(parent.fsPath, finalName);
    ensureNoSymlinkParent(parent.realBase, targetFs);
    mkdirSync(targetFs, { recursive: false });
    const lst = lstatSync(targetFs);
    audit("folder.create", targetLogical.logical, "ok");
    return formatItem("v", targetLogical.parts.slice(0, -1).join("/"), finalName, lst, false);
  }

  function mkdirRecursive(logicalPath) {
    const resolved = resolveSafeFsPath(cfg, logicalPath, { requireWritable: true });
    if (resolved.parts.length === 0) return { path: "v:/" };
    for (const seg of resolved.parts) {
      const check = validateFilename(seg);
      if (!check.ok) throw new AppError(check.error, 400, "INVALID_NAME");
    }
    ensureNoSymlinkParent(resolved.realBase, resolved.fsPath);
    if (existsSync(resolved.fsPath)) {
      if (!statSync(resolved.fsPath).isDirectory()) {
        throw new AppError(`File exists: ${resolved.logical}`, 409, "CONFLICT");
      }
      return { path: resolved.logical };
    }
    mkdirSync(resolved.fsPath, { recursive: true });
    audit("folder.create", resolved.logical, "ok");
    return { path: resolved.logical };
  }

  function createFile(parentPath, rawName, initialContent = "", { onConflict = "ask" } = {}) {
    const parent = resolveSafeFsPath(cfg, parentPath, { requireWritable: true, mustExist: true });
    if (!statSync(parent.fsPath).isDirectory()) throw new AppError("Parent path is not a directory", 400, "NOT_DIR");
    const nameCheck = validateFilename(rawName);
    if (!nameCheck.ok) throw new AppError(nameCheck.error, 400, "INVALID_NAME");
    const { finalName, replaced } = resolveCollision(parent.fsPath, nameCheck.name, onConflict);
    const buf = Buffer.from(String(initialContent ?? ""), "utf8");
    const targetFs = join(parent.fsPath, finalName);
    const prevSize = replaced && existsSync(targetFs) && statSync(targetFs).isFile() ? statSync(targetFs).size : 0;
    ensureQuotaFor(Math.max(0, buf.length - prevSize));
    ensureNoSymlinkParent(parent.realBase, targetFs);
    writeFileSync(targetFs, buf);
    const lst = lstatSync(targetFs);
    const targetLogical = joinLogical(parent.logical, finalName);
    audit("file.create", targetLogical.logical, "ok");
    return formatItem("v", targetLogical.parts.slice(0, -1).join("/"), finalName, lst, false);
  }

  function renameItem(logicalPath, rawNewName, { onConflict = "ask" } = {}) {
    const resolved = resolveSafeFsPath(cfg, logicalPath, { requireWritable: true, mustExist: true });
    if (resolved.parts.length === 0) throw new AppError("Cannot rename root directory", 400, "INVALID_PATH");
    const nameCheck = validateFilename(rawNewName);
    if (!nameCheck.ok) throw new AppError(nameCheck.error, 400, "INVALID_NAME");

    const oldName = resolved.parts[resolved.parts.length - 1];
    const dirFs = dirname(resolved.fsPath);
    const isCaseOnlyRename = oldName.toLowerCase() === nameCheck.name.toLowerCase();

    let finalName = nameCheck.name;
    if (!isCaseOnlyRename) {
      const col = resolveCollision(dirFs, nameCheck.name, onConflict === "replace" ? "ask" : onConflict);
      finalName = col.finalName;
    }

    const newFs = join(dirFs, finalName);
    ensureNoSymlinkParent(resolved.realBase, newFs);
    renameSync(resolved.fsPath, newFs);
    const newLogical = joinLogical(parentLogical(resolved.logical), finalName);
    const lst = lstatSync(newFs);
    audit("item.rename", `${resolved.logical} -> ${newLogical.logical}`, "ok");
    return formatItem("v", newLogical.parts.slice(0, -1).join("/"), finalName, lst, false);
  }

  function copyOrMoveItem(srcLogical, destDirLogical, { mode = "copy", newName = null, onConflict = "ask", recursive = true } = {}) {
    const src = resolveSafeFsPath(cfg, srcLogical, { requireWritable: mode === "move", mustExist: true });
    const srcLst = lstatSync(src.fsPath);
    if (src.parts.length === 0) throw new AppError("Cannot copy or move root directory", 400, "INVALID_PATH");
    if (srcLst.isDirectory() && !recursive) {
      throw new AppError(`omitting directory '${src.logical}' (use recursive option)`, 400, "IS_DIR");
    }

    const destDir = resolveSafeFsPath(cfg, destDirLogical, { requireWritable: true, mustExist: true });
    if (!lstatSync(destDir.fsPath).isDirectory()) {
      throw new AppError(`Destination is not a directory: ${destDir.logical}`, 400, "NOT_DIR");
    }

    if (mode === "move" && src.root === "v" && srcLst.isDirectory() && isInsideRoot(src.fsPath, destDir.fsPath)) {
      throw new AppError("Cannot move a folder into itself or one of its descendants", 400, "INVALID_MOVE");
    }

    const rawName = newName ? newName : src.parts[src.parts.length - 1];
    const nameCheck = validateFilename(rawName);
    if (!nameCheck.ok) throw new AppError(nameCheck.error, 400, "INVALID_NAME");

    const sameParent = src.root === "v" && parentLogical(src.logical) === destDir.logical;
    let finalName = nameCheck.name;
    let replaced = false;
    if (mode === "move" && sameParent && finalName.toLowerCase() === src.parts[src.parts.length - 1].toLowerCase()) {
      return statItem(src.logical);
    }
    if (mode === "copy" && sameParent && finalName.toLowerCase() === src.parts[src.parts.length - 1].toLowerCase() && onConflict === "ask") {
      finalName = autoRename(destDir.fsPath, finalName);
    } else {
      const col = resolveCollision(destDir.fsPath, finalName, onConflict);
      finalName = col.finalName;
      replaced = col.replaced;
    }

    const targetFs = join(destDir.fsPath, finalName);
    ensureNoSymlinkParent(destDir.realBase, targetFs);

    if (mode === "copy") {
      const needed = dirSizeBytes(src.fsPath);
      const existingSize = replaced && existsSync(targetFs) ? dirSizeBytes(targetFs) : 0;
      ensureQuotaFor(Math.max(0, needed - existingSize));
      if (replaced && existsSync(targetFs)) rmSync(targetFs, { recursive: true, force: true });
      cpSync(src.fsPath, targetFs, {
        recursive: true,
        dereference: false,
        filter: (p) => {
          try {
            const lst = lstatSync(p);
            if (lst.isSymbolicLink()) return false;
            if (src.root === "host") {
              const seg = basename(p);
              if (seg && p !== src.fsPath && isSensitiveHostSegment(seg, lst.isDirectory())) return false;
            }
            return true;
          } catch {
            return false;
          }
        },
      });
    } else {
      if (replaced && existsSync(targetFs)) {
        rmSync(targetFs, { recursive: true, force: true });
      }
      renameSync(src.fsPath, targetFs);
    }

    const targetLogical = joinLogical(destDir.logical, finalName);
    audit(mode === "copy" ? "item.copy" : "item.move", `${src.logical} -> ${targetLogical.logical}`, "ok");
    return formatItem("v", targetLogical.parts.slice(0, -1).join("/"), finalName, lstatSync(targetFs), false);
  }

  function moveToTrash(logicalPath) {
    const resolved = resolveSafeFsPath(cfg, logicalPath, { requireWritable: true, mustExist: true });
    if (resolved.parts.length === 0) throw new AppError("Cannot delete workspace root", 400, "INVALID_PATH");
    const lst = lstatSync(resolved.fsPath);
    const id = randomUUID();
    const name = resolved.parts[resolved.parts.length - 1];
    const size = dirSizeBytes(resolved.fsPath);
    const dest = join(cfg.trashDir, id);

    renameSync(resolved.fsPath, dest);
    const entry = {
      id,
      name,
      originalPath: resolved.logical,
      originalParent: parentLogical(resolved.logical),
      kind: lst.isDirectory() ? "folder" : "file",
      mime: lst.isDirectory() ? "inode/directory" : mimeFromName(name),
      size,
      deletedAt: new Date().toISOString(),
    };
    const meta = readTrashMeta();
    meta.unshift(entry);
    writeTrashMeta(meta);
    audit("item.trash", resolved.logical, "ok", `trashId=${id}`);
    return entry;
  }

  function listTrash() {
    return { items: readTrashMeta() };
  }

  function restoreTrashItem(id, { onConflict = "keep-both" } = {}) {
    const meta = readTrashMeta();
    const idx = meta.findIndex((x) => x.id === id);
    if (idx === -1) throw new AppError("Trash item not found", 404, "NOT_FOUND");
    const entry = meta[idx];
    const src = join(cfg.trashDir, id);
    if (!existsSync(src)) {
      meta.splice(idx, 1);
      writeTrashMeta(meta);
      throw new AppError("Trash item payload missing; metadata removed", 404, "NOT_FOUND");
    }

    const parent = resolveSafeFsPath(cfg, entry.originalParent || "v:/", { requireWritable: true });
    mkdirSync(parent.fsPath, { recursive: true });
    const { finalName, replaced } = resolveCollision(parent.fsPath, entry.name, onConflict);
    const targetFs = join(parent.fsPath, finalName);
    if (replaced && existsSync(targetFs)) {
      rmSync(targetFs, { recursive: true, force: true });
    }
    renameSync(src, targetFs);
    meta.splice(idx, 1);
    writeTrashMeta(meta);
    const restoredPath = joinLogical(parent.logical, finalName).logical;
    audit("trash.restore", restoredPath, "ok", `trashId=${id}`);
    return { restoredPath, entry };
  }

  function deleteTrashPermanent(id) {
    const meta = readTrashMeta();
    const idx = meta.findIndex((x) => x.id === id);
    if (idx === -1) throw new AppError("Trash item not found", 404, "NOT_FOUND");
    const entry = meta[idx];
    const src = join(cfg.trashDir, id);
    if (existsSync(src)) rmSync(src, { recursive: true, force: true });
    meta.splice(idx, 1);
    writeTrashMeta(meta);
    audit("trash.delete_permanent", entry.originalPath, "ok");
    return { ok: true, id };
  }

  function emptyTrash() {
    const meta = readTrashMeta();
    const count = meta.length;
    for (const entry of meta) {
      const src = join(cfg.trashDir, entry.id);
      if (existsSync(src)) rmSync(src, { recursive: true, force: true });
    }
    writeTrashMeta([]);
    audit("trash.empty", "trash:/", "ok", `${count} items removed`);
    return { ok: true, removedCount: count };
  }

  function getTrashFilePath(id) {
    const entry = readTrashMeta().find((x) => x.id === id);
    if (!entry) throw new AppError("Trash item not found", 404, "NOT_FOUND");
    const src = join(cfg.trashDir, id);
    if (!existsSync(src) || !statSync(src).isFile()) {
      throw new AppError("Only single files in trash can be downloaded directly", 400, "NOT_FILE");
    }
    return { entry, fsPath: src };
  }

  function cleanupExpiredUploads() {
    const now = Date.now();
    for (const [id, sess] of uploadSessions.entries()) {
      if (now - sess.createdAt > UPLOAD_TTL_MS) {
        try {
          rmSync(sess.tempPath, { force: true });
        } catch { /* ignore */ }
        uploadSessions.delete(id);
      }
    }
  }

  function beginUpload({ targetDir = "v:/", name, size, onConflict = "ask" }) {
    cleanupExpiredUploads();
    const parent = resolveSafeFsPath(cfg, targetDir, { requireWritable: true, mustExist: true });
    if (!statSync(parent.fsPath).isDirectory()) {
      throw new AppError("Upload destination is not a folder", 400, "NOT_DIR");
    }
    const nameCheck = validateFilename(name);
    if (!nameCheck.ok) {
      audit("upload.reject", `${parent.logical}/${name}`, "rejected", nameCheck.error);
      throw new AppError(nameCheck.error, 400, "INVALID_NAME");
    }
    const forbiddenReason = isForbiddenUploadName(nameCheck.name);
    if (forbiddenReason) {
      audit("upload.reject", joinLogical(parent.logical, nameCheck.name).logical, "rejected", forbiddenReason);
      throw new AppError(forbiddenReason, 403, "FORBIDDEN_TYPE");
    }
    const declaredSize = Number(size);
    if (!Number.isFinite(declaredSize) || declaredSize < 0) {
      throw new AppError("Invalid declared file size", 400, "INVALID_SIZE");
    }
    if (declaredSize > MAX_UPLOAD_FILE_BYTES) {
      audit("upload.reject", joinLogical(parent.logical, nameCheck.name).logical, "rejected", "exceeds max upload size");
      throw new AppError(
        `File exceeds maximum upload limit (${formatBytesPlain(MAX_UPLOAD_FILE_BYTES)})`,
        413,
        "FILE_TOO_LARGE",
      );
    }

    const col = resolveCollision(parent.fsPath, nameCheck.name, onConflict);
    ensureQuotaFor(declaredSize);

    const id = randomUUID();
    const tempPath = join(cfg.uploadsDir, `${id}.part`);
    writeFileSync(tempPath, Buffer.alloc(0));
    uploadSessions.set(id, {
      id,
      targetDir: parent.logical,
      targetFsDir: parent.fsPath,
      realBase: parent.realBase,
      finalName: col.finalName,
      replaced: col.replaced,
      declaredSize,
      receivedBytes: 0,
      tempPath,
      createdAt: Date.now(),
    });
    return { uploadId: id, finalName: col.finalName, replaced: col.replaced };
  }

  function appendUploadChunk(uploadId, chunkBuf) {
    cleanupExpiredUploads();
    const sess = uploadSessions.get(uploadId);
    if (!sess) throw new AppError("Upload session not found or expired", 404, "UPLOAD_NOT_FOUND");
    const nextSize = sess.receivedBytes + chunkBuf.length;
    if (nextSize > MAX_UPLOAD_FILE_BYTES || nextSize > sess.declaredSize + 1024) {
      abortUpload(uploadId);
      throw new AppError("Uploaded bytes exceed declared or allowed limit", 413, "FILE_TOO_LARGE");
    }
    appendFileSync(sess.tempPath, chunkBuf);
    sess.receivedBytes = nextSize;
    return { uploadId, receivedBytes: sess.receivedBytes, declaredSize: sess.declaredSize };
  }

  function completeUpload(uploadId) {
    const sess = uploadSessions.get(uploadId);
    if (!sess) throw new AppError("Upload session not found or expired", 404, "UPLOAD_NOT_FOUND");
    uploadSessions.delete(uploadId);
    try {
      // Content sniffing on first 4 KB
      const fd = openSync(sess.tempPath, "r");
      const head = Buffer.alloc(Math.min(4096, Math.max(0, sess.receivedBytes)));
      if (head.length > 0) readSync(fd, head, 0, head.length, 0);
      closeSync(fd);

      const sniffReason = sniffForbiddenContent(head);
      if (sniffReason) {
        rmSync(sess.tempPath, { force: true });
        const targetLog = joinLogical(sess.targetDir, sess.finalName).logical;
        audit("upload.reject", targetLog, "rejected", sniffReason);
        throw new AppError(`Upload blocked by content inspection: ${sniffReason}`, 403, "FORBIDDEN_CONTENT");
      }

      const targetFs = join(sess.targetFsDir, sess.finalName);
      ensureNoSymlinkParent(sess.realBase, targetFs);
      const prevSize = sess.replaced && existsSync(targetFs) && statSync(targetFs).isFile() ? statSync(targetFs).size : 0;
      ensureQuotaFor(Math.max(0, sess.receivedBytes - prevSize));

      renameSync(sess.tempPath, targetFs);
      const lst = lstatSync(targetFs);
      const targetLogical = joinLogical(sess.targetDir, sess.finalName);
      audit("upload.complete", targetLogical.logical, "ok", `${lst.size} bytes`);
      return formatItem("v", targetLogical.parts.slice(0, -1).join("/"), sess.finalName, lst, false);
    } catch (err) {
      rmSync(sess.tempPath, { force: true });
      throw err;
    }
  }

  function abortUpload(uploadId) {
    const sess = uploadSessions.get(uploadId);
    if (!sess) return { ok: true };
    uploadSessions.delete(uploadId);
    try {
      rmSync(sess.tempPath, { force: true });
    } catch { /* ignore */ }
    audit("upload.abort", joinLogical(sess.targetDir, sess.finalName).logical, "ok");
    return { ok: true };
  }

  function collectZipEntries(paths) {
    const entries = [];
    let totalBytes = 0;

    const addTarget = (logical) => {
      const resolved = resolveSafeFsPath(cfg, logical, { mustExist: true });
      const lst = lstatSync(resolved.fsPath);
      const baseName = resolved.parts[resolved.parts.length - 1] || "workspace";

      if (lst.isFile()) {
        if (entries.length >= MAX_ZIP_EXPORT_ENTRIES) {
          throw new AppError(`ZIP export exceeds max ${MAX_ZIP_EXPORT_ENTRIES} entries`, 413, "ZIP_LIMIT");
        }
        totalBytes += lst.size;
        if (totalBytes > MAX_ZIP_EXPORT_BYTES) {
          throw new AppError(`ZIP export exceeds max ${formatBytesPlain(MAX_ZIP_EXPORT_BYTES)}`, 413, "ZIP_LIMIT");
        }
        entries.push({ name: baseName, data: readFileSync(resolved.fsPath), isDir: false, mtime: lst.mtime });
      } else if (lst.isDirectory()) {
        const prefix = resolved.parts.length ? `${baseName}/` : "";
        if (prefix) entries.push({ name: prefix, isDir: true, mtime: lst.mtime });
        const walk = (dirFs, relPrefix) => {
          for (const ent of readdirSync(dirFs)) {
            const full = join(dirFs, ent);
            let childLst;
            try {
              childLst = lstatSync(full);
            } catch {
              continue;
            }
            if (childLst.isSymbolicLink()) continue;
            if (resolved.root === "host" && isSensitiveHostSegment(ent, childLst.isDirectory())) continue;
            const entryName = `${relPrefix}${ent}`;
            if (childLst.isDirectory()) {
              entries.push({ name: `${entryName}/`, isDir: true, mtime: childLst.mtime });
              walk(full, `${entryName}/`);
            } else if (childLst.isFile()) {
              if (entries.length >= MAX_ZIP_EXPORT_ENTRIES) {
                throw new AppError(`ZIP export exceeds max ${MAX_ZIP_EXPORT_ENTRIES} entries`, 413, "ZIP_LIMIT");
              }
              totalBytes += childLst.size;
              if (totalBytes > MAX_ZIP_EXPORT_BYTES) {
                throw new AppError(`ZIP export exceeds max ${formatBytesPlain(MAX_ZIP_EXPORT_BYTES)}`, 413, "ZIP_LIMIT");
              }
              entries.push({ name: entryName, data: readFileSync(full), isDir: false, mtime: childLst.mtime });
            }
          }
        };
        walk(resolved.fsPath, prefix);
      }
    };

    for (const p of paths) addTarget(p);
    return { entries, totalBytes };
  }

  function exportZip(paths) {
    const cleanPaths = Array.isArray(paths) && paths.length ? paths : ["v:/"];
    const { entries, totalBytes } = collectZipEntries(cleanPaths);
    const buffer = buildZipBuffer(entries);
    audit("zip.export", cleanPaths.join(", "), "ok", `${entries.length} entries, ${totalBytes} bytes`);
    return { buffer, entryCount: entries.length, uncompressedBytes: totalBytes };
  }

  function resolveRawFileForDownload(logicalPath) {
    const resolved = resolveSafeFsPath(cfg, logicalPath, { mustExist: true });
    const lst = lstatSync(resolved.fsPath);
    if (!lst.isFile()) throw new AppError(`Not a file: ${resolved.logical}`, 400, "NOT_FILE");
    return {
      fsPath: resolved.fsPath,
      name: resolved.parts[resolved.parts.length - 1],
      size: lst.size,
      mtimeMs: Math.round(lst.mtimeMs),
      mime: mimeFromName(resolved.parts[resolved.parts.length - 1]),
      logical: resolved.logical,
      readOnly: resolved.root === "host",
    };
  }

  return {
    audit,
    readAudit,
    getSettings,
    saveSettings,
    getLayout,
    saveLayout,
    computeUsage,
    ensureQuotaFor,
    listDir,
    listRecent,
    searchFiles,
    statItem,
    readFileText,
    saveFileText,
    createFolder,
    mkdirRecursive,
    createFile,
    renameItem,
    copyOrMoveItem,
    moveToTrash,
    listTrash,
    restoreTrashItem,
    deleteTrashPermanent,
    emptyTrash,
    getTrashFilePath,
    beginUpload,
    appendUploadChunk,
    completeUpload,
    abortUpload,
    exportZip,
    resolveRawFileForDownload,
    formatBytesPlain,
  };
}

export function formatBytesPlain(bytes) {
  if (bytes === null || bytes === undefined || !Number.isFinite(Number(bytes))) return "N/A";
  const b = Number(bytes);
  if (b < 1024) return `${b} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let val = b / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[i]}`;
}
