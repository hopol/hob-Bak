import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import { basename, join } from "node:path";
import { MAX_TERMINAL_OUTPUT_BYTES, isSensitiveHostSegment } from "./config.mjs";
import { joinLogical, normalizeLogicalPath, PathError, resolveSafeFsPath } from "./paths.mjs";
import { formatBytesPlain } from "./store.mjs";
import { collectSystemStatus } from "./sysinfo.mjs";

const COMMAND_DOCS = {
  help: "help [command]           Show available commands or help for one command",
  man: "man <command>            Alias for help <command>",
  whoami: "whoami                   Print effective terminal username",
  hostname: "hostname                 Print system name",
  uname: "uname [-a]               Print runtime kernel/platform summary",
  date: "date                     Print current date and time",
  uptime: "uptime                   Show how long the runtime has been up",
  status: "status                   Show aligned runtime & workspace status report",
  apps: "apps                     List registered Hob OS applications",
  df: "df [-h]                  Report workspace quota & runtime filesystem usage",
  free: "free [-h]                Display amount of free and used memory",
  quota: "quota                    Show virtual workspace quota summary",
  pwd: "pwd                      Print current logical working directory",
  ls: "ls [-l] [-a] [-F] [-h]   List directory contents",
  cd: "cd [path]                Change current directory (v:/ or host:/)",
  cat: "cat [-n] <file>          Print file contents (capped at 500 lines)",
  head: "head [-n N] <file>       Output the first N lines (default 10)",
  tail: "tail [-n N] <file>       Output the last N lines (default 10)",
  wc: "wc [-l] [-w] [-c] <file> Print line, word, and byte counts",
  grep: "grep [-i] [-n] [-r] <pat> <path>  Search text pattern safely",
  find: "find [path] [-name pat]  Search entries by name (max 500)",
  tree: "tree [-L N] [path]       Display directory tree (max depth 5, 500 entries)",
  stat: "stat <path>              Display file or directory metadata",
  du: "du [-h] [-s] [path]      Estimate file space usage",
  mkdir: "mkdir [-p] <dir>         Create directory inside v:/",
  touch: "touch <file>             Create empty file inside v:/",
  cp: "cp [-r] <src> <dst>      Copy file or folder into v:/",
  mv: "mv <src> <dst>           Move or rename inside v:/",
  rm: "rm [-r] <path>           Move item to Trash (permanent delete is GUI-only)",
  rmdir: "rmdir <dir>              Move empty directory to Trash",
  echo: "echo <text>              Display a line of text (no expansion/redirection)",
  open: "open <path>              Open file in Preview window",
  edit: "edit <path>              Open file in Editor window",
  vim: "vim <path>               Alias for edit <path>",
  run: "run <app>                Open a desktop app by name, e.g. run mines",
  ask: "ask <text>               Hand a request to your Hob assistant",
  neofetch: "neofetch                 System summary, with a flame",
  cowsay: "cowsay <text>            A cow says it for you",
  fortune: "fortune                  A line for the day",
  clear: "clear                    Clear terminal screen",
  history: "history                  Show session command history",
};

const REGISTERED_APPS_LIST = [
  { id: "files", name: "Files", desc: "Workspace & read-only file manager" },
  { id: "editor", name: "Editor", desc: "Code & Markdown editor with Vim mode" },
  { id: "preview", name: "Preview", desc: "Multi-format safe viewer" },
  { id: "notes", name: "Notes", desc: "Sticky notes, pinned to the desktop" },
  { id: "terminal", name: "Terminal", desc: "English allowlisted safe shell" },
  { id: "system", name: "System", desc: "Live resource & storage monitor" },
  { id: "mines", name: "Mines", desc: "Minesweeper" },
  { id: "trash", name: "Trash", desc: "Recoverable deleted items" },
  { id: "settings", name: "Settings", desc: "Appearance, editor, storage & about" },
];

const FORTUNES = [
  "A tidy desktop is a sign of a full Trash.",
  "Name the file now, or meet final-final-2 later.",
  "Slow is smooth, smooth is fast.",
  "The best time to back up was yesterday. The second best is now.",
  "Every campfire started as a spark.",
  "Done is better than perfect; saved is better than done.",
  "If it works, write down why.",
];

const FLAME_ART = [
  "      ,      ",
  "     /|      ",
  "    / |_  ,  ",
  "  ,/   | /|  ",
  " /  .-. \\/ \\ ",
  "|  ( o o )  |",
  " \\  '---'  / ",
  "  '-.___.-'  ",
];

const BLOCKED_SHELL_HINT =
  "Shell chaining, pipes, redirection, command substitution, background jobs, environment expansion, and wildcards are disabled. Run one allowlisted command at a time.";

/**
 * Tokenize a single safe command line while rejecting shell metacharacters
 * outside quotes and forbidding command substitution / expansion anywhere.
 */
function tokenizeSafe(line) {
  const tokens = [];
  let current = "";
  let quote = null;
  let inToken = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "`") {
        throw new Error(`Rejected: backtick command substitution is not allowed. ${BLOCKED_SHELL_HINT}`);
      } else if (ch === "$") {
        throw new Error(`Rejected: variable/command expansion ('$') is not allowed. ${BLOCKED_SHELL_HINT}`);
      } else if (ch === "\\" && i + 1 < line.length) {
        current += line[i + 1];
        i += 1;
      } else {
        current += ch;
      }
      continue;
    }

    // Outside quotes
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&" || ch === ">" || ch === "<" || ch === "`") {
      throw new Error(`Rejected: shell operator '${ch}' is not allowed. ${BLOCKED_SHELL_HINT}`);
    }
    if (ch === "$") {
      throw new Error(`Rejected: variable/command expansion ('$') is not allowed. ${BLOCKED_SHELL_HINT}`);
    }
    if (ch === "(" || ch === ")") {
      throw new Error(`Rejected: subshell syntax '${ch}' is not allowed. ${BLOCKED_SHELL_HINT}`);
    }
    if (ch === "*" || ch === "?") {
      throw new Error(`Rejected: wildcard expansion ('${ch}') is not allowed. Pass explicit paths or use find -name.`);
    }
    if (ch === "\\" && i + 1 < line.length) {
      current += line[i + 1];
      inToken = true;
      i += 1;
      continue;
    }
    current += ch;
    inToken = true;
  }

  if (quote !== null) {
    throw new Error("Syntax error: unterminated quote");
  }
  if (inToken) tokens.push(current);
  return tokens;
}

function capOutput(text) {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= MAX_TERMINAL_OUTPUT_BYTES) return text;
  const sliced = buf.subarray(0, MAX_TERMINAL_OUTPUT_BYTES).toString("utf8");
  return `${sliced}\n... [output truncated at 64 KiB]`;
}

function formatGnuDate(d = new Date()) {
  return d.toUTCString().replace("GMT", "UTC");
}

function formatUptime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const up = days > 0
    ? `${days} day${days === 1 ? "" : "s"}, ${String(hours).padStart(2, " ")}:${String(mins).padStart(2, "0")}`
    : `${hours}:${String(mins).padStart(2, "0")}`;
  return up;
}

function lsDate(mtimeMs) {
  const d = new Date(mtimeMs);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const m = months[d.getMonth()];
  const day = String(d.getDate()).padStart(2, " ");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${m} ${day} ${hh}:${mm}`;
}

function padRight(s, w) {
  return String(s).length >= w ? String(s) : String(s) + " ".repeat(w - String(s).length);
}

function padLeft(s, w) {
  return String(s).length >= w ? String(s) : " ".repeat(w - String(s).length) + String(s);
}

function parseFlags(args, allowedShorts = "") {
  const flags = new Set();
  const positional = [];
  const opts = {};
  let stopFlags = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (stopFlags) {
      positional.push(a);
      continue;
    }
    if (a === "--") {
      stopFlags = true;
      continue;
    }
    if (a === "-n" && (allowedShorts.includes("N") || allowedShorts.includes("L"))) {
      if (i + 1 < args.length && /^\d+$/.test(args[i + 1])) {
        opts.n = Number(args[++i]);
        flags.add("n");
        continue;
      }
    }
    if (a === "-L" && allowedShorts.includes("L")) {
      if (i + 1 >= args.length || !/^\d+$/.test(args[i + 1])) {
        throw new Error("option requires a positive integer argument -- 'L'");
      }
      opts.L = Number(args[++i]);
      continue;
    }
    if (a === "-name" && allowedShorts.includes("M")) {
      if (i + 1 >= args.length) throw new Error("missing argument to `-name'");
      opts.name = args[++i];
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      for (const ch of a.slice(1)) {
        if (!allowedShorts.includes(ch)) {
          throw new Error(`invalid option -- '${ch}'`);
        }
        flags.add(ch);
      }
      continue;
    }
    positional.push(a);
  }
  return { flags, positional, opts };
}

function resolveArgPath(cwd, arg) {
  if (!arg || arg === "~") return normalizeLogicalPath("v:/");
  if (arg === ".") return normalizeLogicalPath(cwd);
  return joinLogical(cwd, arg);
}

export function runTerminalCommand(cfg, store, { commandLine, cwd = "v:/", history = [] }) {
  const raw = String(commandLine || "").trim();
  let safeCwd = "v:/";
  try {
    safeCwd = normalizeLogicalPath(cwd).logical;
  } catch {
    safeCwd = "v:/";
  }

  if (!raw) {
    return { ok: true, output: "", cwd: safeCwd };
  }

  let tokens;
  try {
    tokens = tokenizeSafe(raw);
  } catch (err) {
    store.audit("terminal.reject", raw.slice(0, 80), "rejected", err.message);
    return { ok: false, output: err.message, cwd: safeCwd };
  }

  if (!tokens.length) return { ok: true, output: "", cwd: safeCwd };
  const cmd = tokens[0];
  const args = tokens.slice(1);

  if (!(cmd in COMMAND_DOCS)) {
    const msg = `${cmd}: command not found (or not in allowlist). Type 'help' for supported commands.`;
    store.audit("terminal.reject", cmd, "rejected", "command not allowlisted");
    return { ok: false, output: msg, cwd: safeCwd };
  }

  try {
    switch (cmd) {
      case "clear":
        return { ok: true, output: "", cwd: safeCwd, action: { type: "clear" } };

      case "help":
      case "man": {
        if (args.length > 0) {
          const target = args[0];
          if (COMMAND_DOCS[target]) {
            return { ok: true, output: COMMAND_DOCS[target], cwd: safeCwd };
          }
          return { ok: false, output: `No manual entry for ${target}`, cwd: safeCwd };
        }
        const lines = [
          "Hob OS Safe Terminal (English only; allowlisted commands, no shell)",
          "",
          ...Object.values(COMMAND_DOCS),
          "",
          "Notes: Writes are confined to v:/. host:/ is read-only when mounted.",
        ];
        return { ok: true, output: lines.join("\n"), cwd: safeCwd };
      }

      case "whoami":
        return { ok: true, output: cfg.terminalUsername, cwd: safeCwd };

      case "hostname":
        return { ok: true, output: cfg.assistantName, cwd: safeCwd };

      case "uname": {
        const { flags } = parseFlags(args, "a");
        if (flags.has("a")) {
          return {
            ok: true,
            output: `${os.type()} ${cfg.assistantName} ${os.release()} ${os.arch()} (Hob OS virtual shell / Node ${process.version})`,
            cwd: safeCwd,
          };
        }
        return { ok: true, output: os.type(), cwd: safeCwd };
      }

      case "date":
        return { ok: true, output: formatGnuDate(new Date()), cwd: safeCwd };

      case "uptime": {
        const up = formatUptime(os.uptime());
        const load = os.loadavg().map((n) => n.toFixed(2)).join(", ");
        const now = new Date().toTimeString().slice(0, 8);
        return { ok: true, output: ` ${now} up ${up},  1 user,  load average: ${load}`, cwd: safeCwd };
      }

      case "echo":
        return { ok: true, output: args.join(" "), cwd: safeCwd };

      case "history": {
        const list = Array.isArray(history) ? history.slice(-100) : [];
        const lines = list.map((entry, idx) => `${padLeft(idx + 1, 4)}  ${entry}`);
        return { ok: true, output: lines.join("\n") || "(empty history)", cwd: safeCwd };
      }

      case "apps": {
        const lines = REGISTERED_APPS_LIST.map((a) => `${padRight(a.id, 12)} ${padRight(a.name, 10)} ${a.desc}`);
        return { ok: true, output: lines.join("\n"), cwd: safeCwd };
      }

      case "pwd":
        return { ok: true, output: safeCwd, cwd: safeCwd };

      case "cd": {
        if (args.length > 1) {
          return { ok: false, output: "cd: too many arguments", cwd: safeCwd };
        }
        const target = resolveArgPath(safeCwd, args[0] || "v:/");
        const resolved = resolveSafeFsPath(cfg, target.logical, { mustExist: true });
        if (!lstatSync(resolved.fsPath).isDirectory()) {
          return { ok: false, output: `cd: ${args[0]}: Not a directory`, cwd: safeCwd };
        }
        return { ok: true, output: "", cwd: resolved.logical };
      }

      case "ls": {
        const { flags, positional } = parseFlags(args, "laFh");
        const target = positional[0] ? resolveArgPath(safeCwd, positional[0]) : normalizeLogicalPath(safeCwd);
        const showHidden = flags.has("a");
        const longFmt = flags.has("l");
        const classify = flags.has("F");
        const human = flags.has("h");

        const resolved = resolveSafeFsPath(cfg, target.logical, { mustExist: true });
        const lst = lstatSync(resolved.fsPath);
        if (lst.isFile()) {
          const name = basename(resolved.fsPath);
          const sz = human ? formatBytesPlain(lst.size) : String(lst.size);
          return {
            ok: true,
            output: longFmt ? `-rw-r--r-- 1 ${cfg.terminalUsername} ${cfg.terminalUsername} ${padLeft(sz, 8)} ${lsDate(lst.mtimeMs)} ${name}` : name,
            cwd: safeCwd,
          };
        }

        const dirData = store.listDir(resolved.logical, { showHidden: true });
        const filtered = showHidden ? dirData.items : dirData.items.filter((x) => !x.name.startsWith("."));
        if (!filtered.length) return { ok: true, output: "", cwd: safeCwd };
        if (longFmt) {
          const lines = filtered.map((item) => {
            const mode = item.kind === "folder" ? (item.readOnly ? "dr-xr-xr-x" : "drwxr-xr-x") : (item.readOnly ? "-r--r--r--" : "-rw-r--r--");
            const sz = human ? formatBytesPlain(item.size) : String(item.size);
            const suffix = classify && item.kind === "folder" ? "/" : "";
            return `${mode} 1 ${cfg.terminalUsername} ${cfg.terminalUsername} ${padLeft(sz, 9)} ${lsDate(item.mtimeMs)} ${item.name}${suffix}`;
          });
          return { ok: true, output: `total ${filtered.length}\n${lines.join("\n")}`, cwd: safeCwd };
        }
        const entries = filtered.map((item) => (classify && item.kind === "folder" ? `${item.name}/` : item.name));
        return { ok: true, output: entries.join("  "), cwd: safeCwd };
      }

      case "stat": {
        if (!args.length) return { ok: false, output: "stat: missing operand", cwd: safeCwd };
        const target = resolveArgPath(safeCwd, args[0]);
        const st = store.statItem(target.logical);
        const lines = [
          `  File: ${st.path}`,
          `  Type: ${st.kind}${st.readOnly ? " (read-only)" : ""}`,
          `  Size: ${st.size} (${formatBytesPlain(st.size)})`,
          `  MIME: ${st.mime}`,
          `Modify: ${st.modifiedAt}`,
          `Create: ${st.createdAt}`,
        ];
        return { ok: true, output: lines.join("\n"), cwd: safeCwd };
      }

      case "cat": {
        const { flags, positional } = parseFlags(args, "n");
        if (!positional.length) return { ok: false, output: "cat: missing file operand", cwd: safeCwd };
        const target = resolveArgPath(safeCwd, positional[0]);
        const data = store.readFileText(target.logical);
        const lines = data.content.split(/\r?\n/);
        const capped = lines.slice(0, 500);
        const out = flags.has("n")
          ? capped.map((l, i) => `${padLeft(i + 1, 6)}\t${l}`).join("\n")
          : capped.join("\n");
        const suffix = lines.length > 500 ? `\n... [truncated: showing 500 of ${lines.length} lines]` : "";
        return { ok: true, output: capOutput(out + suffix), cwd: safeCwd };
      }

      case "head":
      case "tail": {
        const { opts, positional } = parseFlags(args, "N");
        const n = opts.n ?? 10;
        if (!positional.length) return { ok: false, output: `${cmd}: missing file operand`, cwd: safeCwd };
        const target = resolveArgPath(safeCwd, positional[0]);
        const data = store.readFileText(target.logical);
        const lines = data.content.split(/\r?\n/);
        const slice = cmd === "head" ? lines.slice(0, Math.max(0, n)) : lines.slice(-Math.max(0, n));
        return { ok: true, output: capOutput(slice.join("\n")), cwd: safeCwd };
      }

      case "wc": {
        const { flags, positional } = parseFlags(args, "lwc");
        if (!positional.length) return { ok: false, output: "wc: missing file operand", cwd: safeCwd };
        const target = resolveArgPath(safeCwd, positional[0]);
        const data = store.readFileText(target.logical);
        const lineCount = data.content ? data.content.split(/\r?\n/).length : 0;
        const wordCount = data.content.trim() ? data.content.trim().split(/\s+/).length : 0;
        const byteCount = Buffer.byteLength(data.content, "utf8");
        const showAll = !flags.has("l") && !flags.has("w") && !flags.has("c");
        const parts = [];
        if (showAll || flags.has("l")) parts.push(padLeft(lineCount, 6));
        if (showAll || flags.has("w")) parts.push(padLeft(wordCount, 6));
        if (showAll || flags.has("c")) parts.push(padLeft(byteCount, 6));
        return { ok: true, output: `${parts.join(" ")} ${positional[0]}`, cwd: safeCwd };
      }

      case "grep": {
        const { flags, positional } = parseFlags(args, "inr");
        if (positional.length < 2) {
          return { ok: false, output: "Usage: grep [-i] [-n] [-r] <pattern> <path>", cwd: safeCwd };
        }
        const pattern = positional[0];
        const target = resolveArgPath(safeCwd, positional[1]);
        const resolved = resolveSafeFsPath(cfg, target.logical, { mustExist: true });
        const ignoreCase = flags.has("i");
        const showLine = flags.has("n");
        const recursive = flags.has("r");
        const needle = ignoreCase ? pattern.toLowerCase() : pattern;
        const hits = [];

        const scanFile = (fsPath, displayPath) => {
          let buf;
          try {
            const st = lstatSync(fsPath);
            if (st.size > 2 * 1024 * 1024) return;
            buf = readFileSync(fsPath);
            if (buf.subarray(0, 4096).includes(0)) return;
          } catch {
            return;
          }
          const lines = buf.toString("utf8").split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            const hay = ignoreCase ? lines[i].toLowerCase() : lines[i];
            if (hay.includes(needle)) {
              const prefix = recursive ? `${displayPath}:` : "";
              const num = showLine ? `${i + 1}:` : "";
              hits.push(`${prefix}${num}${lines[i]}`);
              if (hits.length >= 200) return;
            }
          }
        };

        const lst = lstatSync(resolved.fsPath);
        if (lst.isFile()) {
          scanFile(resolved.fsPath, resolved.logical);
        } else if (lst.isDirectory()) {
          if (!recursive) {
            return { ok: false, output: `grep: ${positional[1]}: Is a directory (use -r)`, cwd: safeCwd };
          }
          const walk = (dir, logicalDir) => {
            if (hits.length >= 200) return;
            for (const ent of readdirSync(dir)) {
              const full = join(dir, ent);
              let clst;
              try {
                clst = lstatSync(full);
              } catch {
                continue;
              }
              if (clst.isSymbolicLink()) continue;
              if (resolved.root === "host" && isSensitiveHostSegment(ent, clst.isDirectory())) continue;
              const childLog = logicalDir.endsWith("/") ? `${logicalDir}${ent}` : `${logicalDir}/${ent}`;
              if (clst.isDirectory()) walk(full, childLog);
              else if (clst.isFile()) scanFile(full, childLog);
            }
          };
          walk(resolved.fsPath, resolved.logical);
        }
        return { ok: true, output: capOutput(hits.join("\n")), cwd: safeCwd };
      }

      case "find": {
        const { opts, positional } = parseFlags(args, "M");
        const start = positional[0] ? resolveArgPath(safeCwd, positional[0]) : normalizeLogicalPath(safeCwd);
        const resolved = resolveSafeFsPath(cfg, start.logical, { mustExist: true });
        const needle = opts.name ? opts.name.toLowerCase() : null;
        const results = [];
        let truncated = false;

        const matchSimple = (name) => {
          if (!needle) return true;
          const lower = name.toLowerCase();
          if (needle.startsWith("*") && needle.endsWith("*") && needle.length > 2) {
            return lower.includes(needle.slice(1, -1));
          }
          if (needle.startsWith("*")) return lower.endsWith(needle.slice(1));
          if (needle.endsWith("*")) return lower.startsWith(needle.slice(0, -1));
          return lower === needle;
        };

        const walk = (dirFs, logDir) => {
          if (results.length >= 500) {
            truncated = true;
            return;
          }
          for (const ent of readdirSync(dirFs)) {
            const full = join(dirFs, ent);
            let lst;
            try {
              lst = lstatSync(full);
            } catch {
              continue;
            }
            if (lst.isSymbolicLink()) continue;
            if (resolved.root === "host" && isSensitiveHostSegment(ent, lst.isDirectory())) continue;
            const childLog = logDir.endsWith("/") ? `${logDir}${ent}` : `${logDir}/${ent}`;
            if (matchSimple(ent)) results.push(childLog);
            if (lst.isDirectory()) walk(full, childLog);
          }
        };
        walk(resolved.fsPath, resolved.logical);
        const suffix = truncated ? "\n... [truncated at 500 entries]" : "";
        return { ok: true, output: capOutput(results.join("\n") + suffix), cwd: safeCwd };
      }

      case "tree": {
        const { opts, positional } = parseFlags(args, "L");
        const maxDepth = Math.min(opts.L ?? 3, 5);
        const start = positional[0] ? resolveArgPath(safeCwd, positional[0]) : normalizeLogicalPath(safeCwd);
        const resolved = resolveSafeFsPath(cfg, start.logical, { mustExist: true });
        const lines = [resolved.logical];
        let count = 0;
        let dirs = 0;
        let files = 0;

        const walk = (dirFs, prefix, depth) => {
          if (depth > maxDepth || count >= 500) return;
          let names;
          try {
            names = readdirSync(dirFs).sort();
          } catch {
            return;
          }
          const valid = names.filter((n) => {
            try {
              const lst = lstatSync(join(dirFs, n));
              if (lst.isSymbolicLink()) return false;
              if (resolved.root === "host" && isSensitiveHostSegment(n, lst.isDirectory())) return false;
              return true;
            } catch {
              return false;
            }
          });
          valid.forEach((name, idx) => {
            if (count >= 500) return;
            count += 1;
            const isLast = idx === valid.length - 1;
            const connector = isLast ? "└── " : "├── ";
            const full = join(dirFs, name);
            const lst = lstatSync(full);
            lines.push(`${prefix}${connector}${name}${lst.isDirectory() ? "/" : ""}`);
            if (lst.isDirectory()) {
              dirs += 1;
              walk(full, prefix + (isLast ? "    " : "│   "), depth + 1);
            } else {
              files += 1;
            }
          });
        };

        walk(resolved.fsPath, "", 1);
        lines.push("", `${dirs} directories, ${files} files${count >= 500 ? " (truncated at 500 entries)" : ""}`);
        return { ok: true, output: capOutput(lines.join("\n")), cwd: safeCwd };
      }

      case "du": {
        const { flags, positional } = parseFlags(args, "hs");
        const start = positional[0] ? resolveArgPath(safeCwd, positional[0]) : normalizeLogicalPath(safeCwd);
        const resolved = resolveSafeFsPath(cfg, start.logical, { mustExist: true });
        const human = flags.has("h");
        const calcSize = (p) => {
          const lst = lstatSync(p);
          if (lst.isFile()) return lst.size;
          if (!lst.isDirectory()) return 0;
          let sum = 0;
          for (const ent of readdirSync(p)) {
            const full = join(p, ent);
            try {
              const cl = lstatSync(full);
              if (cl.isSymbolicLink()) continue;
              if (resolved.root === "host" && isSensitiveHostSegment(ent, cl.isDirectory())) continue;
              sum += calcSize(full);
            } catch { /* ignore */ }
          }
          return sum;
        };
        const bytes = calcSize(resolved.fsPath);
        const label = human ? formatBytesPlain(bytes) : String(Math.ceil(bytes / 1024));
        return { ok: true, output: `${padRight(label, 8)} ${resolved.logical}`, cwd: safeCwd };
      }

      case "df": {
        const { flags } = parseFlags(args, "h");
        const human = flags.has("h");
        const usage = store.computeUsage();
        const sys = collectSystemStatus(cfg, usage);
        const fmt = (b) => (b === null ? "N/A" : human ? formatBytesPlain(b) : String(Math.ceil(b / 1024)));
        const wsPct = usage.quotaBytes > 0 ? `${Math.round((usage.totalUsedBytes / usage.quotaBytes) * 100)}%` : "0%";
        const rtPct = sys.runtimeDisk.totalBytes ? `${Math.round((sys.runtimeDisk.usedBytes / sys.runtimeDisk.totalBytes) * 100)}%` : "N/A";
        const lines = [
          "Filesystem         Size      Used     Avail  Use%  Mounted on",
          `${padRight("workspace-quota", 16)} ${padLeft(fmt(usage.quotaBytes), 8)} ${padLeft(fmt(usage.totalUsedBytes), 9)} ${padLeft(fmt(usage.availableBytes), 9)}  ${padLeft(wsPct, 4)}  v:/`,
          `${padRight("runtime-fs", 16)} ${padLeft(fmt(sys.runtimeDisk.totalBytes), 8)} ${padLeft(fmt(sys.runtimeDisk.usedBytes), 9)} ${padLeft(fmt(sys.runtimeDisk.availBytes), 9)}  ${padLeft(rtPct, 4)}  HOB_APP_DATA`,
        ];
        if (cfg.readonlyRoot) {
          lines.push(`${padRight("readonly-mount", 16)} ${padLeft("ro", 8)} ${padLeft("-", 9)} ${padLeft("-", 9)}  ${padLeft("-", 4)}  host:/`);
        }
        return { ok: true, output: lines.join("\n"), cwd: safeCwd };
      }

      case "free": {
        const { flags } = parseFlags(args, "h");
        const human = flags.has("h");
        const sys = collectSystemStatus(cfg, store.computeUsage());
        const m = sys.memory;
        const fmt = (b) => (b === null ? "N/A" : human ? formatBytesPlain(b) : String(Math.ceil(b / 1024)));
        const lines = [
          "               total        used        free   buff/cache   available",
          `Mem:     ${padLeft(fmt(m.totalBytes), 11)} ${padLeft(fmt(m.usedBytes), 11)} ${padLeft(fmt(m.freeBytes), 11)} ${padLeft(fmt((m.buffersBytes || 0) + (m.cachedBytes || 0)), 12)} ${padLeft(fmt(m.availableBytes), 11)}`,
          `Swap:    ${padLeft(fmt(m.swapTotalBytes), 11)} ${padLeft(fmt(m.swapUsedBytes), 11)} ${padLeft(fmt(m.swapTotalBytes !== null && m.swapUsedBytes !== null ? m.swapTotalBytes - m.swapUsedBytes : null), 11)}`,
        ];
        return { ok: true, output: lines.join("\n"), cwd: safeCwd };
      }

      case "quota": {
        const u = store.computeUsage();
        const pct = u.quotaBytes > 0 ? ((u.totalUsedBytes / u.quotaBytes) * 100).toFixed(1) : "0.0";
        const lines = [
          `Workspace quota : ${formatBytesPlain(u.totalUsedBytes)} / ${formatBytesPlain(u.quotaBytes)} (${pct}%)`,
          `  Active files  : ${formatBytesPlain(u.activeBytes)} (${u.fileCount} files, ${u.folderCount} folders)`,
          `  Trash         : ${formatBytesPlain(u.trashBytes)} (${u.trashCount} items)`,
          `  Available     : ${formatBytesPlain(u.availableBytes)}`,
          `  Basis         : ${u.basisLabel}`,
        ];
        return { ok: true, output: lines.join("\n"), cwd: safeCwd };
      }

      case "status": {
        const u = store.computeUsage();
        const sys = collectSystemStatus(cfg, u);
        const lines = [
          `${cfg.title} Runtime Status`,
          `Captured at : ${sys.capturedAt}`,
          `Platform    : ${sys.platform.type} ${sys.platform.release} (${sys.platform.arch}) / Node ${sys.platform.nodeVersion}`,
          `Uptime      : ${formatUptime(sys.uptime.seconds)}`,
          `CPU         : ${sys.cpu.cores} cores${sys.cpu.totalPct !== null ? ` (${sys.cpu.totalPct}% used)` : " (sampling baseline)"}`,
          `Load avg    : ${sys.cpu.loadAvg ? sys.cpu.loadAvg.join(", ") : "Not available in this runtime"}`,
          `Memory      : ${formatBytesPlain(sys.memory.usedBytes)} / ${formatBytesPlain(sys.memory.totalBytes)} (${sys.memory.source})`,
          `Workspace   : ${formatBytesPlain(u.totalUsedBytes)} / ${formatBytesPlain(u.quotaBytes)} (${u.basisLabel})`,
          `Runtime FS  : ${sys.runtimeDisk.totalBytes !== null ? `${formatBytesPlain(sys.runtimeDisk.usedBytes)} / ${formatBytesPlain(sys.runtimeDisk.totalBytes)}` : "Not available in this runtime"}`,
          `Host mount  : ${cfg.readonlyRoot ? `Mounted read-only as host:/ (${cfg.readonlyLabel || "assistant work folder"})` : "Not configured (unavailable)"}`,
        ];
        return { ok: true, output: lines.join("\n"), cwd: safeCwd };
      }

      case "mkdir": {
        const { flags, positional } = parseFlags(args, "p");
        if (!positional.length) return { ok: false, output: "mkdir: missing operand", cwd: safeCwd };
        const target = resolveArgPath(safeCwd, positional[0]);
        if (flags.has("p")) {
          store.mkdirRecursive(target.logical);
        } else {
          const name = target.parts[target.parts.length - 1];
          const parent = target.parts.slice(0, -1);
          const parentLog = parent.length ? `${target.root}:/${parent.join("/")}` : `${target.root}:/`;
          store.createFolder(parentLog, name, { onConflict: "ask" });
        }
        return { ok: true, output: "", cwd: safeCwd };
      }

      case "touch": {
        if (!args.length) return { ok: false, output: "touch: missing file operand", cwd: safeCwd };
        const target = resolveArgPath(safeCwd, args[0]);
        const resolved = resolveSafeFsPath(cfg, target.logical, { requireWritable: true });
        if (existsSync(resolved.fsPath)) {
          return { ok: true, output: "", cwd: safeCwd };
        }
        const name = resolved.parts[resolved.parts.length - 1];
        const parent = resolved.parts.slice(0, -1);
        const parentLog = parent.length ? `${resolved.root}:/${parent.join("/")}` : `${resolved.root}:/`;
        store.createFile(parentLog, name, "", { onConflict: "ask" });
        return { ok: true, output: "", cwd: safeCwd };
      }

      case "cp": {
        const { flags, positional } = parseFlags(args, "rR");
        if (positional.length < 2) return { ok: false, output: "cp: missing file operand", cwd: safeCwd };
        const src = resolveArgPath(safeCwd, positional[0]);
        const dst = resolveArgPath(safeCwd, positional[1]);
        const recursive = flags.has("r") || flags.has("R");
        const dstResolved = resolveSafeFsPath(cfg, dst.logical, { requireWritable: true });
        if (existsSync(dstResolved.fsPath) && lstatSync(dstResolved.fsPath).isDirectory()) {
          store.copyOrMoveItem(src.logical, dst.logical, { mode: "copy", recursive, onConflict: "ask" });
        } else {
          const newName = dst.parts[dst.parts.length - 1];
          const parent = dst.parts.slice(0, -1);
          const parentLog = parent.length ? `${dst.root}:/${parent.join("/")}` : `${dst.root}:/`;
          store.copyOrMoveItem(src.logical, parentLog, { mode: "copy", newName, recursive, onConflict: "ask" });
        }
        return { ok: true, output: "", cwd: safeCwd };
      }

      case "mv": {
        if (args.length < 2) return { ok: false, output: "mv: missing file operand", cwd: safeCwd };
        const src = resolveArgPath(safeCwd, args[0]);
        const dst = resolveArgPath(safeCwd, args[1]);
        const dstResolved = resolveSafeFsPath(cfg, dst.logical, { requireWritable: true });
        if (existsSync(dstResolved.fsPath) && lstatSync(dstResolved.fsPath).isDirectory()) {
          store.copyOrMoveItem(src.logical, dst.logical, { mode: "move", recursive: true, onConflict: "ask" });
        } else {
          const newName = dst.parts[dst.parts.length - 1];
          const parent = dst.parts.slice(0, -1);
          const parentLog = parent.length ? `${dst.root}:/${parent.join("/")}` : `${dst.root}:/`;
          store.copyOrMoveItem(src.logical, parentLog, { mode: "move", newName, recursive: true, onConflict: "ask" });
        }
        return { ok: true, output: "", cwd: safeCwd };
      }

      case "rm": {
        const { flags, positional } = parseFlags(args, "rRf");
        if (!positional.length) return { ok: false, output: "rm: missing operand", cwd: safeCwd };
        const target = resolveArgPath(safeCwd, positional[0]);
        const resolved = resolveSafeFsPath(cfg, target.logical, { requireWritable: true, mustExist: true });
        const lst = lstatSync(resolved.fsPath);
        if (lst.isDirectory() && !flags.has("r") && !flags.has("R")) {
          return { ok: false, output: `rm: cannot remove '${positional[0]}': Is a directory (use -r)`, cwd: safeCwd };
        }
        store.moveToTrash(resolved.logical);
        const note = flags.has("f")
          ? `Moved '${resolved.logical}' to Trash (permanent delete is GUI-only).`
          : `Moved '${resolved.logical}' to Trash.`;
        return { ok: true, output: note, cwd: safeCwd };
      }

      case "rmdir": {
        if (!args.length) return { ok: false, output: "rmdir: missing operand", cwd: safeCwd };
        const target = resolveArgPath(safeCwd, args[0]);
        const resolved = resolveSafeFsPath(cfg, target.logical, { requireWritable: true, mustExist: true });
        if (!lstatSync(resolved.fsPath).isDirectory()) {
          return { ok: false, output: `rmdir: failed to remove '${args[0]}': Not a directory`, cwd: safeCwd };
        }
        if (readdirSync(resolved.fsPath).length > 0) {
          return { ok: false, output: `rmdir: failed to remove '${args[0]}': Directory not empty`, cwd: safeCwd };
        }
        store.moveToTrash(resolved.logical);
        return { ok: true, output: `Moved empty folder '${resolved.logical}' to Trash.`, cwd: safeCwd };
      }

      case "run": {
        const want = args.join(" ").toLowerCase();
        const app = REGISTERED_APPS_LIST.find((a) => a.id === want || a.name.toLowerCase() === want);
        if (!app) return { ok: false, output: `run: ${want ? `${want}: no such app` : "which app?"} (see 'apps')`, cwd: safeCwd };
        return { ok: true, output: `Opening ${app.name}...`, cwd: safeCwd, action: { type: "open-app", id: app.id } };
      }

      case "neofetch": {
        const u = store.computeUsage();
        const sys = collectSystemStatus(cfg, u);
        const info = [
          `${cfg.terminalUsername}@${cfg.assistantName}`,
          "-----------",
          `OS      ${cfg.title}`,
          `Kernel  ${sys.platform.type} ${sys.platform.release}`,
          `Uptime  ${formatUptime(sys.uptime.seconds)}`,
          `CPU     ${sys.cpu.cores} cores`,
          `Memory  ${formatBytesPlain(sys.memory.usedBytes)} / ${formatBytesPlain(sys.memory.totalBytes)}`,
          `Files   ${u.fileCount}, ${formatBytesPlain(u.totalUsedBytes)}`,
        ];
        return { ok: true, output: FLAME_ART.map((line, i) => `${line}   ${info[i] ?? ""}`).join("\n"), cwd: safeCwd };
      }

      case "cowsay": {
        const text = (args.join(" ") || "moo").slice(0, 200);
        const bar = "-".repeat(text.length + 2);
        return { ok: true, output: [` ${bar.replaceAll("-", "_")}`, `< ${text} >`, ` ${bar}`, "        \\   ^__^", "         \\  (oo)\\_______", "            (__)\\       )\\/\\", "                ||----w |", "                ||     ||"].join("\n"), cwd: safeCwd };
      }

      case "fortune":
        return { ok: true, output: FORTUNES[Math.floor(Math.random() * FORTUNES.length)], cwd: safeCwd };

      case "open": {
        if (!args.length) return { ok: false, output: "open: missing file operand", cwd: safeCwd };
        const target = resolveArgPath(safeCwd, args[0]);
        const st = store.statItem(target.logical);
        return {
          ok: true,
          output: `Opening ${st.path} in ${st.kind === "folder" ? "Files" : "Preview"}...`,
          cwd: safeCwd,
          action: { type: st.kind === "folder" ? "open-files" : "open-preview", path: st.path },
        };
      }

      case "edit":
      case "vim": {
        if (!args.length) return { ok: false, output: `${cmd}: missing file operand`, cwd: safeCwd };
        const target = resolveArgPath(safeCwd, args[0]);
        const st = store.statItem(target.logical);
        if (st.kind === "folder") return { ok: false, output: `${cmd}: '${args[0]}' is a directory`, cwd: safeCwd };
        return {
          ok: true,
          output: `Opening ${st.path} in Editor...`,
          cwd: safeCwd,
          action: { type: "open-editor", path: st.path },
        };
      }

      default:
        return { ok: false, output: `${cmd}: not implemented`, cwd: safeCwd };
    }
  } catch (err) {
    if (err instanceof PathError) {
      store.audit("terminal.reject", raw.slice(0, 80), "rejected", err.message);
      return { ok: false, output: `${cmd}: ${err.message}`, cwd: safeCwd };
    }
    return { ok: false, output: `${cmd}: ${err?.message || "operation failed"}`, cwd: safeCwd };
  }
}

export function completeTerminalInput(cfg, store, { prefix = "", cwd = "v:/" }) {
  const text = String(prefix || "");
  if (!text.includes(" ")) {
    const matches = Object.keys(COMMAND_DOCS).filter((c) => c.startsWith(text)).sort();
    return { matches, kind: "command" };
  }
  const lastSpace = text.lastIndexOf(" ");
  const token = text.slice(lastSpace + 1);
  const lastSlash = token.lastIndexOf("/");
  let dirPart = cwd;
  let partial = token;
  if (lastSlash >= 0) {
    const rawDir = token.slice(0, lastSlash + 1);
    partial = token.slice(lastSlash + 1);
    try {
      dirPart = joinLogical(cwd, rawDir).logical;
    } catch {
      return { matches: [], kind: "path" };
    }
  }
  try {
    const listing = store.listDir(dirPart, { showHidden: partial.startsWith(".") });
    const matches = listing.items
      .filter((i) => i.name.toLowerCase().startsWith(partial.toLowerCase()))
      .map((i) => {
        const base = lastSlash >= 0 ? token.slice(0, lastSlash + 1) : "";
        return `${base}${i.name}${i.kind === "folder" ? "/" : ""}`;
      });
    return { matches: matches.slice(0, 50), kind: "path" };
  } catch {
    return { matches: [], kind: "path" };
  }
}
