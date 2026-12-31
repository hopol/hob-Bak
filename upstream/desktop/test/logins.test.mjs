// 各种写法的登录页，用真的浏览器走一遍：登上了要报、报对账号密码，没登上不能报。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { backTo, judge, watchLogins } from "../desktopd/logins.mjs";

const PW = "s3cret-Pass", chrome = [process.env.CHROME_PATH, "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"].find((file) => file && fs.existsSync(file));
const form = (inner, attrs = 'method="post" action="/in"') => `<form ${attrs}>${inner}</form>`;
const user = '<input name="username">', pass = '<input type="password" name="password">', go = "<button>登录</button>";
const xhr = (ok, after = 'document.body.innerHTML="<h1>首页</h1>"') => `<script>document.querySelector("#go").onclick=async()=>{const r=await fetch("/api/login?ok=${ok}");if(r.ok){${after}}else{document.querySelector("#err").textContent="密码不对"}}</script>`;
const PAGES = {
  "/form": form(user + pass + go),
  "/bad": form(user + pass + go, 'method="post" action="/bad"'),
  "/spa": `<div><input id="account" placeholder="手机号/邮箱"><input type="password"><button id="go" type="button">登 录</button><p id="err"></p></div>${xhr(1)}`,
  "/spa-bad": `<div><input id="account"><input type="password"><button id="go" type="button">登录</button><p id="err"></p></div>${xhr(0)}`,
  "/spa-div": `<div><input id="account"><input type="password"><div id="go"><span>登录</span></div></div>${xhr(1, 'location.href="/home"')}`,
  "/spinner": `<div id="box"><input id="account"><input type="password"><button id="go" type="button">登录</button></div><script>go.onclick=()=>{const old=box.innerHTML;box.innerHTML="请稍候";setTimeout(()=>{box.innerHTML=old},2500)}</script>`,
  "/cleared": `<input id="account"><input type="password" id="p"><button id="go" type="button">登录</button><script>go.addEventListener("pointerdown",()=>{p.value=""});go.onclick=()=>{location.href="/home"}</script>`,
  "/two": form('<input type="email" name="email"><button>下一步</button>', 'method="post" action="/two-pw"'),
  "/two-pw": form(`<b>amy@example.com</b>${pass}${go}`),
  "/two-same": '<div id="box"><input type="email" id="e"><button id="n" type="button">继续</button></div><script>n.onclick=()=>{box.innerHTML=`<input type=password><button id=go type=button>登录</button>`;go.onclick=()=>{location.href="/home"}}</script>',
  "/two-back": form(pass + go, 'method="post" action="/two"'),
  "/hidden-id": form(`<input name="identifier" type="email" value="amy@example.com" style="display:none">${pass}${go}`),
  "/frame": '<h1>站点</h1><iframe src="/form" width="400" height="200"></iframe>',
  "/cross": '<h1>站点</h1><iframe id="f" width="400" height="200"></iframe><script>f.src=location.origin.replace("127.0.0.1","localhost")+"/form-top"</script>',
  "/form-top": form(user + pass + go, 'method="post" action="/in" target="_top"'),
  "/popup": '<button id="o" onclick="open(\'/form-close\',\'w\',\'width=400,height=400\')">用账号登录</button>',
  "/form-close": form(user + pass + go, 'method="post" action="/closing"'),
  "/shadow": '<x-login></x-login><script>customElements.define("x-login",class extends HTMLElement{connectedCallback(){const r=this.attachShadow({mode:"open"});r.innerHTML=`<x-field></x-field><input type=password><button>Log In</button>`;r.querySelector("button").onclick=()=>{location.href="/home"}}});customElements.define("x-field",class extends HTMLElement{connectedCallback(){this.attachShadow({mode:"open"}).innerHTML=`<input name=username>`}})</script>',
  "/eye": `<input id="account"><input type="password" id="p"><button id="eye" type="button">显示密码</button><button id="go" type="button">登录</button><script>eye.onclick=()=>{p.type="text"};go.onclick=()=>{location.href="/home"}</script>`,
  "/register": form(`${user}<input type="email" name="email">${pass}<input type="password" name="confirm"><button>注册</button>`),
  "/change": form('<input type="password" name="old"><input type="password" name="new1"><input type="password" name="new2"><button>保存</button>'),
  "/otp": form(user + pass + go, 'method="post" action="/otp-code"'),
  "/otp-code": form('<label>验证码 <input name="code" maxlength="6"></label><button>确定</button>'),
  "/captcha": `<input id="account"><input type="password"><button id="go" type="button">登录</button><script>go.onclick=()=>{const d=document.createElement("div");d.textContent="请拖动滑块";document.body.append(d);setTimeout(()=>{location.href="/home"},7000)}</script>`,
  "/forgot": `${form(user + pass + go, 'method="post" action="/forgot"')}<a href="/home">忘记密码</a>`,
  "/401": form(user + pass + go, 'method="post" action="/denied"'),
  "/masked": '<input name="user"><input name="pwd" type="text" style="-webkit-text-security:disc"><button id="go" type="button">登录</button><script>go.onclick=()=>{location.href="/home"}</script>',
  "/search": `<input type="search" name="q" value="猫粮"><input name="keyword" placeholder="搜索" value="猫粮">${form(user + pass + '<input name="captcha" placeholder="图形验证码" value="ab12">' + go)}`,
  "/card": form('<input name="cardnumber" autocomplete="cc-number"><input type="password" name="cvv" autocomplete="cc-csc"><button>支付</button>'),
  "/fail-page": form(user + pass + go, 'method="post" action="/failed"'), "/failed": '<h1>登录失败</h1><p>稍后返回首页</p><script>setTimeout(()=>{location.href="/home"},1500)</script>',
  "/forced": form(user + pass + go, 'method="post" action="/forced-new"'), "/forced-new": `<h1>请修改密码</h1>${form('<input type="password" name="new1"><input type="password" name="new2"><button>提交</button>')}`,
  "/400": form(user + pass + go, 'method="post" action="/bad-request"'),
  // 用别家账号登录：网站在 127.0.0.1，那一家在 localhost
  "/with": `<button id="a">用甲登录</button><button id="p">弹窗登录</button><script>const n=new URLSearchParams(location.search).get("n"),to=(page,back)=>location.origin.replace("127.0.0.1","localhost")+page+"?client_id=1&redirect_uri="+encodeURIComponent(location.origin+back+"?n="+n);a.onclick=()=>{location.href=to("/choose","/back")};p.onclick=()=>{open(to("/consent","/closing"),"w","width=400,height=400")}</script>`,
  "/choose": `<h1>选择账号</h1><div role="link" class="who"><div>Amy</div><div>amy@example.com</div></div><div role="link" class="who"><div>Bob</div><div>bob@example.com</div></div><a id="no" href="#">取消</a><script>const back=new URLSearchParams(location.search).get("redirect_uri");for(const el of document.querySelectorAll(".who"))el.onclick=()=>{location.href=back+"&code=1"};no.onclick=(e)=>{e.preventDefault();location.href=back+"&error=access_denied"}</script>`,
  "/consent": `<h1>继续使用</h1><p>amy@example.com</p><button id="ok">同意</button><script>ok.onclick=()=>{location.href=new URLSearchParams(location.search).get("redirect_uri")+"&code=1"}</script>`,
  "/back": "<h1>我的主页</h1>",
  "/home": "<h1>首页</h1><input type=email placeholder='订阅邮件'>", "/in": "<h1>登录成功</h1>", "/closing": "<script>close()</script>",
};

test("判断登录结果", () => {
  const tab = () => ({ login: { at: 0, path: "a/login" } }), home = { ready: true, status: 200, path: "a/home" };
  const one = tab();
  assert.equal(judge([{ ...home, secret: true }], one, 100), "wait");
  assert.equal(judge([home], one, 1000), "wait");
  assert.equal(judge([home], one, 3100), "yes");
  assert.equal(judge([{ ...home, status: 403 }], tab(), 9000), "wait");
  assert.equal(judge([home, { secret: true }], tab(), 9000), "wait");
  const back = { ...tab(), username: { path: "a/login" } };
  assert.equal(judge([{ ...home, path: "a/login", id: true }], back, 3000), "no");
  const gone = { login: { at: 0, path: "a/login", stayed: true, left: "anchorClick" } };
  assert.equal(judge([home], gone, 9000), "no");
});

test("认出是别的网站请它来登录的", () => {
  assert.equal(backTo("https://id.example/auth?client_id=1&redirect_uri=https%3A%2F%2Fa.example%2Fcb"), "https://a.example/cb");
  assert.equal(backTo(`https://id.example/login?return_to=${encodeURIComponent("/auth?client_id=1&redirect_uri=https%3A%2F%2Fa.example%2Fcb")}`), "https://a.example/cb");
  assert.equal(backTo("https://shop.example/pay?redirect_uri=https%3A%2F%2Fa.example"), undefined);
  assert.equal(backTo("https://a.example/?q=redirect_uri"), undefined);
  assert.equal(backTo("about:blank"), undefined);
});

test("真浏览器里各种登录页", { skip: chrome ? false : "这台机器没有浏览器", timeout: 170_000 }, async (t) => {
  const { chromium } = createRequire(import.meta.url)("playwright-core");
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/api/login") return void setTimeout(() => res.writeHead(url.searchParams.get("ok") === "1" ? 200 : 401).end("{}"), 300);
    res.writeHead({ "/denied": 401, "/bad-request": 400 }[url.pathname] ?? 200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><meta charset=utf-8><title>t</title><body>${PAGES[url.pathname] ?? "<h1>没有</h1>"}`);
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`, dir = fs.mkdtempSync(path.join(os.tmpdir(), "hob-logins-"));
  const child = spawn(chrome, ["--headless=new", "--no-sandbox", "--no-proxy-server", "--no-first-run", "--password-store=basic", "--site-per-process", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "about:blank"], { stdio: "ignore" });
  const file = path.join(dir, "DevToolsActivePort");
  while (!fs.existsSync(file) || !fs.readFileSync(file, "utf8").includes("\n")) await new Promise((resolve) => setTimeout(resolve, 100));
  const [port, wsPath] = fs.readFileSync(file, "utf8").split("\n"), browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`), context = browser.contexts()[0];
  const got = [], used = new Map(), watch = watchLogins(`ws://127.0.0.1:${port}${wsPath}`, { used, onLogin: (login) => got.push(login) });
  t.after(async () => { watch.close(); await browser.close(); child.kill(); await new Promise((resolve) => child.once("exit", resolve)); server.close(); await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

  /** 打开一页照着填，返回报上来的登录 */
  const go = async (at, fill, wait = 5500) => {
    const page = await context.newPage();
    await page.goto(base + at, { waitUntil: "load" });
    await page.waitForTimeout(400);
    await fill(page);
    await page.waitForTimeout(wait);
    await page.close();
    return got.filter(({ password }) => password?.endsWith(at));
  };
  const type = async (scope, selector, text) => { await scope.locator(selector).first().click(); await scope.locator(selector).first().pressSequentially(text, { delay: 5 }); };
  const plain = (at, submit = "click") => async (page) => {
    await type(page, "input:not([type=password]):not([type=search]):not([name=keyword])", "amy");
    await type(page, "input[type=password]", PW + at);
    if (submit === "enter") await page.keyboard.press("Enter"); else await page.locator("#go, form button, button:not(#eye)").first().click();
  };
  const cases = {
    "/form": [plain("/form"), { username: "amy" }], "/form#enter": [plain("/form#enter", "enter"), { username: "amy" }],
    "/bad": [plain("/bad"), null], "/401": [plain("/401"), null], "/fail-page": [plain("/fail-page"), null],
    "/spa": [plain("/spa"), { username: "amy" }], "/spa-bad": [plain("/spa-bad"), null], "/spa-div": [plain("/spa-div"), { username: "amy" }],
    "/spinner": [plain("/spinner"), null], "/cleared": [plain("/cleared"), { username: "amy" }],
    "/two": [async (page) => { await type(page, "[name=email]", "amy@example.com"); await page.keyboard.press("Enter"); await page.waitForURL("**/two-pw"); await page.waitForTimeout(300); await type(page, "[type=password]", `${PW}/two`); await page.keyboard.press("Enter"); }, { username: "amy@example.com" }],
    "/two-same": [async (page) => { await type(page, "#e", "amy@example.com"); await page.click("#n"); await type(page, "[type=password]", `${PW}/two-same`); await page.click("#go"); }, { username: "amy@example.com" }],
    "/hidden-id": [async (page) => { await type(page, "[type=password]", `${PW}/hidden-id`); await page.keyboard.press("Enter"); }, { username: "amy@example.com" }],
    "/frame": [async (page) => { const f = page.frameLocator("iframe"); await type(f, "[name=username]", "amy"); await type(f, "[type=password]", `${PW}/frame`); await f.locator("button").click(); }, { username: "amy" }],
    "/cross": [async (page) => { const f = page.frameLocator("iframe"); await type(f, "[name=username]", "amy"); await type(f, "[type=password]", `${PW}/cross`); await f.locator("button").click(); }, { username: "amy", host: "localhost" }],
    "/popup": [async (page) => { const [pop] = await Promise.all([page.waitForEvent("popup"), page.click("#o")]); await pop.waitForLoadState(); await pop.waitForTimeout(400); await plain("/popup")(pop); }, { username: "amy" }],
    "/shadow": [async (page) => { await type(page, "[name=username]", "amy"); await type(page, "[type=password]", `${PW}/shadow`); await page.locator("button").click(); }, { username: "amy" }],
    "/eye": [async (page) => { await type(page, "#account", "amy"); await type(page, "#p", `${PW}/eye`); await page.click("#eye"); await page.waitForTimeout(600); await page.click("#go"); }, { username: "amy" }],
    "/register": [async (page) => { await type(page, "[name=username]", "amy"); await type(page, "[name=email]", "amy@example.com"); await type(page, "[name=password]", `${PW}/register`); await type(page, "[name=confirm]", `${PW}/register`); await page.click("button"); }, { username: "amy@example.com" }],
    "/change": [async (page) => { await type(page, "[name=old]", "old-one"); await type(page, "[name=new1]", `${PW}/change`); await type(page, "[name=new2]", `${PW}/change`); await page.click("button"); }, { username: "", old: "old-one" }],
    "/otp": [async (page) => { await plain("/otp")(page); await page.waitForURL("**/otp-code"); await page.waitForTimeout(6000); assert.equal(got.filter(({ password }) => password?.endsWith("/otp")).length, 0, "填验证码时先不问"); await page.fill("[name=code]", "123456"); await page.click("button"); }, { username: "amy" }],
    "/captcha": [plain("/captcha"), { username: "amy" }, 13_000],
    "/forgot": [async (page) => { await plain("/forgot")(page); await page.waitForTimeout(800); await page.click("a"); }, null],
    "/bad#closed": [async (page) => { const tab = await page.context().newPage(); await tab.goto(page.url()); await tab.waitForTimeout(400); await plain("/bad#closed")(tab); await tab.waitForTimeout(900); await tab.close(); }, null],
    "/400": [plain("/400"), null],
    "/forced": [plain("/forced"), { username: "amy" }],
    "/forced-new": [async (page) => {
      await page.goto(page.url().replace("/forced-new", "/forced")); await page.waitForTimeout(400); await plain("/forced-1st")(page); await page.waitForURL("**/forced-new"); await page.waitForTimeout(400);
      for (const name of ["new1", "new2"]) await type(page, `[name=${name}]`, `${PW}/forced-new`); await page.click("button");
    }, { username: "amy" }],
    "/masked": [async (page) => { await type(page, "[name=user]", "amy"); await type(page, "[name=pwd]", `${PW}/masked`); await page.click("#go"); }, { username: "amy" }],
    "/search": [async (page) => { await type(page, "[name=username]", "amy"); await type(page, "[type=password]", `${PW}/search`); await page.click("button"); }, { username: "amy" }],
    "/card": [async (page) => { await type(page, "[name=cardnumber]", "4111"); await type(page, "[name=cvv]", "123/card"); await page.click("button"); }, null],
  };
  /** 用别家账号登录：[点什么, 该记下的账号] */
  const ways = {
    pick: [async (page) => { await page.click("#a"); await page.waitForURL("**/choose?*"); await page.waitForTimeout(500); await page.click(".who >> nth=1"); }, "bob@example.com"],
    popup: [async (page) => { const [pop] = await Promise.all([page.waitForEvent("popup"), page.click("#p")]); await pop.waitForLoadState(); await pop.waitForTimeout(500); await pop.click("#ok"); }, "amy@example.com"],
    denied: [async (page) => { await page.click("#a"); await page.waitForURL("**/choose?*"); await page.waitForTimeout(500); await page.click("#no"); }],
    left: [async (page) => { await page.click("#a"); await page.waitForURL("**/choose?*"); await page.waitForTimeout(500); await page.goBack({ waitUntil: "commit" }); }],
  };
  const others = await Promise.all(Object.entries(ways).map(async ([n, [fill, want]]) => {
    try { await go(`/with?n=${n}`, fill, 1500); } catch (error) { return [n, want, error]; }
    return [n, want, got.filter(({ via, url }) => via && url.endsWith(`n=${n}`))];
  }));
  for (const [n, want, found] of others) await t.test(`用别家账号登录：${n}`, () => {
    if (found instanceof Error) throw found;
    const { port: at } = server.address();
    assert.deepEqual(found, want ? [{ url: `${base}/with?n=${n}`, hosts: [`127.0.0.1:${at}`], via: `localhost:${at}`, username: want }] : []);
  });
  const results = await Promise.all(Object.entries(cases).map(async ([at, [fill, want, wait]], i) => {
    await new Promise((resolve) => setTimeout(resolve, i * 250));
    try { return [at, want, await go(at, fill, wait)]; } catch (error) { return [at, want, error]; }
  }));
  for (const [at, want, found] of results) await t.test(at, () => {
    if (found instanceof Error) throw found;
    if (!want) return assert.deepEqual(found, []);
    assert.equal(found.length, 1, "应该正好报一次");
    const { host, ...rest } = want;
    for (const [key, value] of Object.entries(rest)) assert.equal(found[0][key] ?? "", value);
    if (host) assert.equal(new URL(found[0].url).hostname, host);
    assert.equal(found[0].assistant, false);
  });
});
