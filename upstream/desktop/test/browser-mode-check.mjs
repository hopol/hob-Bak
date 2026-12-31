// 浏览器模式的实机自检：起一个真的 desktopd，经 VNC 看画面、点击、打字，再从网页里核对。Linux、macOS、Windows 都能直接跑：
//   node desktop/test/browser-mode-check.mjs
// 结果是一行 JSON；没有浏览器时是 {"skipped":true}。加 --strict 时有一项不对就以 1 退出（CI 用）。
import { fork } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { BAR } from "../desktopd/browser-screen.mjs";
import { findBrowser } from "../../server/src/local-browser.ts";

const { WebSocket } = createRequire(import.meta.url)("ws");
const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const value = await check(); if (value) return value; } return check(); };
const browser = findBrowser({ wanted: process.env.DESKTOP_BROWSER });
const strict = process.argv.includes("--strict");
if (!browser) { console.log(JSON.stringify({ skipped: true })); process.exit(strict ? 1 : 0); }

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hob-browser-"));
const auth = { authorization: "Bearer check" };
const PAGE = `<!doctype html><title>main</title><style>*{margin:0;font:16px sans-serif}input,button,select,a,canvas,div{position:absolute;left:20px}</style>
<input id=i style="top:20px;width:300px;height:30px"><button style="top:70px;width:100px;height:30px" onclick="window.n=(window.n||0)+1">b</button>
<select id=s style="top:120px;width:120px;height:30px" onchange="window.sel=s.value"><option>AA<option>BB<option>CC</select><a style="top:170px" href="/two" target=_blank>two</a>
<button style="top:210px;width:100px;height:30px" onclick="window.answer=confirm('sure?')">c</button><a style="top:260px" href="/file">file</a>
<button style="top:300px;width:100px;height:30px" onclick="navigator.geolocation.getCurrentPosition(()=>window.geo='ok',(e)=>window.geo='denied'+e.code)">g</button>
<input type=file id=f style="top:350px;width:240px" onchange="window.picked=f.files[0]?.name"><canvas id=c width=400 height=300 style="left:600px;top:100px"></canvas><div style="top:3000px">end</div>
<script>let k=0,x=c.getContext("2d");(function a(){x.fillStyle="hsl("+(k++%360)+",80%,60%)";x.fillRect(0,0,400,300);requestAnimationFrame(a)})()</script>`;
const site = http.createServer((req, res) => {
  if (req.url === "/file") { res.setHeader("content-disposition", "attachment; filename=a.txt"); return res.end("hello"); }
  res.setHeader("content-type", "text/html;charset=utf-8");
  if (req.url === "/") res.setHeader("set-cookie", "keep=1; Max-Age=86400");
  if (req.method === "POST") { let body = ""; req.on("data", (data) => { body += data; }).on("end", () => res.writeHead(303, { location: body.includes("Right-1") ? "/two" : "/login" }).end()); return; }
  if (req.url === "/login") return res.end(`<title>login</title><form method=post style="margin:0"><input name=user style="position:absolute;left:20px;top:20px;width:300px;height:30px"><input name=pass type=password style="position:absolute;left:20px;top:70px;width:300px;height:30px"><button>go</button></form>`);
  res.end(req.url === "/two" ? "<title>two</title>" : PAGE);
});
await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${site.address().port}/`;

const env = { ...process.env, DESKTOP_MODE: "browser", DESKTOP_BROWSER: browser, DESKTOP_DATA: home, DESKTOP_TOKEN: "check", DESKTOP_LANG: "zh-CN", TZ: "Asia/Tokyo" };
const service = fork(path.join(here, "../desktopd/server.mjs"), { env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
let log = "";
for (const stream of [service.stdout, service.stderr]) stream.on("data", (data) => { log += data; });
const out = { platform: process.platform };
try {
  const { port } = await new Promise((resolve, reject) => { service.once("message", resolve); service.once("exit", () => reject(new Error(`服务没有起来：${log}`))); });
  const api = async (method, url, body) => { const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { ...auth, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer()) }; };
  const open = (url, onMessage) => { const ws = new WebSocket(`ws://127.0.0.1:${port}${url}`, { headers: auth }); if (onMessage) ws.on("message", onMessage); return new Promise((resolve, reject) => { ws.once("open", () => resolve(ws)); ws.once("error", reject); }); };
  const health = (await api("GET", "/api/health")).body;
  out.mode = health.mode; out.capabilities = health.capabilities; out.execStatus = (await api("POST", "/api/screens/hob/exec", { command: "id" })).status;
  let started = Date.now();
  out.cdp = (await api("POST", "/api/screens/hob/browser/start", {})).body.cdp;
  out.startMs = Date.now() - started;

  // 助手那一头：和 Hob 一样经 /cdp 连
  const cdpSocket = async (id = "hob") => {
    const ws = await open(`/cdp/${id}`), waiting = new Map(), events = [];
    let next = 0;
    ws.on("message", (data) => { const message = JSON.parse(data); if (message.id) { waiting.get(message.id)?.(message.result ?? message); waiting.delete(message.id); } else events.push(message); });
    const send = (method, params = {}, sessionId) => new Promise((resolve) => { waiting.set(++next, resolve); ws.send(JSON.stringify({ id: next, method, params, sessionId })); });
    return { ws, send, events };
  };
  let agent = await cdpSocket();
  const pages = async () => (await agent.send("Target.getTargets")).targetInfos.filter(({ type }) => type === "page");
  out.pagesSeen = (await pages()).length;
  let session;
  const attach = async (targetId) => { session = (await agent.send("Target.attachToTarget", { targetId, flatten: true })).sessionId; };
  await attach((await pages())[0].targetId);
  const ask = async (expression) => (await agent.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, session)).result?.value;

  // 人那一头：最小的 VNC 客户端
  let stage = 0, frames = 0, bytes = 0;
  // SHOTS=目录 时把画面存下来，改工具条和弹框的样子时看
  const latest = {}, save = (name) => { if (process.env.SHOTS) for (const [part, data] of Object.entries(latest)) fs.writeFileSync(path.join(process.env.SHOTS, `${name}-${part}.jpg`), data); };
  const keep = (data) => { for (let at = 4, left = data.readUInt16BE(2); left > 0; left--) { const top = data.readUInt16BE(at + 2); at += 12; if (data[at] === 0x80) { at += 4; continue; } let size = 0, i = 0; for (; i < 3; i++) { const byte = data[at + 1 + i]; size |= (i === 2 ? byte : byte & 127) << (7 * i); if (i === 2 || !(byte & 128)) break; } at += 2 + i; latest[top ? "page" : "bar"] = Buffer.from(data.subarray(at, at + size)); at += size; } };
  const vnc = await open("/vnc/hob", function (data) { const vnc = this;
    if (stage === 0) vnc.send(Buffer.from("RFB 003.008\n"));
    else if (stage === 1 || stage === 2) vnc.send(Buffer.from([1]));
    else if (stage === 3) { out.size = `${data.readUInt16BE(0)}x${data.readUInt16BE(2)}`; vnc.send(Buffer.from([3, 0, 0, 0, 0, 0, 5, 0, 3, 32])); }
    else if (data[0] === 3) out.copied = zlib.inflateSync(data.subarray(12)).subarray(4, -1).toString();
    else { if (process.env.SHOTS) keep(data); frames++; bytes += data.length; vnc.send(Buffer.from([3, 1, 0, 0, 0, 0, 5, 0, 3, 32])); }
    stage++;
  });
  const pointer = (mask, x, y) => { const data = Buffer.from([5, mask, 0, 0, 0, 0]); data.writeUInt16BE(x, 2); data.writeUInt16BE(y, 4); vnc.send(data); };
  const click = async (x, y) => { pointer(0, x, y); pointer(1, x, y); await sleep(40); pointer(0, x, y); await sleep(250); };
  const inPage = (x, y) => click(x, y + BAR);
  const key = (down, keysym) => { const data = Buffer.from([4, down, 0, 0, 0, 0, 0, 0]); data.writeUInt32BE(keysym, 4); vnc.send(data); };
  const tap = (...keys) => { for (const k of keys) key(1, k); for (const k of keys.reverse()) key(0, k); };
  const type = (text) => { for (const char of text) tap(char.charCodeAt(0)); };
  // 机器慢时画面要几秒才接通，没接通就点，后面全部落空
  if (!await until(() => frames, 20_000)) throw new Error("画面没有接通");
  await sleep(200);

  await click(900, 22); type(base); tap(0xff0d);
  out.addressBar = await until(async () => (await ask("document.title")) === "main");
  out.viewport = await ask("innerWidth+'x'+innerHeight");
  { const from = frames, sum = bytes; await sleep(2000); out.fps = Math.round((frames - from) / 2); out.mbPerSecond = Number(((bytes - sum) / 2e6).toFixed(2)); }
  // 网页处理按键慢的时候，粘贴也要接在打的字后面
  await ask("i.onkeydown=()=>{for(const t=Date.now();Date.now()-t<60;);}"); await inPage(100, 35); type("Hello, a@b.c"); await sleep(200);
  await api("POST", "/api/screens/hob/paste", { text: "你好" });
  out.typed = await until(async () => { const value = await ask("i.value"); return value?.endsWith("你好") && value; }); await ask("i.onkeydown=null");
  tap(0xffe3, 97); tap(0xffe3, 99); await until(() => out.copied, 2000); tap(0xff08); await sleep(200);
  out.cleared = (await ask("i.value")) === "";
  await inPage(60, 85); out.clicked = (await ask("window.n")) === 1;
  await inPage(70, 135); await sleep(400); save("select"); await inPage(60, 200); out.selected = await until(() => ask("window.sel"), 2000);
  if (!out.selected) { await inPage(60, 180); out.selected = await until(() => ask("window.sel"), 1500); }
  await ask("document.activeElement.blur()");
  await inPage(60, 315); out.geolocation = await until(() => ask("window.geo"), 3000);
  await inPage(40, 268); const downloads = path.join(home, "files", "hob", "downloads"); out.download = await until(() => { try { return fs.readdirSync(downloads).find((name) => name === "a.txt"); } catch { return undefined; } });
  fs.mkdirSync(path.join(home, "files", "hob", "inbox"), { recursive: true }); fs.writeFileSync(path.join(home, "files", "hob", "inbox", "photo.txt"), "x"); fs.rmSync(path.join(downloads, "a.txt"));
  await inPage(60, 362); await sleep(process.env.SHOTS ? 1200 : 500); save("file"); await click(440, BAR + 68); out.uploaded = await until(() => ask("window.picked"), 3000);
  await inPage(60, 225); await sleep(process.env.SHOTS ? 1200 : 400); save("dialog"); await click(850, BAR + 172); out.confirmed = await until(() => ask("window.answer"), 3000);
  pointer(16, 640, 600); pointer(0, 640, 600); await sleep(500); out.scrolled = (await ask("scrollY")) > 0; await ask("scrollTo(0,0)");
  await inPage(40, 178); out.newTab = await until(async () => (await pages()).length === 2);
  await attach((await pages()).find(({ title, url }) => title === "two" || url.endsWith("/two")).targetId);
  await click(20, 22); await sleep(200);
  Object.assign(out, JSON.parse(await ask(`JSON.stringify({webdriver:navigator.webdriver,headless:/Headless/.test(navigator.userAgent),brands:navigator.userAgentData?.brands.length,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,languages:navigator.languages.join(),pointer:matchMedia("(hover:hover) and (pointer:fine)").matches,webgl:(()=>{const g=document.createElement("canvas").getContext("webgl");return g?g.getParameter(g.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL):"none"})()})`)));
  // 在网页上登录：没登上不记，登上了才记（经 /cdp 开的网页，算助手在用）
  const signIn = async (password) => { await ask(`location.href="${base}login"`); await until(async () => (await ask("document.title")) === "login"); await sleep(300); await inPage(100, 35); type("ann"); await inPage(100, 85); type(password); await sleep(200); tap(0xff0d); };
  const logins = async () => (await api("POST", "/api/logins/take")).body.logins;
  await signIn("Wrong-1"); await sleep(4000); out.wrongLogin = (await logins()).length;
  await signIn("Right-1"); let saved = []; await until(async () => (saved = await logins()).length, 10_000);
  out.login = saved.map(({ screen, username, password, assistant }) => [screen, username, password, assistant].join(" ")).join("|");
  const shot = await api("GET", "/api/screens/hob/screenshot"); out.screenshot = Buffer.isBuffer(shot.body) && shot.body.subarray(1, 4).toString() === "PNG";
  out.input = (await api("POST", "/api/screens/hob/input", { actions: [{ type: "move", x: 799, y: 599 }, { type: "key", keys: "ctrl+a" }] })).status;
  agent.ws.close(); await sleep(200);
  out.reloaded = (await api("POST", "/api/screens/hob/browser/reload")).body.reloaded;
  vnc.close();

  // 共享登录：开第二块屏幕也是登录着的；独立登录的不是
  await api("POST", "/api/screens/hob/browser/sync");
  const cookies = async (id, options) => { await api("POST", `/api/screens/${id}/browser/start`, options); const other = await cdpSocket(id); const all = (await other.send("Storage.getCookies")).cookies.map(({ name }) => name); other.ws.close(); return all.includes("keep"); };
  out.shared = await cookies("second", {}); out.isolated = await cookies("third", { isolated: true });
  // 停了再开，登录还在
  await api("POST", "/api/screens/hob/stop"); await api("POST", "/api/screens/second/stop"); await api("POST", "/api/screens/third/stop");
  started = Date.now(); await api("POST", "/api/screens/hob/browser/start", {}); out.restartMs = Date.now() - started;
  agent = await cdpSocket(); out.kept = (await agent.send("Storage.getCookies")).cookies.some(({ name }) => name === "keep"); agent.ws.close();
  // Hob 被强行结束：通道一断，浏览器跟着关
  const portFile = path.join(home, "profiles", "hob", "DevToolsActivePort"), debug = fs.readFileSync(portFile, "utf8").split("\n")[0];
  const exited = new Promise((resolve) => service.once("exit", resolve));
  service.disconnect(); await exited;
  out.closed = await until(() => fetch(`http://127.0.0.1:${debug}/json/version`).then(() => false, () => true));
} catch (error) { out.error = String(error?.stack ?? error); out.log = log.slice(-1500); }
finally {
  if (service.exitCode === null) { service.disconnect?.(); await sleep(3000); service.kill(); }
  site.close();
  try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { out.left = home; }
}
console.log(JSON.stringify(out));
const expected = {
  mode: "browser", execStatus: 404, addressBar: true, typed: "Hello, a@b.c你好", copied: "Hello, a@b.c你好", clicked: true, selected: "CC", geolocation: "denied1",
  download: "a.txt", uploaded: "photo.txt", confirmed: true, scrolled: true, newTab: true, webdriver: false, headless: false, timezone: "Asia/Tokyo",
  wrongLogin: 0, login: "hob ann Right-1 true", screenshot: true, input: 200, reloaded: true, shared: true, isolated: false, kept: true, closed: true,
};
const wrong = Object.keys(expected).filter((key) => out[key] !== expected[key]);
if (out.error || wrong.length) console.error("不对：", out.error ?? wrong.join("、"));
process.exit(strict && (out.error || wrong.length) ? 1 : 0);
