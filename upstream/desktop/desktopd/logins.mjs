// 看着浏览器里的登录：有人在网页上输了密码并且登录成功，就告诉 Hob，由它问用户要不要存进密码库。
// 一直开着，不管是谁打开的网页、有没有登录卡。不打开 Runtime 调试域：网站能察觉，真人验证会因此过不去。
import fs from "node:fs";
import crypto from "node:crypto";
import { WebSocket } from "ws";
import { Cdp } from "./browser-screen.mjs";

const SOURCE = fs.readFileSync(new URL("./login-page.mjs", import.meta.url), "utf8");
const quiet = () => {};
/** 提交以后最多等这么久。中间可能要过真人验证、填手机收到的码 */
const WAIT = 10 * 60_000;
const web = (url) => /^https?:/i.test(url ?? "");

/**
 * 看各个框架现在的样子，判断登录的结果：`yes` 登上了，`no` 没登上，`wait` 再看看。
 * 和浏览器自带的密码管理器一样，看密码框还在不在：换了页面或者收起来了就是登上了，还在就是没过。
 */
export function judge(frames, tab, now = Date.now()) {
  const { login } = tab, main = frames[0];
  // 登上以后马上要求改密码的，页面上是两三个密码框，不是刚才那一个
  const secret = frames.some((frame) => frame.secret && !(login.fields === 1 && frame.secret > 1));
  if (now - login.at > WAIT) return "no";
  if (!main || !main.ready || secret) {
    login.clear = 0;
    if (secret && now - login.at > 5000) login.stayed = true;
    return "wait";
  }
  if (main.status >= 400 && main.status !== 404) login.refused = true; else delete login.refused;
  if (main.failed) return "no";
  // 等验证码、出错页、中途的真人验证页
  if (frames.some((frame) => frame.code) || login.refused) { login.clear = 0; return "wait"; }
  // 退回了填账号那一页
  if (tab.username?.path === main.path && frames.some((frame) => frame.id)) return "no";
  // 停在登录页好一会儿才离开的，可能是放弃了：只认网页自己跳走的，不认点链接、改地址栏
  if (login.stayed && login.left && !/^(?:form|script|http|meta)/.test(login.left)) return "no";
  login.clear ||= now;
  // 没换页面的多等一会儿：有的网站提交时先把表单换成转圈，没过再换回来
  return now - login.clear >= (main.path === (login.sub ? login.from : login.path) ? 4000 : 2000) ? "yes" : "wait";
}

const hostOf = (url) => { try { return new URL(url).host; } catch { return ""; } };

/**
 * 网址里带着标准的回跳地址（OAuth 2.0、OpenID Connect 的 redirect_uri），就是别的网站请它来登录的，返回要回到哪。
 * 有的先进自己的登录页，把整个请求放在另一个参数里带着，所以往里再看几层。
 */
export function backTo(url, depth = 0) {
  const query = URL.canParse(url) ? new URL(url).searchParams : undefined, back = query?.get("redirect_uri");
  if (back) return query.has("client_id") || query.has("response_type") ? back : undefined;
  if (depth < 3) for (const value of query?.values() ?? []) if (value.includes("redirect_uri")) { const found = backTo(URL.canParse(value) ? value : new URL(value, url).href, depth + 1); if (found) return found; }
}

/** `used`：助手最近动过哪些标签页（标签页 → 时间）。登录成功时叫 `onLogin({ url, username, password, old?, assistant })`；
 *  用别家账号登录的叫 `onLogin({ url, hosts, via, username })`：`via` 是哪一家，`hosts` 是登录的网站，没有密码 */
export function watchLogins(url, { used = new Map(), onLogin, tick = 500 }) {
  const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });
  const binding = `r${crypto.randomBytes(8).toString("hex")}`, world = `w${crypto.randomBytes(8).toString("hex")}`;
  const source = SOURCE.replaceAll("report(", `${binding}(`);
  const sessions = new Map(); // 会话 → { tab, frames: 框架 → 执行环境, top }
  const cdp = new Cdp(ws, (message) => { void on(message).catch(quiet); });

  async function inject(id, session, frame) {
    session.frames.delete(frame.id);
    if (!web(frame.url)) return;
    const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frame.id, worldName: world }, id);
    await cdp.send("Runtime.addBinding", { name: binding, executionContextId }, id);
    await cdp.send("Runtime.evaluate", { expression: `${source};hobLogin.ask=${Boolean(session.tab.via && frame.id === session.main)}`, contextId: executionContextId }, id);
    session.frames.set(frame.id, executionContextId);
  }

  async function attach(id, info, parent) {
    const top = info.type === "page";
    const session = { top, tab: top ? { target: info.targetId, popup: info.openerId } : sessions.get(parent)?.tab, frames: new Map() };
    if (!session.tab) return;
    sessions.set(id, session);
    await cdp.send("Page.enable", {}, id);
    void cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: "iframe" }] }, id).catch(quiet);
    const walk = async ({ frame, childFrames = [] }) => { if (top && !frame.parentId) { session.main = frame.id; moved(session.tab, frame.url); } await inject(id, session, frame).catch(quiet); for (const child of childFrames) await walk(child); };
    await walk((await cdp.send("Page.getFrameTree", {}, id)).frameTree);
  }

  async function on({ method, params, sessionId }) {
    if (method === "Target.attachedToTarget") return attach(params.sessionId, params.targetInfo, sessionId);
    if (method === "Target.detachedFromTarget") {
      const session = sessions.get(params.sessionId);
      sessions.delete(params.sessionId);
      // 弹出来的登录窗口，登完自己就关了
      if (session?.top && session.tab.popup && session.tab.login && !session.tab.login.stayed && !session.tab.login.refused) done(session.tab);
      if (session?.top) { clearTimeout(session.tab.timer); if (session.tab.popup && Date.now() - session.tab.via?.picked < 10_000) signedIn(session.tab); }
      return;
    }
    const session = sessions.get(sessionId);
    if (!session) return;
    if (method === "Page.frameNavigated" || method === "Page.documentOpened") {
      if (session.top && !params.frame.parentId) { session.main = params.frame.id; if (method === "Page.frameNavigated") moved(session.tab, params.frame.url); }
      return inject(sessionId, session, params.frame);
    }
    if (method === "Page.frameDetached") return void session.frames.delete(params.frameId);
    if (method === "Page.frameRequestedNavigation") {
      if (session.tab.login) session.tab.login.left = params.reason;
      if (session.top && params.frameId === session.main) session.tab.asked = true;
    }
    if (method === "Runtime.bindingCalled" && params.name === binding) told(session.tab, JSON.parse(params.payload), !session.top || session.frames.get(session.main) !== params.executionContextId);
  }

  /** 网页换了网址：去了别家的登录页，还是从那里回来了 */
  function moved(tab, url) {
    const host = hostOf(url), back = hostOf(backTo(url)), { via, asked, trail = [] } = tab;
    tab.asked = false;
    if (back && back !== host) {
      const opener = tab.popup && !via && [...sessions.values()].find(({ top, tab: other }) => top && other.target === tab.popup)?.tab.trail;
      const from = via?.from ?? (opener || trail).slice(-3);
      tab.via = { from, back: via?.back ?? back, hosts: [...(via?.hosts ?? []), host], at: Date.now() };
      return;
    }
    if (!via) return void (web(url) && url !== trail.at(-1) && (tab.trail = [...trail, url].slice(-3)));
    const home = host === via.back || via.from.some((one) => hostOf(one) === host);
    // 那一家自己的别的页面
    if (via.hosts.includes(host) || (asked && !home)) return;
    // 只认网页自己跳回来的；按后退、改地址栏的是放弃了，网址里写着出错的是没登上
    if (asked && Date.now() - via.at < WAIT && !/[?&#]error(?:_\w+)?=/.test(url)) signedIn(tab, url);
    delete tab.via;
    tab.trail = [url];
  }

  function signedIn(tab, url) {
    const { via } = tab, from = via.from.at(-1) ?? url, known = via.from.some((one) => hostOf(one) === hostOf(url));
    if (from) onLogin({ url: from, hosts: [...new Set([known && url, from, url, via.back && `https://${via.back}`].map(hostOf).filter(Boolean))], via: via.hosts.at(-1), username: via.username ?? (tab.who?.at > via.at ? tab.who.value : undefined) });
  }

  function told(tab, { type, url, username, password, old, fields }, sub) {
    const { host, pathname } = new URL(url), path = host + pathname, now = Date.now();
    if (type === "leave") return void delete tab.login;
    if (type === "pick") return void (tab.via && Object.assign(tab.via, { picked: now }, username && { username }));
    if (type === "username") return void (tab.username = { value: username, path, at: now });
    if (type !== "submit" || !password) return;
    if (tab.done?.password === password && tab.done.host === host && now - tab.done.at < 10 * 60_000) return;
    // 密码那一页没写账号的，用上一页填的
    if (!username && tab.username && now - tab.username.at < WAIT) username = tab.username.value;
    // 刚登录过就改密码的，页面上也没有账号
    if (!username && tab.who?.host === host && now - tab.who.at < WAIT) username = tab.who.value;
    if (username) tab.who = { value: username, host, at: now };
    tab.login = { url, username, password, old, fields, path, sub, at: now, assistant: now - (used.get(tab.target) ?? 0) < 10_000 };
    clearTimeout(tab.timer);
    tab.timer = setTimeout(() => void look(tab), tick);
  }

  async function look(tab) {
    if (!tab.login) return;
    const { login } = tab, frames = [];
    for (const [id, session] of sessions) {
      if (session.tab !== tab) continue;
      for (const [frame, contextId] of session.frames) {
        const state = await cdp.send("Runtime.evaluate", { expression: "hobLogin.state()", contextId, returnByValue: true }, id).then(({ result }) => result.value, quiet);
        if (state) frames[frame === session.main ? "unshift" : "push"](state);
        else if (frame === session.main) frames.unshift(undefined);
      }
      if (session.top && !session.frames.has(session.main)) frames.unshift(undefined);
    }
    if (tab.login !== login) return;
    login.from ??= frames[0]?.path;
    // 正在换页面：第一个是空的
    const result = frames[0] ? judge(frames.filter(Boolean), tab) : (login.clear = 0, "wait");
    if (result === "yes") return done(tab);
    if (result === "no" || ws.readyState !== WebSocket.OPEN) return void delete tab.login;
    tab.timer = setTimeout(() => void look(tab), Date.now() - login.at < 30_000 ? tick : tick * 3);
  }

  function done(tab) {
    const { url, username, password, old, assistant } = tab.login;
    delete tab.login;
    tab.done = { host: new URL(url).host, password, at: Date.now() };
    onLogin({ url, username, password, ...(old ? { old } : {}), assistant });
  }

  ws.on("open", () => void cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: "page" }] }).catch(quiet));
  ws.on("error", quiet);
  return { close: () => ws.terminate(), get tabs() { return [...sessions.values()].filter(({ top }) => top).length; } };
}

/** 登录成功、还没被 Hob 取走的：只在内存里，十分钟没人来取就丢 */
export function loginBox(ttl = 10 * 60_000) {
  let list = [];
  const alive = () => list.filter(({ at }) => Date.now() - at < ttl);
  return { add(login) { list = [...alive(), { ...login, at: Date.now() }].slice(-20); }, take() { const all = alive(); list = []; return all; } };
}
