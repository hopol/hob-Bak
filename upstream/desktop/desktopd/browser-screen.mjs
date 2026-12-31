// 浏览器模式（DESKTOP_MODE=browser）：不装 Docker 时，Hob 直接用这台电脑上的 Chrome / Edge，三个系统同一份代码。
// 没有 X 和窗口管理器：浏览器无窗口运行，画面用 CDP 截流，装进 VNC 的 Tight JPEG 图块，网页和 App 照旧当云桌面看。
// 标签和地址栏是另一个页面（工具条），拼在画面上方；网页弹框和选文件也画在这里，因为系统控件不会出现在截流里。
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import zlib from "node:zlib";
import { WebSocket } from "ws";

export const BAR = 44;
/** 弹框打开时工具条往下多占的高度，盖住网页最上面一截 */
const PANEL = 210;

export function browserModeArgs({ width, height, userAgent, platform = process.platform }) {
  return [
    "--headless=new",
    // 宽高是整个窗口的，连上以后再按网页区域校准
    `--window-size=${width},${height}`,
    ...(userAgent ? [`--user-agent=${userAgent}`] : []),
    // 看的那一页和工具条各在自己的窗口里，都要一直出画面
    "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
    "--mute-audio",
    // 不碰用户的钥匙串
    ...(platform === "darwin" ? ["--use-mock-keychain"] : platform === "linux" ? ["--password-store=basic"] : []),
  ];
}

/** 没有 X，也就没有 Xtigervnc 那些限制：Mac 和 Windows 用默认的显卡；Linux 走 EGL，没显卡时是 Mesa。 */
export function browserModeGpuArgs(platform = process.platform) {
  return platform === "linux" ? ["--use-angle=gl-egl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"] : [];
}

/**
 * 关掉浏览器自己的提示。镜像里用企业策略关，这里不行：策略对整台电脑生效，会把用户自己浏览器的密码保存也关掉。
 * 这些只写进 Hob 自己的浏览器资料。位置和通知默认拒绝：这里给出去的是用户的真实位置；助手要用时照旧经批准单独放行。
 */
export const QUIET_PREFERENCES = {
  credentials_enable_service: false,
  credentials_enable_autosignin: false,
  autofill: { profile_enabled: false, credit_card_enabled: false },
  translate: { enabled: false },
  signin: { allowed: false, allowed_on_next_startup: false },
  profile: { password_manager_leak_detection: false, default_content_setting_values: { geolocation: 2, notifications: 2 } },
  browser: { check_default_browser: false },
};

const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export function mergePreferences(into, from) {
  const out = { ...(plain(into) ? into : {}) };
  for (const [key, value] of Object.entries(from)) out[key] = plain(value) ? mergePreferences(out[key], value) : value;
  return out;
}

/** 上次 Hob 被强行结束时，浏览器可能还占着这份资料：照它留下的调试地址请它关掉。地址里有随机串，不会关错别人的。 */
export function closeLeftover(portFile, waitMs = 3000) {
  let lines;
  try { lines = fs.readFileSync(portFile, "utf8").split("\n"); } catch { return Promise.resolve(false); }
  if (!/^\d+$/.test(lines[0]?.trim() ?? "") || !lines[1]?.trim().startsWith("/devtools/browser/")) return Promise.resolve(false);
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${lines[0].trim()}${lines[1].trim()}`);
    let open = false;
    const timer = setTimeout(() => { ws.terminate(); resolve(open); }, waitMs);
    ws.on("open", () => { open = true; ws.send(JSON.stringify({ id: 1, method: "Browser.close" })); });
    ws.on("error", () => {});
    // 连接先断，进程还要一会儿才退干净
    ws.on("close", () => { clearTimeout(timer); setTimeout(resolve, open ? 1000 : 0, open); });
  });
}

const TEXT = {
  zh: { back: "后退", forward: "前进", reload: "刷新", add: "新标签页", close: "关闭标签页", address: "输入网址或搜索", blank: "新标签页", ok: "确定", cancel: "取消", leave: "离开此页面？未保存的内容会丢失。", pick: "选择要上传的文件", none: "没有可选的文件。请先在右侧「文件」中上传，再重新点击网页上的选择文件按钮。" },
  en: { back: "Back", forward: "Forward", reload: "Reload", add: "New tab", close: "Close tab", address: "Enter an address or search", blank: "New tab", ok: "OK", cancel: "Cancel", leave: "Leave this page? Unsaved changes will be lost.", pick: "Choose a file to upload", none: "No files available. Upload one under Files on the right, then click the file button on the page again." },
};

const icon = (d) => `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
function barHtml(text) {
  return `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0}body{font:13px/1.4 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif;background:#eceef1;color:#30343a;height:100vh;overflow:hidden}
#bar{height:${BAR}px;display:flex;align-items:center;gap:6px;padding:0 10px}button{border:0;background:none;font:inherit;color:inherit;border-radius:8px}#bar>button{width:28px;height:28px;display:grid;place-items:center;flex:none}
#bar>button:hover,#tabs div:hover{background:#dfe2e6}#tabs{display:flex;gap:4px;max-width:58%;min-width:0}#tabs div{display:flex;align-items:center;gap:4px;height:30px;padding:0 4px 0 10px;border-radius:9px;min-width:44px;max-width:180px;flex:0 1 auto}#tabs .on{background:#fff}
#tabs span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}#tabs button{width:20px;height:20px;display:grid;place-items:center;flex:none}#tabs svg{width:12px;height:12px}input{flex:1;min-width:120px;height:30px;border:0;border-radius:15px;padding:0 14px;background:#fff;font:inherit;color:inherit;outline:0}
#panel{display:none;height:${PANEL}px;padding:4px 14px 14px}#panel>div{max-width:520px;height:100%;margin:0 auto;background:#fff;border-radius:14px;padding:16px 18px;display:flex;flex-direction:column;gap:10px}#msg{flex:1;overflow:auto;white-space:pre-wrap;word-break:break-word}#panel input{flex:none;background:#eceef1}
#files{display:flex;flex-direction:column;gap:2px;max-height:130px;overflow:auto}#files:empty{display:none}#files button{text-align:left;padding:6px 10px}#files button:hover{background:#eceef1}#act{display:flex;justify-content:flex-end;gap:8px}#act button{height:32px;padding:0 16px;background:#eceef1}#act #ok{background:#1d1f23;color:#fff}</style>
<div id="bar"><button id="back" title="${text.back}">${icon("M15 5l-7 7 7 7")}</button><button id="forward" title="${text.forward}">${icon("M9 5l7 7-7 7")}</button><button id="reload" title="${text.reload}">${icon("M20 12a8 8 0 1 1-2.5-5.8M20 4v4h-4")}</button><div id="tabs"></div><button id="add" title="${text.add}">${icon("M12 5v14M5 12h14")}</button><input id="url" placeholder="${text.address}" spellcheck="false"></div>
<div id="panel"><div><div id="msg"></div><div id="files"></div><input id="val"><div id="act"><button id="no">${text.cancel}</button><button id="ok">${text.ok}</button></div></div></div>
<script>const $=(i)=>document.getElementById(i),say=(...a)=>hobBar(JSON.stringify(a));for(const i of ["back","forward","reload","add"])$(i).onclick=()=>say(i);
$("url").onkeydown=(e)=>{if(e.key==="Enter"){say("go",$("url").value);$("url").blur()}};$("url").onfocus=()=>$("url").select();$("ok").onclick=()=>say("answer",true,$("val").value);$("no").onclick=()=>say("answer",false);$("val").onkeydown=(e)=>{if(e.key==="Enter")$("ok").click()};
function draw(s){$("tabs").replaceChildren(...s.tabs.map((t)=>{const d=document.createElement("div"),n=document.createElement("span"),x=document.createElement("button");d.className=t.on?"on":"";n.textContent=t.title;d.title=t.title;x.innerHTML='${icon("M6 6l12 12M18 6L6 18")}';x.title=${JSON.stringify(text.close)};x.onclick=(e)=>{e.stopPropagation();say("close",t.id)};d.onclick=()=>say("tab",t.id);d.append(n,x);return d}));
if(document.activeElement!==$("url"))$("url").value=(s.tabs.find((t)=>t.on)||{}).url||"";const p=s.panel;$("panel").style.display=p?"block":"none";if(!p||$("panel").dataset.id===String(p.id))return;$("panel").dataset.id=p.id;$("msg").textContent=p.text;$("val").style.display=p.input===undefined?"none":"";$("val").value=p.input??"";$("no").style.display=p.single?"none":"";$("ok").style.display=p.files&&p.files.length?"none":"";
$("msg").style.flex=p.files&&p.files.length?"none":"";$("files").style.flex=p.files&&p.files.length?"1":"";$("files").replaceChildren(...(p.files||[]).map((f)=>{const b=document.createElement("button");b.textContent=f;b.onclick=()=>say("file",f);return b}))}</script>`;
}

// 下拉框展开的菜单是系统控件，不在画面里：点到时让它改由网页自己画。放在隔离环境里，网页察觉不到。
const SELECT_IN_PAGE = `document.addEventListener("pointerdown",(e)=>{const s=e.target;if(!(s instanceof HTMLSelectElement)||s.multiple||s.size>1||s.hasAttribute("data-hob-pick"))return;
try{const c=new CSSStyleSheet();c.replaceSync("select[data-hob-pick],select[data-hob-pick]::picker(select){appearance:base-select}");s.getRootNode().adoptedStyleSheets.push(c);s.setAttribute("data-hob-pick","");
s.addEventListener("blur",()=>{s.removeAttribute("data-hob-pick");const r=s.getRootNode();r.adoptedStyleSheets=r.adoptedStyleSheets.filter((x)=>x!==c)},{once:true})}catch{}},true)`;

const COPY_TEXT = `(()=>{const a=document.activeElement;if(a&&typeof a.selectionStart==="number"&&a.type!=="password")return a.value.slice(a.selectionStart,a.selectionEnd);return String(getSelection())})()`;

const NAMED_KEYS = {
  0xff08: ["Backspace", 8], 0xff09: ["Tab", 9], 0xff0d: ["Enter", 13, "\r"], 0xff8d: ["Enter", 13, "\r"], 0xff1b: ["Escape", 27], 0xff50: ["Home", 36], 0xff51: ["ArrowLeft", 37], 0xff52: ["ArrowUp", 38],
  0xff53: ["ArrowRight", 39], 0xff54: ["ArrowDown", 40], 0xff55: ["PageUp", 33], 0xff56: ["PageDown", 34], 0xff57: ["End", 35], 0xff63: ["Insert", 45], 0xffff: ["Delete", 46],
  0xffe1: ["Shift", 16], 0xffe2: ["Shift", 16], 0xffe3: ["Control", 17], 0xffe4: ["Control", 17], 0xffe5: ["CapsLock", 20], 0xffe7: ["Meta", 91], 0xffe8: ["Meta", 91], 0xffe9: ["Alt", 18], 0xffea: ["Alt", 18], 0xffeb: ["Meta", 91], 0xffec: ["Meta", 91],
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [0xffbe + i, [`F${i + 1}`, 112 + i]])),
};
/** xdotool 的键名（desktop_action 用的写法） */
const XDO_KEYS = { return: 0xff0d, enter: 0xff0d, tab: 0xff09, escape: 0xff1b, esc: 0xff1b, backspace: 0xff08, delete: 0xffff, home: 0xff50, end: 0xff57, left: 0xff51, up: 0xff52, right: 0xff53, down: 0xff54, page_up: 0xff55, prior: 0xff55, page_down: 0xff56, next: 0xff56, insert: 0xff63, space: 0x20, ctrl: 0xffe3, control: 0xffe3, alt: 0xffe9, shift: 0xffe1, super: 0xffeb, meta: 0xffeb, cmd: 0xffeb };
// 标点的键码不是它的字符码：「.」的字符码 46 正好是 Delete
const PUNCTUATION = new Map([[";:", 186], ["=+", 187], [",<", 188], ["-_", 189], [".>", 190], ["/?", 191], ["`~", 192], ["[{", 219], ["\\|", 220], ["]}", 221], ["'\"", 222], ["!", 49], ["@", 50], ["#", 51], ["$", 52], ["%", 53], ["^", 54], ["&", 55], ["*", 56], ["(", 57], [")", 48]].flatMap(([chars, code]) => [...chars].map((char) => [char, code])));
export function keyOf(keysym) {
  const named = NAMED_KEYS[keysym];
  if (named) return named;
  // 小键盘的数字和符号
  const char = keysym >= 0xffaa && keysym <= 0xffb9 ? String.fromCharCode(keysym - 0xff80) : keysym >= 0x1000000 ? String.fromCodePoint(keysym - 0x1000000) : String.fromCharCode(keysym);
  return [char, /^[a-z0-9 ]$/i.test(char) ? char.toUpperCase().charCodeAt(0) : PUNCTUATION.get(char) ?? 0, char];
}
const EDIT = { a: "selectAll", c: "copy", x: "cut", v: "paste", z: "undo", y: "redo" };

export function jpegSize(data) {
  for (let i = 2; i + 9 < data.length;) {
    if (data[i] !== 0xff) { i++; continue; }
    const marker = data[i + 1];
    if (marker >= 0xc0 && marker <= 0xc3) return { height: data.readUInt16BE(i + 5), width: data.readUInt16BE(i + 7) };
    i += 2 + data.readUInt16BE(i + 2);
  }
  return undefined;
}

/** 地址栏里的内容：像网址就打开，否则拿去搜索 */
export function addressOf(text, search = "https://www.bing.com/search?q=") {
  const value = text.trim();
  if (/^(https?|about|data|file|view-source|chrome|edge):/i.test(value)) return value;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[\da-f:]+\])(:\d+)?(\/|$)/i.test(value)) return `http://${value}`;
  return /^\S+\.[^\s.]{2,}(:\d+)?([/?#]\S*)?$/.test(value) ? `https://${value}` : `${search}${encodeURIComponent(value)}`;
}

export class Cdp {
  constructor(ws, onEvent) {
    this.ws = ws; this.next = 0; this.waiting = new Map();
    ws.on("message", (data) => {
      const message = JSON.parse(data);
      if (!message.id) return onEvent(message);
      const wait = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if (message.error) wait?.reject(new Error(message.error.message)); else wait?.resolve(message.result);
    });
    const end = () => { for (const { reject } of this.waiting.values()) reject(new Error("浏览器已关闭")); this.waiting.clear(); };
    ws.on("close", end); ws.on("error", end);
  }
  send(method, params = {}, sessionId) {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("浏览器已关闭"));
    const id = ++this.next;
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
  }
}
const quiet = () => {};

/** 一块屏幕：一个浏览器的画面、输入和工具条。画面只在有人看的时候截。 */
export class BrowserView {
  static async open(url, options) {
    const view = new BrowserView(options);
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
    await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    view.cdp = new Cdp(ws, (message) => view.event(message));
    try { await view.start(); } catch (error) { ws.terminate(); throw error; }
    return view;
  }

  constructor({ width, height, lang = "zh-CN", timezone, filesDir }) {
    Object.assign(this, { width, height, lang, timezone, filesDir, text: TEXT[lang.toLowerCase().startsWith("zh") ? "zh" : "en"] });
    this.tabs = new Map(); this.viewers = new Set(); this.frames = {}; this.modifiers = 0; this.buttons = 0; this.click = {}; this.panels = 0;
  }

  get page() { return this.tabs.get(this.active)?.session; }
  get barHeight() { return BAR + (this.panel ? PANEL : 0); }

  async start() {
    const { cdp } = this;
    // 工具条要在自己的窗口里：和网页同一个窗口就成了后台标签，不出画面
    this.barTarget = (await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true })).targetId;
    this.bar = (await cdp.send("Target.attachToTarget", { targetId: this.barTarget, flatten: true })).sessionId;
    await cdp.send("Runtime.enable", {}, this.bar);
    await cdp.send("Runtime.addBinding", { name: "hobBar" }, this.bar);
    await cdp.send("Page.enable", {}, this.bar);
    const { frameTree } = await cdp.send("Page.getFrameTree", {}, this.bar);
    await cdp.send("Page.setDocumentContent", { frameId: frameTree.frame.id, html: barHtml(this.text) }, this.bar);
    await this.sizeBar();
    await cdp.send("Target.setDiscoverTargets", { discover: true, filter: [{ type: "page" }] });
    for (let i = 0; i < 100 && !this.active; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  }

  /** 开着的网页，正在看的排最后：下次照这个顺序打开，最后打开的显示在前面 */
  openUrls() {
    return [...this.tabs.values()].sort((a, b) => (a.id === this.active) - (b.id === this.active)).map(({ url }) => url).filter((url) => /^https?:/.test(url)).slice(-10);
  }

  sizeBar() { return this.cdp.send("Emulation.setDeviceMetricsOverride", { width: this.width, height: this.barHeight, deviceScaleFactor: 1, mobile: false }, this.bar); }

  async adopt({ targetId, title, url }) {
    if (targetId === this.barTarget || this.tabs.has(targetId)) return;
    const tab = { id: targetId, title, url };
    this.tabs.set(targetId, tab);
    const { sessionId } = await this.cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const send = (method, params) => this.cdp.send(method, params, sessionId);
    await send("Page.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", { source: SELECT_IN_PAGE, worldName: "hob", runImmediately: true }).catch(quiet);
    if (this.timezone) await send("Emulation.setTimezoneOverride", { timezoneId: this.timezone }).catch(quiet);
    try {
      const { windowId } = await this.cdp.send("Browser.getWindowForTarget", { targetId });
      const { result } = await send("Runtime.evaluate", { expression: "[outerWidth-innerWidth,outerHeight-innerHeight]", returnByValue: true });
      await this.cdp.send("Browser.setWindowBounds", { windowId, bounds: { width: this.width + result.value[0], height: this.height - BAR + result.value[1] } });
    } catch { /* 尺寸不准只影响留白 */ }
    if (!this.tabs.has(targetId)) return;
    tab.session = sessionId;
    if (this.manual) await send("Page.setInterceptFileChooserDialog", { enabled: true }).catch(quiet);
    await this.show(targetId);
  }

  async show(id) {
    const tab = this.tabs.get(id);
    if (!tab?.session) return;
    const old = this.page;
    if (this.active !== id) { this.active = id; this.frames.page = undefined; this.focus = undefined; if (old) this.cdp.send("Page.stopScreencast", {}, old).catch(quiet); }
    await this.cdp.send("Page.bringToFront", {}, tab.session).catch(quiet);
    this.cast();
    this.draw();
  }

  /** 有人看才截画面；换了页、换了人都调一次，结果只看现在该不该截 */
  cast() {
    const on = this.viewers.size > 0;
    const run = (session, params) => session && this.cdp.send(on ? "Page.startScreencast" : "Page.stopScreencast", on ? params : {}, session).catch(quiet);
    run(this.bar, { format: "jpeg", quality: 85 });
    run(this.page, { format: "jpeg", quality: 75, maxWidth: this.width, maxHeight: this.height - BAR });
  }

  /** 网页改标题时浏览器不发通知，有人看着就自己问 */
  async refreshTitles() {
    const { targetInfos } = await this.cdp.send("Target.getTargets");
    let changed = false;
    for (const { targetId, title, url } of targetInfos) {
      const tab = this.tabs.get(targetId);
      if (tab && (tab.title !== title || tab.url !== url)) { Object.assign(tab, { title, url }); changed = true; }
    }
    if (changed) this.draw();
  }

  draw() {
    const tabs = [...this.tabs.values()].map(({ id, title, url }) => ({ id, title: title && title !== "about:blank" ? title : url && url !== "about:blank" ? url : this.text.blank, url: url === "about:blank" ? "" : url, on: id === this.active }));
    const { panel } = this;
    this.cdp.send("Runtime.evaluate", { expression: `draw(${JSON.stringify({ tabs, ...(panel ? { panel: { id: panel.id, text: panel.text, input: panel.input, single: panel.single, files: panel.files } } : {}) })})` }, this.bar).catch(quiet);
  }

  setPanel(panel) {
    this.panel = panel && { ...panel, id: ++this.panels };
    this.focus = this.panel ? this.bar : undefined;
    this.draw();
    // 截流的大小是开始那一刻定的，高度变了要重新开始
    this.sizeBar().then(() => this.cast()).catch(quiet);
  }

  async onBar([action, value, extra]) {
    const { cdp, page, panel } = this;
    if (action === "answer") {
      if (panel?.dialog) await cdp.send("Page.handleJavaScriptDialog", { accept: value, ...(panel.input !== undefined && value ? { promptText: extra } : {}) }, panel.dialog);
      this.setPanel();
    } else if (action === "file") {
      const file = path.basename(value);
      if (panel?.node) await cdp.send("DOM.setFileInputFiles", { files: [path.join(this.filesDir, panel.dirs[file])], backendNodeId: panel.node }, panel.session);
      this.setPanel();
    } else if (action === "tab") await this.show(value);
    else if (action === "close") await cdp.send("Target.closeTarget", { targetId: value });
    else if (action === "add") await cdp.send("Target.createTarget", { url: "about:blank" });
    else if (action === "reload") await cdp.send("Page.reload", {}, page);
    else if (action === "go") { this.focus = undefined; if (value.trim()) await cdp.send("Page.navigate", { url: addressOf(value) }, page); }
    else if (action === "back" || action === "forward") {
      const { currentIndex, entries } = await cdp.send("Page.getNavigationHistory", {}, page);
      const entry = entries[currentIndex + (action === "back" ? -1 : 1)];
      if (entry) await cdp.send("Page.navigateToHistoryEntry", { entryId: entry.id }, page);
    }
  }

  /** 收件箱和下载目录里的文件：网页要选文件时给用户挑 */
  uploads() {
    const found = [];
    for (const dir of ["inbox", "downloads"]) {
      try { for (const item of fs.readdirSync(path.join(this.filesDir, dir), { withFileTypes: true })) if (item.isFile()) found.push({ name: item.name, at: path.join(dir, item.name), time: fs.statSync(path.join(this.filesDir, dir, item.name)).mtimeMs }); } catch { /* 还没有这个目录 */ }
    }
    return Object.fromEntries(found.sort((a, b) => b.time - a.time).slice(0, 30).map(({ name, at }) => [name, at]));
  }

  event({ method, params, sessionId }) {
    if (this.closed) return;
    if (method === "Page.screencastFrame") {
      this.cdp.send("Page.screencastFrameAck", { sessionId: params.sessionId }, sessionId).catch(quiet);
      const kind = sessionId === this.bar ? "bar" : sessionId === this.page ? "page" : undefined;
      if (!kind) return;
      const data = Buffer.from(params.data, "base64"), size = jpegSize(data);
      // 刚变高变矮时会来一帧缩小的旧画面
      if (!size || (kind === "bar" && (size.width !== this.width || size.height !== this.barHeight))) return;
      this.frames[kind] = { data, ...size, n: (this.count = (this.count ?? 0) + 1), scale: (params.metadata.deviceWidth || size.width) / size.width };
      for (const viewer of this.viewers) viewer.push();
    } else if (method === "Target.targetCreated") this.adopt(params.targetInfo).catch(quiet);
    else if (method === "Target.targetInfoChanged") {
      const tab = this.tabs.get(params.targetInfo.targetId);
      if (tab) { tab.title = params.targetInfo.title; tab.url = params.targetInfo.url; this.draw(); }
    } else if (method === "Target.targetDestroyed") {
      const gone = this.tabs.get(params.targetId);
      if (!gone) return;
      this.tabs.delete(params.targetId);
      if (this.panel && this.panel.session === gone.session) this.setPanel();
      if (this.active !== params.targetId) return this.draw();
      this.active = undefined;
      const next = [...this.tabs.keys()].pop();
      if (next) void this.show(next);
      // 最后一个标签关了就补一个：一个都没有，浏览器会退出
      else this.cdp.send("Target.createTarget", { url: "about:blank" }).catch(quiet);
    } else if (method === "Runtime.bindingCalled" && sessionId === this.bar) this.onBar(JSON.parse(params.payload)).catch(() => this.setPanel());
    else if (method === "Page.javascriptDialogOpening") {
      this.setPanel({ session: sessionId, dialog: sessionId, text: params.type === "beforeunload" ? this.text.leave : params.message, single: params.type === "alert", ...(params.type === "prompt" ? { input: params.defaultPrompt ?? "" } : {}) });
    } else if (method === "Page.javascriptDialogClosed") { if (this.panel?.dialog === sessionId) this.setPanel(); }
    else if (method === "Page.fileChooserOpened") {
      const dirs = this.uploads(), files = Object.keys(dirs);
      this.setPanel({ session: sessionId, node: params.backendNodeId, dirs, files, single: !files.length, text: files.length ? this.text.pick : this.text.none });
    }
  }

  // ---------- 输入 ----------
  /** 选文件的窗口只在人操作时由这里接管；助手连着浏览器时，上传由它自己的命令处理 */
  byHand(on) {
    if (this.manual === on) return;
    this.manual = on;
    for (const { session } of this.tabs.values()) if (session) this.cdp.send("Page.setInterceptFileChooserDialog", { enabled: on }, session).catch(quiet);
  }

  pointer(mask, x, y) {
    const onBar = y < this.barHeight, session = onBar ? this.bar : this.page;
    if (!session) return;
    const scale = onBar ? 1 : this.frames.page?.scale ?? 1;
    const at = { x: x * scale, y: (onBar ? y : y - BAR) * scale, modifiers: this.modifiers };
    const send = (event) => this.cdp.send("Input.dispatchMouseEvent", { ...at, ...event }, session).catch(quiet);
    const names = [["left", 1], ["middle", 4], ["right", 2]];
    const buttons = names.reduce((sum, [, bit], i) => sum | (mask & (1 << i) ? bit : 0), 0);
    send({ type: "mouseMoved", button: "none", buttons });
    names.forEach(([button], i) => {
      if (!((mask ^ this.buttons) & (1 << i))) return;
      const down = Boolean(mask & (1 << i));
      if (down) {
        const last = this.click, now = Date.now();
        this.click = { x, y, time: now, count: last.time && now - last.time < 450 && Math.abs(last.x - x) + Math.abs(last.y - y) < 6 ? (last.count % 3) + 1 : 1 };
        this.focus = session;
        this.byHand(true);
      }
      send({ type: down ? "mousePressed" : "mouseReleased", button, buttons, clickCount: this.click.count ?? 1 });
    });
    for (const [bit, deltaX, deltaY] of [[8, 0, -100], [16, 0, 100], [32, -100, 0], [64, 100, 0]]) if (mask & bit && !(this.buttons & bit)) send({ type: "mouseWheel", deltaX, deltaY });
    this.buttons = mask;
  }

  async key(down, keysym) {
    const [key, code, text] = keyOf(keysym), session = this.focus ?? this.page;
    if (!session) return;
    const bit = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }[key];
    if (bit) this.modifiers = down ? this.modifiers | bit : this.modifiers & ~bit;
    const combo = this.modifiers & 6, edit = combo && down ? EDIT[key.toLowerCase()] : undefined;
    // 复制要赶在剪切把字删掉之前读
    if (edit === "copy" || edit === "cut") await this.copy(session);
    // 按键弹出对话框的，要等框关掉才有回音：最多等一秒，不然后面的字打不进框里
    await Promise.race([sleep(1000), this.cdp.send("Input.dispatchKeyEvent", {
      type: down ? (text && !combo ? "keyDown" : "rawKeyDown") : "keyUp", key, windowsVirtualKeyCode: code, modifiers: this.modifiers,
      ...(down && text && !combo ? { text } : {}), ...(edit ? { commands: [edit] } : {}),
    }, session).catch(quiet)]);
  }

  /** 屏幕里复制的字送回正在看的人那边 */
  async copy(session) {
    const { result } = await this.cdp.send("Runtime.evaluate", { expression: COPY_TEXT, returnByValue: true }, session).catch(() => ({ result: {} }));
    if (result.value) for (const viewer of this.viewers) viewer.clipboard(result.value);
  }

  /** 和看画面的人打的字排同一个队：不排的话，网页处理得慢时会插进还没打完的字里 */
  paste(text) {
    const done = (this.keys ?? Promise.resolve()).then(() => this.cdp.send("Input.insertText", { text }, this.focus ?? this.page));
    this.keys = done.catch(quiet);
    return done;
  }

  /** desktopd 的 actions（桌面坐标，和 VNC 一样） */
  async act(action) {
    const press = (mask, { x, y }) => { this.pointer(0, x, y); this.pointer(mask, x, y); this.pointer(0, x, y); };
    if (action.type === "move") this.pointer(0, action.x, action.y);
    else if (action.type === "click") for (let i = 0; i < (action.count ?? 1); i++) press({ left: 1, middle: 2, right: 4 }[action.button ?? "left"], action);
    else if (action.type === "drag") { const { from, to } = action; this.pointer(0, from.x, from.y); this.pointer(1, from.x, from.y); this.pointer(1, (from.x + to.x) / 2, (from.y + to.y) / 2); this.pointer(1, to.x, to.y); this.pointer(0, to.x, to.y); }
    else if (action.type === "scroll") { for (const [amount, plus, minus] of [[action.dy ?? 0, 16, 8], [action.dx ?? 0, 64, 32]]) for (let i = 0; i < Math.abs(amount); i++) press(amount > 0 ? plus : minus, action); }
    else if (action.type === "type" || action.type === "paste") await this.paste(action.text);
    else if (action.type === "key") {
      const syms = action.keys.split("+").map((name) => XDO_KEYS[name.toLowerCase()] ?? (/^f([1-9]|1[0-2])$/i.test(name) ? 0xffbd + Number(name.slice(1)) : name.length === 1 ? name.charCodeAt(0) : undefined));
      if (syms.includes(undefined)) throw new Error(`不认识的按键：${action.keys}`);
      for (const sym of syms) await this.key(true, sym);
      for (const sym of syms.reverse()) await this.key(false, sym);
    }
  }

  async screenshot() {
    if (!this.page) throw new Error("没有打开的网页");
    return Buffer.from((await this.cdp.send("Page.captureScreenshot", { format: "png" }, this.page)).data, "base64");
  }
  async reload() { await this.cdp.send("Page.reload", {}, this.page); }
  close() { this.closed = true; clearInterval(this.titles); this.cdp.ws.terminate(); for (const viewer of [...this.viewers]) viewer.end(); }

  // ---------- 助手的调试连接 ----------
  /** 工具条不让助手看见；助手切到哪个标签，画面跟到哪个。返回 undefined 表示这条不转。 */
  relay() {
    const targets = new Map(), bar = Buffer.from(this.barTarget);
    this.byHand(false);
    return {
      fromClient: (data) => {
        if (!data.includes("Page.bringToFront") && !data.includes("Target.activateTarget")) return data;
        const { method, params, sessionId } = JSON.parse(data);
        const id = method === "Target.activateTarget" ? params.targetId : method === "Page.bringToFront" ? targets.get(sessionId) : undefined;
        if (id) void this.show(id);
        return data;
      },
      fromBrowser: (data) => {
        const mine = data.includes(bar);
        if (!mine && !data.includes("Target.attachedToTarget")) return data;
        const message = JSON.parse(data);
        if (message.method === "Target.attachedToTarget" && !mine) targets.set(message.params.sessionId, message.params.targetInfo.targetId);
        if (!mine) return data;
        if (message.method?.startsWith("Target.")) return undefined;
        if (!Array.isArray(message.result?.targetInfos)) return data;
        message.result.targetInfos = message.result.targetInfos.filter(({ targetId }) => targetId !== this.barTarget);
        return Buffer.from(JSON.stringify(message));
      },
    };
  }

  // ---------- VNC ----------
  /** 只用 Tight 的整块 JPEG 和纯色填充：网页（noVNC）和 App 都认。 */
  serveVnc(ws) {
    const { width, height } = this;
    let buffer = Buffer.alloc(0), stage = 0, wanted = false, continuous = false, sent = {};
    const send = (data) => { if (ws.readyState === WebSocket.OPEN) ws.send(data, { binary: true }); };
    const viewer = {
      push: (whole = false) => {
        if (whole) sent = {};
        // 对面收得慢就跳帧，不攒着
        if (stage < 3 || !(wanted || continuous) || ws.bufferedAmount > 2 * 1024 * 1024) return;
        const { bar, page } = this.frames, rects = [];
        // 弹框收起来，被它盖住的那截网页要重画
        if (sent.barHeight !== undefined && sent.barHeight !== this.barHeight) sent.page = undefined;
        sent.barHeight = this.barHeight;
        if (!sent.filled) { sent.filled = true; rects.push(rect(0, 0, width, height, GREY)); }
        if (page && sent.page !== page.n && page.width <= width && page.height <= height - BAR) {
          // 网页换了尺寸（助手模拟手机），先盖掉原来的边
          if (sent.size && sent.size !== `${page.width}x${page.height}`) rects.push(rect(0, BAR, width, height - BAR, GREY));
          Object.assign(sent, { page: page.n, size: `${page.width}x${page.height}`, bar: this.panel ? undefined : sent.bar });
          rects.push(rect(0, BAR, page.width, page.height, jpeg(page.data)));
        }
        if (bar && sent.bar !== bar.n && bar.height <= this.barHeight) { sent.bar = bar.n; rects.push(rect(0, 0, bar.width, bar.height, jpeg(bar.data))); }
        if (!rects.length) return;
        wanted = false;
        const head = Buffer.alloc(4);
        head.writeUInt16BE(rects.length, 2);
        send(Buffer.concat([head, ...rects]));
      },
      clipboard: (text) => {
        const body = Buffer.from(`${text}\0`), size = Buffer.alloc(4), head = Buffer.alloc(12);
        size.writeUInt32BE(body.length);
        const packed = zlib.deflateSync(Buffer.concat([size, body]));
        head[0] = 3; head.writeInt32BE(-(packed.length + 4), 4); head.writeUInt32BE((1 << 28 | 1) >>> 0, 8);
        send(Buffer.concat([head, packed]));
      },
      end: () => ws.close(),
    };
    this.viewers.add(viewer);
    this.cast();
    this.titles ??= setInterval(() => { this.refreshTitles().catch(quiet); }, 1000);
    ws.on("close", () => { this.viewers.delete(viewer); if (!this.viewers.size) { clearInterval(this.titles); this.titles = undefined; } if (!this.viewers.size && !this.closed) this.cast(); });
    send(Buffer.from("RFB 003.008\n"));
    ws.on("message", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        let used;
        if (stage === 0) { used = 12; if (buffer.length < used) return; send(Buffer.from([1, 1])); }
        else if (stage === 1) { used = 1; if (buffer.length < used) return; send(Buffer.alloc(4)); }
        else if (stage === 2) {
          used = 1; if (buffer.length < used) return;
          const name = Buffer.from("Hob"), init = Buffer.alloc(24);
          init.writeUInt16BE(width, 0); init.writeUInt16BE(height, 2); init.set([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0], 4); init.writeUInt32BE(name.length, 20);
          send(Buffer.concat([init, name]));
        } else {
          used = messageLength(buffer);
          if (used === undefined) return;
          if (!used || used > 1024 * 1024) { ws.close(1002, "不支持的 VNC 消息"); return; }
          if (buffer.length < used) return;
          if (buffer[0] === 3) { wanted = true; viewer.push(!buffer[1]); }
          else if (buffer[0] === 4) this.keys = (this.keys ?? Promise.resolve()).then(this.key.bind(this, Boolean(buffer[1]), buffer.readUInt32BE(4))).catch(quiet);
          else if (buffer[0] === 5) {
            const at = [buffer[1], buffer.readUInt16BE(2), buffer.readUInt16BE(4)];
            // 点网页也排在打的字后面，不然没打完的字会落到新点的框里。工具条不排：网页弹了框，按键要等框关掉才有回音
            if (at[2] < this.barHeight) this.pointer(...at); else this.keys = (this.keys ?? Promise.resolve()).then(() => this.pointer(...at)).catch(quiet);
          }
          else if (buffer[0] === 150) { continuous = Boolean(buffer[1]); viewer.push(); }
        }
        if (stage < 3) stage++;
        buffer = buffer.subarray(used);
      }
    });
  }
}

const GREY = Buffer.from([0x80, 0xec, 0xee, 0xf1]);
function rect(x, y, width, height, body) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(x, 0); head.writeUInt16BE(y, 2); head.writeUInt16BE(width, 4); head.writeUInt16BE(height, 6); head.writeInt32BE(7, 8);
  return Buffer.concat([head, body]);
}
function jpeg(data) {
  const n = data.length;
  const length = n < 128 ? [n] : n < 16384 ? [(n & 127) | 128, n >> 7] : [(n & 127) | 128, ((n >> 7) & 127) | 128, n >> 14];
  return Buffer.concat([Buffer.from([0x90, ...length]), data]);
}
/** 客户端消息多长：undefined 是还没收全，0 是不认识 */
function messageLength(buffer) {
  if (!buffer.length) return undefined;
  const type = buffer[0], fixed = { 0: 20, 3: 10, 4: 8, 5: 6, 150: 10 }[type];
  if (fixed) return fixed;
  if (type === 2) return buffer.length < 4 ? undefined : 4 + 4 * buffer.readUInt16BE(2);
  if (type === 6) return buffer.length < 8 ? undefined : 8 + Math.abs(buffer.readInt32BE(4));
  if (type === 248) return buffer.length < 9 ? undefined : 9 + buffer[8];
  return 0;
}
