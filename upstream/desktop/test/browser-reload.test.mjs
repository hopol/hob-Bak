import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { WebSocket } from "ws";

const require = createRequire(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.resolve(__dirname, "../desktopd/server.mjs");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function writeExecutable(file, content) {
  fs.writeFileSync(file, content, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

async function waitFor(fn, { timeoutMs = 8000, intervalMs = 40, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`等待超时：${label}${lastErr ? ` (${lastErr.message})` : ""}`);
}

function createReloadMockBin(root, stateDir) {
  const binDir = path.join(root, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const xdoLog = path.join(stateDir, "xdotool.log");
  const cdpLog = path.join(stateDir, "cdp.log");
  const modeFile = path.join(stateDir, "xdo-mode.txt");
  fs.writeFileSync(xdoLog, "");
  fs.writeFileSync(cdpLog, "");
  fs.writeFileSync(modeFile, "ok");

  writeExecutable(path.join(binDir, "Xtigervnc"), "#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n");
  writeExecutable(path.join(binDir, "openbox"), "#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n");
  writeExecutable(path.join(binDir, "tint2"), "#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n");
  writeExecutable(path.join(binDir, "hsetroot"), "#!/bin/sh\nexit 0\n");
  writeExecutable(path.join(binDir, "xprop"), "#!/bin/sh\nexit 0\n");
  writeExecutable(path.join(binDir, "dbus-daemon"), "#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n");
  writeExecutable(
    path.join(binDir, "localedef"),
    `#!/bin/sh
if [ "$1" = "--list-archive" ]; then
  printf 'zh_CN.utf8\\nen_US.utf8\\n'
fi
exit 0
`,
  );

  writeExecutable(
    path.join(binDir, "xdotool"),
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const mode = fs.readFileSync(${JSON.stringify(modeFile)}, "utf8").trim();
if (args[0] === "getdisplaygeometry") {
  console.log("1280 800");
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(xdoLog)}, JSON.stringify(args) + "\\n");
if (args[0] === "search") {
  if (mode === "missing") process.exit(1);
  console.log("41943042"); // 0x02800002
  process.exit(0);
}
if (args[0] === "windowactivate" || args[0] === "windowraise") {
  if (mode === "slow-focus" && args[0] === "windowactivate") {
    const end = Date.now() + 180;
    while (Date.now() < end) {}
  }
  process.exit(0);
}
if (args[0] === "getactivewindow") {
  console.log(mode === "wrong-focus" ? "0x00999999" : "0x02800002");
  process.exit(0);
}
if (args[0] === "key") {
  process.exit(0);
}
process.exit(0);
`,
  );

  // Mock Chrome that exposes a local WS CDP endpoint and logs every incoming connection/message.
  const wsPathResolved = require.resolve("ws");
  const mockChrome = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { WebSocketServer } = require(${JSON.stringify(wsPathResolved)});
const args = process.argv.slice(2);
const userDirArg = args.find((a) => a.startsWith("--user-data-dir="));
const userDir = userDirArg ? userDirArg.slice("--user-data-dir=".length) : process.cwd();
const wsPath = "/devtools/browser/mock-reload";
const wss = new WebSocketServer({ host: "127.0.0.1", port: 0, path: wsPath });
wss.on("listening", () => {
  const { port } = wss.address();
  fs.mkdirSync(userDir, { recursive: true });
  fs.writeFileSync(path.join(userDir, "DevToolsActivePort"), port + "\\n" + wsPath + "\\n");
});
wss.on("connection", (ws) => {
  fs.appendFileSync(${JSON.stringify(cdpLog)}, "connect\\n");
  ws.on("message", (data) => {
    fs.appendFileSync(${JSON.stringify(cdpLog)}, "msg:" + data.toString() + "\\n");
    try {
      const m = JSON.parse(data.toString());
      if (m.method === "Browser.close") {
        ws.send(JSON.stringify({ id: m.id, result: {} }));
        setTimeout(() => process.exit(0), 20);
        return;
      }
      if (m.method === "Storage.getCookies") {
        ws.send(JSON.stringify({ id: m.id, result: { cookies: [] } }));
        return;
      }
      ws.send(JSON.stringify({ id: m.id, result: {} }));
    } catch {}
  });
});
setInterval(() => {}, 1000);
`;
  writeExecutable(path.join(binDir, "google-chrome-stable"), mockChrome);
  writeExecutable(path.join(binDir, "chromium"), mockChrome);

  return {
    binDir,
    setMode(m) { fs.writeFileSync(modeFile, m); },
    readXdo() {
      return fs.readFileSync(xdoLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    },
    clearXdo() { fs.writeFileSync(xdoLog, ""); },
    readCdp() {
      return fs.readFileSync(cdpLog, "utf8").trim().split("\n").filter(Boolean);
    },
    clearCdp() { fs.writeFileSync(cdpLog, ""); },
  };
}

test("POST /api/screens/:id/browser/reload 零 CDP 干净重载、鉴权、cdp_active 与窗口焦点校验", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hob-browser-reload-"));
  const dataDir = path.join(root, "data");
  const runtimeDir = path.join(root, "runtime");
  const stateDir = path.join(root, "state");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(stateDir, { recursive: true });

  const mock = createReloadMockBin(root, stateDir);
  const port = await getFreePort();
  const token = "reload-test-master-token";
  const dockTok = crypto.createHmac("sha256", Buffer.from(token, "utf8")).update("dock:demo").digest("hex");

  const child = spawn(process.execPath, [SERVER_PATH], {
    detached: true,
    env: {
      ...process.env,
      PATH: `${mock.binDir}:${process.env.PATH || "/usr/bin:/bin"}`,
      DESKTOP_DATA: dataDir,
      DESKTOP_RUNTIME_DIR: runtimeDir,
      DESKTOP_PORT: String(port),
      DESKTOP_TOKEN: token,
      DESKTOP_BROWSER: "chrome",
      DESKTOP_AUTO_RESTORE_PACKAGES: "0",
      DESKTOP_RESOLUTION: "1280x800",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (d) => { logs += d.toString(); });
  child.stderr.on("data", (d) => { logs += d.toString(); });

  t.after(async () => {
    if (child.exitCode === null) {
      try { child.kill("SIGTERM"); } catch {}
      await new Promise((resolve) => {
        const tm = setTimeout(() => {
          try { process.kill(-child.pid, "SIGKILL"); } catch {}
          resolve();
        }, 8000);
        child.once("exit", () => { clearTimeout(tm); resolve(); });
      });
    }
    try { process.kill(-child.pid, "SIGKILL"); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  });

  const api = async (method, urlPath, authToken = token, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: {
        authorization: `Bearer ${authToken}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json() };
  };

  try {
    await waitFor(async () => {
      try { return (await api("GET", "/api/health")).status === 200; } catch { return false; }
    }, { label: "desktopd ready" });
  } catch (err) {
    throw new Error(`${err.message}\nlogs:\n${logs}`);
  }

  // 1. /api/health 声明 browser-clean-reload 能力
  const health = await api("GET", "/api/health");
  assert.ok(health.json.capabilities.includes("browser-clean-reload"));

  // 2. dock 令牌一律 401
  const dockRes = await api("POST", "/api/screens/demo/browser/reload", dockTok, {});
  assert.equal(dockRes.status, 401);

  // 3. 屏幕未运行时返回 200 { reloaded: false, reason: "browser_not_running" }
  const noScreen = await api("POST", "/api/screens/demo/browser/reload");
  assert.equal(noScreen.status, 200);
  assert.deepEqual(noScreen.json, { reloaded: false, reason: "browser_not_running" });

  // 4. 仅启动屏幕、未启动浏览器时同样返回 browser_not_running
  assert.equal((await api("POST", "/api/screens/demo/start", token, {})).status, 200);
  const noBrowser = await api("POST", "/api/screens/demo/browser/reload");
  assert.equal(noBrowser.status, 200);
  assert.deepEqual(noBrowser.json, { reloaded: false, reason: "browser_not_running" });

  // 5. 启动浏览器，确认活跃 CDP 连接超时后返回 409 cdp_active 且不发 ctrl+r
  const startBrowserRes = await api("POST", "/api/screens/demo/browser/start", token, {});
  assert.equal(startBrowserRes.status, 200, `browser/start failed: ${JSON.stringify(startBrowserRes.json)}\nlogs:\n${logs}`);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/cdp/demo`, {
    headers: { authorization: `Bearer ${token}` },
  });
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });

  mock.clearXdo();
  const busyRes = await api("POST", "/api/screens/demo/browser/reload");
  assert.equal(busyRes.status, 409);
  assert.equal(busyRes.json?.error?.code, "cdp_active");
  assert.equal(mock.readXdo().some((a) => a[0] === "key"), false);

  // 6. CDP 在轮询窗口内断开（~200ms）：等待后零 CDP 聚焦并发送纯 X11 ctrl+r（不传 --window）
  mock.clearXdo();
  mock.clearCdp();
  setTimeout(() => ws.close(), 200);
  const okRes = await api("POST", "/api/screens/demo/browser/reload");
  assert.equal(okRes.status, 200);
  assert.deepEqual(okRes.json, { reloaded: true });
  assert.deepEqual(mock.readCdp(), [], "browser/reload 严禁建立任何 CDP 连接或发 CDP 消息");
  const xdoCalls = mock.readXdo();
  const keyCalls = xdoCalls.filter((a) => a[0] === "key");
  assert.deepEqual(keyCalls, [["key", "--clearmodifiers", "ctrl+r"]]);
  assert.ok(xdoCalls.some((a) => a[0] === "windowactivate" && a[1] === "--sync" && a[2] === "41943042"));
  assert.ok(xdoCalls.some((a) => a[0] === "getactivewindow"));

  // 7. 焦点验证失败时拒绝发送 ctrl+r
  mock.setMode("wrong-focus");
  mock.clearXdo();
  const mismatchRes = await api("POST", "/api/screens/demo/browser/reload");
  assert.equal(mismatchRes.status, 409);
  assert.equal(mismatchRes.json?.error?.code, "focus_mismatch");
  assert.equal(mock.readXdo().some((a) => a[0] === "key"), false);

  // 8. 找不到可见浏览器窗口时返回 200 { reloaded: false, reason: "browser_window_not_found" }
  mock.setMode("missing");
  mock.clearXdo();
  const missingRes = await api("POST", "/api/screens/demo/browser/reload");
  assert.equal(missingRes.status, 200);
  assert.deepEqual(missingRes.json, { reloaded: false, reason: "browser_window_not_found" });
  assert.equal(mock.readXdo().some((a) => a[0] === "key"), false);

  // 9. 并发原子性：windowactivate 慢执行期间提交 /input，聚焦校验到 ctrl+r 之间不得插入其他输入动作
  mock.setMode("slow-focus");
  mock.clearXdo();
  const reloadPromise = api("POST", "/api/screens/demo/browser/reload");
  await new Promise((r) => setTimeout(r, 40));
  const inputPromise = api("POST", "/api/screens/demo/input", token, {
    actions: [{ type: "move", x: 10, y: 20 }],
  });
  const [raceReload, raceInput] = await Promise.all([reloadPromise, inputPromise]);
  assert.equal(raceReload.status, 200);
  assert.deepEqual(raceReload.json, { reloaded: true });
  assert.equal(raceInput.status, 200);
  const seq = mock.readXdo().map((a) => a[0]);
  const actIdx = seq.indexOf("windowactivate");
  const keyIdx = seq.indexOf("key");
  const moveIdx = seq.indexOf("mousemove");
  assert.ok(actIdx >= 0 && keyIdx > actIdx && moveIdx >= 0, `unexpected sequence: ${JSON.stringify(seq)}`);
  assert.ok(moveIdx < actIdx || moveIdx > keyIdx, `input interleaved between focus and key: ${JSON.stringify(seq)}`);
  assert.deepEqual(seq.slice(actIdx, keyIdx + 1), ["windowactivate", "windowraise", "getactivewindow", "key"]);
});
