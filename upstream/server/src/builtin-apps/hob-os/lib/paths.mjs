import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { isSensitiveHostSegment } from "./config.mjs";

export class PathError extends Error {
  constructor(message, status = 400, code = "INVALID_PATH") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function normalizeLogicalPath(rawInput, defaultRoot = "v") {
  let raw = String(rawInput ?? "").trim();
  if (!raw) raw = `${defaultRoot}:/`;

  // Reject encoded traversal attempts before normalization
  if (/%2e|%2f|%5c|%00/i.test(raw)) {
    throw new PathError("Encoded traversal characters are not allowed", 400, "PATH_TRAVERSAL");
  }
  if (raw.includes("\0")) {
    throw new PathError("Null byte in path is not allowed", 400, "PATH_TRAVERSAL");
  }
  // Reject absolute host paths (starting with / or Windows drive letters other than v:/host:)
  if (raw.startsWith("\\") || /^[a-zA-Z]:[\\/]/.test(raw) && !/^v:/i.test(raw)) {
    throw new PathError("Absolute host paths are not accepted; use v:/ or host:/", 400, "ABSOLUTE_PATH");
  }

  let root = defaultRoot;
  let rest = raw;

  if (/^v:(?:\/|$)/i.test(raw)) {
    root = "v";
    rest = raw.slice(2);
  } else if (/^host:(?:\/|$)/i.test(raw)) {
    root = "host";
    rest = raw.slice(5);
  } else if (raw.startsWith("/")) {
    // Reject bare Unix paths like /etc/passwd when no virtual root prefix is given
    throw new PathError("Absolute host paths are not accepted; use v:/ or host:/", 400, "ABSOLUTE_PATH");
  }

  if (rest.includes("\\")) {
    throw new PathError("Backslashes are not allowed in paths", 400, "PATH_TRAVERSAL");
  }

  const parts = [];
  for (const seg of rest.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) {
        throw new PathError("Path escapes root directory", 403, "PATH_ESCAPE");
      }
      parts.pop();
      continue;
    }
    if (/[\x00-\x1f\x7f:]/.test(seg)) {
      throw new PathError(`Invalid path segment: ${seg}`, 400, "INVALID_SEGMENT");
    }
    parts.push(seg);
  }

  const logical = parts.length ? `${root}:/${parts.join("/")}` : `${root}:/`;
  return { root, parts, logical, rel: parts.join("/") };
}

export function joinLogical(baseLogical, relOrChild) {
  const base = normalizeLogicalPath(baseLogical);
  const child = String(relOrChild || "").trim();
  if (!child) return base;
  if (/^v:(?:\/|$)/i.test(child) || /^host:(?:\/|$)/i.test(child)) {
    return normalizeLogicalPath(child);
  }
  if (child.startsWith("/") || child.startsWith("\\")) {
    throw new PathError("Absolute host paths are not accepted", 400, "ABSOLUTE_PATH");
  }
  if (/%2e|%2f|%5c|%00/i.test(child)) {
    throw new PathError("Encoded traversal characters are not allowed", 400, "PATH_TRAVERSAL");
  }
  const parts = [...base.parts];
  for (const seg of child.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) {
        throw new PathError("Path escapes root directory", 403, "PATH_ESCAPE");
      }
      parts.pop();
      continue;
    }
    if (/[\x00-\x1f\x7f:\\]/.test(seg)) {
      throw new PathError(`Invalid path segment: ${seg}`, 400, "INVALID_SEGMENT");
    }
    parts.push(seg);
  }
  return {
    root: base.root,
    parts,
    logical: parts.length ? `${base.root}:/${parts.join("/")}` : `${base.root}:/`,
    rel: parts.join("/"),
  };
}

export function isInsideRoot(rootReal, targetPath) {
  const normRoot = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`;
  return targetPath === rootReal || targetPath.startsWith(normRoot);
}

/**
 * Resolves a logical path (v:/... or host:/...) to a real filesystem path,
 * checking every existing path segment to block symlinks and root escapes.
 */
export function resolveSafeFsPath(cfg, rawLogical, { requireWritable = false, mustExist = false } = {}) {
  const parsed = typeof rawLogical === "string" ? normalizeLogicalPath(rawLogical) : rawLogical;

  if (parsed.root === "host") {
    if (requireWritable) {
      throw new PathError("Host location (host:/) is read-only", 403, "READ_ONLY");
    }
    if (!cfg.readonlyRoot) {
      throw new PathError("Host read-only location is not configured", 404, "HOST_UNAVAILABLE");
    }
    for (let i = 0; i < parsed.parts.length; i++) {
      const seg = parsed.parts[i];
      const isLast = i === parsed.parts.length - 1;
      if (isSensitiveHostSegment(seg, !isLast)) {
        throw new PathError("Access to sensitive host file or directory is denied", 403, "SENSITIVE_PATH");
      }
    }
  }

  const baseDir = parsed.root === "host" ? cfg.readonlyRoot : cfg.workspaceDir;
  const realBase = realpathSync(baseDir);
  const candidate = resolve(realBase, parsed.rel);

  if (!isInsideRoot(realBase, candidate)) {
    throw new PathError("Path escapes root directory", 403, "PATH_ESCAPE");
  }

  // Walk every segment from root to target to prevent symlink traversal
  let current = realBase;
  for (const seg of parsed.parts) {
    current = join(current, seg);
    if (existsSync(current)) {
      const lst = lstatSync(current);
      if (lst.isSymbolicLink()) {
        throw new PathError("Symbolic links are not allowed", 403, "SYMLINK_DENIED");
      }
      const realCur = realpathSync(current);
      if (!isInsideRoot(realBase, realCur)) {
        throw new PathError("Path escapes root directory", 403, "PATH_ESCAPE");
      }
    } else if (mustExist) {
      throw new PathError(`No such file or directory: ${parsed.logical}`, 404, "NOT_FOUND");
    }
  }

  if (parsed.root === "host" && existsSync(candidate)) {
    const lst = lstatSync(candidate);
    const seg = parsed.parts[parsed.parts.length - 1];
    if (seg && isSensitiveHostSegment(seg, lst.isDirectory())) {
      throw new PathError("Access to sensitive host file or directory is denied", 403, "SENSITIVE_PATH");
    }
  }

  if (mustExist && !existsSync(candidate)) {
    throw new PathError(`No such file or directory: ${parsed.logical}`, 404, "NOT_FOUND");
  }

  return { ...parsed, fsPath: candidate, realBase };
}

export function parentLogical(logical) {
  const parsed = normalizeLogicalPath(logical);
  if (parsed.parts.length === 0) return `${parsed.root}:/`;
  const parentParts = parsed.parts.slice(0, -1);
  return parentParts.length ? `${parsed.root}:/${parentParts.join("/")}` : `${parsed.root}:/`;
}

export function ensureNoSymlinkParent(realBase, targetFsPath) {
  let cur = dirname(targetFsPath);
  while (cur.length >= realBase.length && isInsideRoot(realBase, cur)) {
    if (existsSync(cur) && lstatSync(cur).isSymbolicLink()) {
      throw new PathError("Symbolic link parent directory is not allowed", 403, "SYMLINK_DENIED");
    }
    if (cur === realBase) break;
    cur = dirname(cur);
  }
}
