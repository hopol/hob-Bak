import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  APP_VERSION,
  isSafePreviewInlineMime,
  loadConfig,
  MAX_TEXT_EDIT_BYTES,
  MAX_UPLOAD_FILE_BYTES,
  MAX_ZIP_EXPORT_BYTES,
  MAX_ZIP_EXPORT_ENTRIES,
  MAX_ZIP_LIST_ENTRIES,
  mimeFromName,
  SPEC_VERSION,
} from "./lib/config.mjs";
import { createHob } from "./lib/hob.mjs";
import { createNotes } from "./lib/notes.mjs";
import { PathError, resolveSafeFsPath } from "./lib/paths.mjs";
import { AppError, createStore } from "./lib/store.mjs";
import { collectSystemStatus } from "./lib/sysinfo.mjs";
import { completeTerminalInput, runTerminalCommand } from "./lib/terminal.mjs";
import { listZipEntries } from "./lib/zip.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(__dirname, "public");

const cfg = loadConfig();
const store = createStore(cfg);
const notes = createNotes(cfg);
const hob = createHob(cfg, (path) => resolveSafeFsPath(cfg, path, { mustExist: true }));

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  // The user's other apps are shown in frames, each on whatever address Hob serves it from; Hob itself frames this page.
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; frame-src 'self' blob: http: https:; connect-src 'self'; object-src 'self'; base-uri 'self';",
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function sendError(res, err) {
  if (err instanceof AppError) {
    sendJson(res, err.status, { error: err.message, code: err.code, ...err.extra });
    return;
  }
  if (err instanceof PathError) {
    sendJson(res, err.status, { error: err.message, code: err.code });
    return;
  }
  sendJson(res, 500, { error: "Internal server error", code: "INTERNAL_ERROR" });
}

function readRawBody(req, maxBytes = 16 * 1024 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        rejectBody(new AppError("Request body too large", 413, "BODY_TOO_LARGE"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks)));
    req.on("error", rejectBody);
  });
}

async function readJsonBody(req, maxBytes = 8 * 1024 * 1024) {
  const raw = await readRawBody(req, maxBytes);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new AppError("Invalid JSON request body", 400, "INVALID_JSON");
  }
}

function safeStaticPath(urlPath) {
  const decoded = decodeURIComponent(urlPath);
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const rel = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const full = resolve(PUBLIC_DIR, rel);
  if (full !== PUBLIC_DIR && !full.startsWith(`${PUBLIC_DIR}${sep}`)) return null;
  return full;
}

const STATIC_MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

function serveStatic(req, res, urlPath) {
  const filePath = safeStaticPath(urlPath);
  if (!filePath || !existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404, { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  const ext = extname(filePath).toLowerCase();
  const mime = STATIC_MIME[ext] || "application/octet-stream";
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "content-type": mime,
    "cache-control": ext === ".html" ? "no-cache" : "public, max-age=300",
  });
  createReadStream(filePath).pipe(res);
}

function streamFileResponse(req, res, fileMeta, { download = false, render = false } = {}) {
  const ext = extname(fileMeta.name).toLowerCase();
  const safeName = fileMeta.name.replace(/[\r\n"]/g, "_");
  const encodedName = encodeURIComponent(fileMeta.name);
  const headers = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };

  if (download) {
    headers["content-type"] = "application/octet-stream";
    headers["content-disposition"] = `attachment; filename="${safeName}"; filename*=UTF-8''${encodedName}`;
    headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
  } else {
    const mime = isSafePreviewInlineMime(fileMeta.name);
    headers["content-type"] = mime;
    if (render && ext === ".svg") { // for <img>, where an SVG never runs scripts
      headers["content-type"] = "image/svg+xml";
      headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
    } else if (render && /^\.html?$/.test(ext)) { // runs, but as an origin of its own that owns no cookies
      headers["content-type"] = "text/html; charset=utf-8";
      headers["Content-Security-Policy"] = "sandbox allow-scripts allow-popups";
    } else if ([".html", ".htm", ".xhtml", ".xml", ".svg", ".js", ".mjs", ".cjs"].includes(ext)) {
      headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
    }
  }

  const range = req.headers.range;
  if (range && /^bytes=\d*-\d*$/.test(range)) {
    const [startStr, endStr] = range.slice(6).split("-");
    const start = startStr ? Number(startStr) : 0;
    const end = endStr ? Math.min(Number(endStr), fileMeta.size - 1) : fileMeta.size - 1;
    if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start >= 0) {
      headers["content-range"] = `bytes ${start}-${end}/${fileMeta.size}`;
      headers["content-length"] = String(end - start + 1);
      res.writeHead(206, headers);
      createReadStream(fileMeta.fsPath, { start, end }).pipe(res);
      return;
    }
  }

  headers["content-length"] = String(fileMeta.size);
  res.writeHead(200, headers);
  createReadStream(fileMeta.fsPath).pipe(res);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://127.0.0.1:${cfg.port}`);
    const p = url.pathname;
    const method = req.method || "GET";

    // Handle icon.svg at app root so relative icon requests work
    if (method === "GET" && p === "/icon.svg") {
      const iconPath = join(__dirname, "icon.svg");
      if (existsSync(iconPath)) {
        res.writeHead(200, { ...SECURITY_HEADERS, "content-type": "image/svg+xml" });
        res.end(readFileSync(iconPath));
        return;
      }
    }

    // API routes
    if (p.startsWith("/api/")) {
      if (method === "GET" && p === "/api/bootstrap") {
        const usage = store.computeUsage();
        const settings = store.getSettings();
        const layout = store.getLayout();
        sendJson(res, 200, {
          app: {
            id: "hob-os",
            title: cfg.title,
            version: APP_VERSION,
            specVersion: SPEC_VERSION,
            terminalUsername: cfg.terminalUsername,
            assistantName: cfg.assistantName,
            dataIsolated: cfg.dataIsolated,
          },
          limits: {
            maxUploadFileBytes: MAX_UPLOAD_FILE_BYTES,
            maxTextEditBytes: MAX_TEXT_EDIT_BYTES,
            maxZipExportBytes: MAX_ZIP_EXPORT_BYTES,
            maxZipExportEntries: MAX_ZIP_EXPORT_ENTRIES,
            maxZipListEntries: MAX_ZIP_LIST_ENTRIES,
          },
          locations: {
            workspace: { id: "v", path: "v:/", readOnly: false },
            host: cfg.readonlyRoot
              ? { id: "host", path: "host:/", readOnly: true, label: cfg.readonlyLabel }
              : null,
          },
          usage,
          settings,
          layout,
          trashCount: usage.trashCount,
        });
        return;
      }

      if (method === "GET" && p === "/api/health") {
        sendJson(res, 200, { ok: true, version: APP_VERSION, uptime: Math.round(process.uptime()) });
        return;
      }

      if (method === "GET" && p === "/api/settings") {
        sendJson(res, 200, { settings: store.getSettings() });
        return;
      }

      if (method === "PUT" && p === "/api/settings") {
        const body = await readJsonBody(req);
        const settings = store.saveSettings(body);
        sendJson(res, 200, { settings });
        return;
      }

      if (p === "/api/notes") {
        if (method === "GET") { sendJson(res, 200, { notes: notes.list() }); return; }
        const id = url.searchParams.get("id") || "";
        if (method === "PUT") {
          const note = notes.save(id, await readJsonBody(req, 128 * 1024));
          if (!note) throw new AppError("Invalid note id", 400, "INVALID_ID");
          sendJson(res, 200, { note });
          return;
        }
        if (method === "DELETE") { notes.remove(id); sendJson(res, 200, { ok: true }); return; }
      }

      if (method === "GET" && p === "/api/hob/apps") {
        sendJson(res, 200, await hob.apps());
        return;
      }

      if (method === "GET" && p === "/api/hob/icon") {
        const icon = hob.icon(url.searchParams.get("id") || "");
        if (!icon) throw new AppError("No icon", 404, "NOT_FOUND");
        res.writeHead(200, { "content-type": icon.type, "cache-control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
        res.end(icon.data);
        return;
      }

      if (method === "POST" && p.startsWith("/api/hob/")) {
        const body = await readJsonBody(req, 64 * 1024);
        if (p === "/api/hob/open") { const { url: address, unavailable } = await hob.open(body.id); sendJson(res, 200, { url: address, unavailable }); return; }
        if (p === "/api/hob/handoff") { await hob.handoff(Array.isArray(body.paths) ? body.paths.slice(0, 50) : [], body.text); sendJson(res, 200, { ok: true }); return; }
        if (p === "/api/hob/wallpaper") { sendJson(res, 200, { path: await hob.wallpaper(body.prompt) }); return; }
      }

      if (method === "GET" && p === "/api/layout") {
        sendJson(res, 200, { layout: store.getLayout() });
        return;
      }

      if (method === "PUT" && p === "/api/layout") {
        const body = await readJsonBody(req, 512 * 1024);
        const layout = store.saveLayout(body);
        sendJson(res, 200, { layout });
        return;
      }

      if (method === "GET" && p === "/api/files") {
        const target = url.searchParams.get("path") || "v:/";
        const showHidden = url.searchParams.get("hidden") === "1";
        const data = store.listDir(target, { showHidden });
        const usage = store.computeUsage();
        sendJson(res, 200, { ...data, usage });
        return;
      }

      if (method === "GET" && p === "/api/files/recent") {
        const limit = Number(url.searchParams.get("limit") || 50);
        const data = store.listRecent(limit);
        const usage = store.computeUsage();
        sendJson(res, 200, { ...data, usage });
        return;
      }

      if (method === "GET" && p === "/api/files/search") {
        const target = url.searchParams.get("path") || "v:/";
        const q = url.searchParams.get("q") || "";
        const recursive = url.searchParams.get("recursive") !== "0";
        sendJson(res, 200, store.searchFiles(target, q, { recursive }));
        return;
      }

      if (method === "GET" && p === "/api/files/stat") {
        const target = url.searchParams.get("path") || "v:/";
        sendJson(res, 200, { item: store.statItem(target) });
        return;
      }

      if (method === "GET" && p === "/api/files/read") {
        const target = url.searchParams.get("path") || "";
        sendJson(res, 200, store.readFileText(target));
        return;
      }

      if (method === "PUT" && p === "/api/files/write") {
        const body = await readJsonBody(req, MAX_TEXT_EDIT_BYTES + 256 * 1024);
        const result = store.saveFileText(body.path, body.content, {
          expectedMtimeMs: body.expectedMtimeMs ?? null,
          expectedEtag: body.expectedEtag ?? null,
          force: Boolean(body.force),
        });
        sendJson(res, 200, { file: result, usage: store.computeUsage() });
        return;
      }

      if (method === "GET" && (p === "/api/files/raw" || p === "/api/files/download")) {
        const target = url.searchParams.get("path") || "";
        const meta = store.resolveRawFileForDownload(target);
        streamFileResponse(req, res, meta, { download: p === "/api/files/download" || url.searchParams.get("download") === "1", render: url.searchParams.get("render") === "1" });
        return;
      }

      if (method === "GET" && p === "/api/files/zip-list") {
        const target = url.searchParams.get("path") || "";
        const meta = store.resolveRawFileForDownload(target);
        const listing = listZipEntries(meta.fsPath, MAX_ZIP_LIST_ENTRIES);
        sendJson(res, 200, { path: meta.logical, name: meta.name, size: meta.size, ...listing });
        return;
      }

      if (method === "POST" && p === "/api/files/mkdir") {
        const body = await readJsonBody(req);
        const item = store.createFolder(body.parent || "v:/", body.name, { onConflict: body.onConflict || "ask" });
        sendJson(res, 201, { item, usage: store.computeUsage() });
        return;
      }

      if (method === "POST" && p === "/api/files/touch") {
        const body = await readJsonBody(req);
        const item = store.createFile(body.parent || "v:/", body.name, body.content ?? "", { onConflict: body.onConflict || "ask" });
        sendJson(res, 201, { item, usage: store.computeUsage() });
        return;
      }

      if (method === "POST" && p === "/api/files/rename") {
        const body = await readJsonBody(req);
        const item = store.renameItem(body.path, body.newName, { onConflict: body.onConflict || "ask" });
        sendJson(res, 200, { item, usage: store.computeUsage() });
        return;
      }

      if (method === "POST" && (p === "/api/files/copy" || p === "/api/files/move")) {
        const body = await readJsonBody(req);
        const mode = p.endsWith("/copy") ? "copy" : "move";
        const item = store.copyOrMoveItem(body.path, body.destDir || "v:/", {
          mode,
          newName: body.newName || null,
          onConflict: body.onConflict || "ask",
          recursive: body.recursive !== false,
        });
        sendJson(res, 200, { item, usage: store.computeUsage() });
        return;
      }

      if (method === "POST" && p === "/api/files/trash") {
        const body = await readJsonBody(req);
        const paths = Array.isArray(body.paths) ? body.paths : body.path ? [body.path] : [];
        if (!paths.length) throw new AppError("No paths specified", 400, "NO_PATHS");
        const trashed = paths.map((tp) => store.moveToTrash(tp));
        sendJson(res, 200, { trashed, usage: store.computeUsage() });
        return;
      }

      if (method === "POST" && p === "/api/upload/begin") {
        const body = await readJsonBody(req);
        const sess = store.beginUpload({
          targetDir: body.targetDir || "v:/",
          name: body.name,
          size: body.size,
          onConflict: body.onConflict || "ask",
        });
        sendJson(res, 201, sess);
        return;
      }

      if (method === "POST" && p === "/api/upload/chunk") {
        const uploadId = url.searchParams.get("uploadId") || "";
        const buf = await readRawBody(req, 16 * 1024 * 1024);
        sendJson(res, 200, store.appendUploadChunk(uploadId, buf));
        return;
      }

      if (method === "POST" && p === "/api/upload/complete") {
        const body = await readJsonBody(req);
        const item = store.completeUpload(body.uploadId);
        sendJson(res, 200, { item, usage: store.computeUsage() });
        return;
      }

      if (method === "POST" && p === "/api/upload/abort") {
        const body = await readJsonBody(req);
        sendJson(res, 200, store.abortUpload(body.uploadId));
        return;
      }

      if (method === "POST" && p === "/api/zip/export") {
        const body = await readJsonBody(req);
        const { buffer, entryCount, uncompressedBytes } = store.exportZip(body.paths);
        const archiveName = String(body.name || "hob-os-export.zip").replace(/[^A-Za-z0-9._-]/g, "_");
        res.writeHead(200, {
          "X-Content-Type-Options": "nosniff",
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${archiveName.endsWith(".zip") ? archiveName : `${archiveName}.zip`}"`,
          "content-length": String(buffer.length),
          "X-Export-Entries": String(entryCount),
          "X-Export-Uncompressed-Bytes": String(uncompressedBytes),
          "cache-control": "no-store",
        });
        res.end(buffer);
        return;
      }

      if (method === "GET" && p === "/api/trash") {
        const data = store.listTrash();
        sendJson(res, 200, { ...data, usage: store.computeUsage() });
        return;
      }

      if (method === "POST" && p === "/api/trash/restore") {
        const body = await readJsonBody(req);
        const result = store.restoreTrashItem(body.id, { onConflict: body.onConflict || "keep-both" });
        sendJson(res, 200, { ...result, usage: store.computeUsage() });
        return;
      }

      if (method === "POST" && p === "/api/trash/delete") {
        const body = await readJsonBody(req);
        const result = store.deleteTrashPermanent(body.id);
        sendJson(res, 200, { ...result, usage: store.computeUsage() });
        return;
      }

      if (method === "POST" && p === "/api/trash/empty") {
        const result = store.emptyTrash();
        sendJson(res, 200, { ...result, usage: store.computeUsage() });
        return;
      }

      if (method === "GET" && p === "/api/trash/download") {
        const id = url.searchParams.get("id") || "";
        const { entry, fsPath } = store.getTrashFilePath(id);
        streamFileResponse(req, res, { fsPath, name: entry.name, size: entry.size, mime: entry.mime }, { download: true });
        return;
      }

      if (method === "POST" && p === "/api/terminal/exec") {
        const body = await readJsonBody(req, 64 * 1024);
        const ask = /^\s*ask\s+(.+)$/s.exec(body.command || "");
        if (ask) {
          const output = await hob.handoff([], ask[1]).then(() => "Handed to your assistant. The answer arrives in your conversation.", (err) => `ask: ${err.message}`);
          sendJson(res, 200, { ok: !output.startsWith("ask:"), output, cwd: body.cwd || "v:/" });
          return;
        }
        const result = runTerminalCommand(cfg, store, {
          commandLine: body.command || "",
          cwd: body.cwd || "v:/",
          history: body.history || [],
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && p === "/api/terminal/complete") {
        const body = await readJsonBody(req, 16 * 1024);
        sendJson(res, 200, completeTerminalInput(cfg, store, { prefix: body.prefix || "", cwd: body.cwd || "v:/" }));
        return;
      }

      if (method === "GET" && p === "/api/system/status") {
        const usage = store.computeUsage();
        sendJson(res, 200, collectSystemStatus(cfg, usage));
        return;
      }

      if (method === "GET" && p === "/api/audit") {
        const limit = Number(url.searchParams.get("limit") || 100);
        sendJson(res, 200, { entries: store.readAudit(limit) });
        return;
      }

      sendJson(res, 404, { error: "API route not found", code: "NOT_FOUND" });
      return;
    }

    if (method === "GET" || method === "HEAD") {
      serveStatic(req, res, p);
      return;
    }

    sendJson(res, 405, { error: "Method not allowed", code: "METHOD_NOT_ALLOWED" });
  } catch (err) {
    sendError(res, err);
  }
});

server.listen(cfg.port, "127.0.0.1", () => {
  console.log(`Hob OS v${APP_VERSION} listening on http://127.0.0.1:${cfg.port} (data: ${cfg.dataDir}, readonly: ${cfg.readonlyRoot ? "enabled" : "disabled"})`);
});
