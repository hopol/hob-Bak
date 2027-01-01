// 377：从全新 HOB_HOME 开始的首次配模型端到端测试（真实 Hob 服务 + 临时假 OpenAI 兼容接口 + Playwright）。
import { createServer as createHttpServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type ViteDevServer } from "vite";
import type { Browser, Page } from "playwright-core";
import { applyEngineEnv } from "../../server/src/boot.ts";
import { startHob, type HobServer } from "../../server/src/main.ts";
import { hashPassword } from "../../server/src/password.ts";
import { launchTestBrowser } from "./chrome.ts";

const TIMEOUT = 120_000;

function startFakeOpenAi(): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createHttpServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "GET" && url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "demo-chat", object: "model" }] }));
      return;
    }
    if (req.method === "POST" && url === "/v1/chat/completions") {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", () => {
        let parsed: { stream?: boolean; model?: string } = {};
        try { parsed = JSON.parse(body) as { stream?: boolean; model?: string }; } catch { /* ignore */ }
        const model = parsed.model || "demo-chat";
        if (parsed.stream === false) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            id: "chatcmpl-demo",
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, message: { role: "assistant", content: "你好，我已经准备好协助你了。" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 12, completion_tokens: 10, total_tokens: 22 },
          }));
          return;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        const chunk1 = {
          id: "chatcmpl-demo",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta: { role: "assistant", content: "你好，我已经准备好协助你了。" }, finish_reason: null }],
        };
        const chunk2 = {
          id: "chatcmpl-demo",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 12, completion_tokens: 10, total_tokens: 22 },
        };
        res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
        res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${addr.port}/v1`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

let home: string;
let cacheDir: string;
let savedMemory: string | undefined;
let fakeOpenAi: { url: string; close: () => Promise<void> };
let hobServer: HobServer;
let vite: ViteDevServer;
let browser: Browser;
let base: string;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "hob-onboarding-e2e-"));
  cacheDir = mkdtempSync(join(tmpdir(), "hob-onboarding-vite-"));
  savedMemory = process.env.PI_MEMORY_DIR;
  applyEngineEnv(process.env, home);
  mkdirSync(join(home, "system"), { recursive: true });
  writeFileSync(
    join(home, "system", "config.json"),
    JSON.stringify({ passwordHash: hashPassword("testpass"), cookieSecret: "test-secret", host: "127.0.0.1", port: 0, apps: { port: false } }),
  );
  fakeOpenAi = await startFakeOpenAi();
  hobServer = await startHob({ home, port: 0 });
  vite = await createServer({
    cacheDir,
    server: {
      port: 0,
      host: "127.0.0.1",
      proxy: {
        "/api": {
          target: `http://127.0.0.1:${hobServer.port}`,
          changeOrigin: true,
          ws: true,
          configure: (proxy) => {
            const forwardHost = (proxyReq: { setHeader: (name: string, value: string) => void }, req: { headers: { host?: string } }) => {
              if (req.headers.host) proxyReq.setHeader("x-forwarded-host", req.headers.host);
            };
            proxy.on("proxyReq", forwardHost);
            proxy.on("proxyReqWs", forwardHost);
          },
        },
      },
    },
  });
  await vite.listen();
  await vite.transformRequest("/src/main.tsx");
  const address = vite.httpServer!.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;
  browser = await launchTestBrowser();
}, TIMEOUT);

afterAll(async () => {
  await browser?.close();
  await vite?.close();
  await hobServer?.close();
  await fakeOpenAi?.close();
  if (savedMemory === undefined) delete process.env.PI_MEMORY_DIR;
  else process.env.PI_MEMORY_DIR = savedMemory;
  if (home) rmSync(home, { recursive: true, force: true });
  if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
}, TIMEOUT);

async function installPushMock(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    if (!("Notification" in window)) {
      Object.defineProperty(window, "Notification", { value: { permission: "default" }, configurable: true });
    }
    if (!("PushManager" in window)) {
      Object.defineProperty(window, "PushManager", { value: function PushManager() {}, configurable: true });
    }
    Object.defineProperty(navigator, "serviceWorker", {
      value: { getRegistration: async () => undefined },
      configurable: true,
    });
  });
}

describe("全新安装首次配模型端到端", () => {
  it("登录 → 主对话里三步：添加服务商、配置模型、开始对话 → 收到回复后才弹通知", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await installPushMock(page);
    try {
      await page.goto(base);
      await page.locator('input[type="password"]').fill("testpass");
      await page.getByRole("button", { name: "登录" }).click();

      // 1. 刚装好直接进主对话，三步的卡片在对话里，不用去设置页，也没有通知弹窗
      await page.waitForSelector("main.chat .welcome");
      expect(await page.locator(".welcome-step").allInnerTexts()).toEqual(["1\n添加服务商", "2\n配置模型", "3\n开始对话"].map((text) => expect.stringContaining(text.split("\n")[1]!)));
      expect(await page.locator(".push-prompt").count()).toBe(0);

      // 2. 填地址和 Key，点一下连接：不用选协议、挑模型，接着就是第二步，两个默认模型已经选好
      await page.locator("#connect-url").fill(fakeOpenAi.url);
      await page.locator("#connect-key").fill("sk-demo");
      await page.getByRole("button", { name: "立即连接" }).click();
      await page.waitForSelector(".welcome-model");
      expect(await page.locator(".welcome-model .select-trigger").allInnerTexts()).toHaveLength(2);
      expect((await page.locator(".welcome-model .select-trigger").allInnerTexts()).every((text) => text.trim() && !text.includes("不在可用模型里"))).toBe(true);
      await page.getByRole("button", { name: "下一步" }).click();

      // 第三步：三件点了就开始的事；还没收到回复，不弹通知
      await expect.poll(() => page.locator(".welcome-start").count()).toBe(3);
      expect(await page.locator(".past").count()).toBe(2);
      expect(await page.locator(".push-prompt").count()).toBe(0);

      // 3. 也可以直接说第一句话 → 引导收起 → 收到回复后通知弹窗才出现，且不遮挡页面标题
      await page.locator("main.chat textarea").first().fill("你好，请打个招呼");
      await page.locator("main.chat .sendbtn").click();
      await expect.poll(() => page.locator(".welcome").count()).toBe(0);
      await expect.poll(() => page.locator(".hov .b").allInnerTexts(), { timeout: 30_000 }).toEqual(
        expect.arrayContaining([expect.stringContaining("你好，我已经准备好协助你了。")]),
      );

      await page.waitForSelector(".push-prompt");
      const box = await page.evaluate(() => {
        const prompt = document.querySelector(".push-prompt")?.getBoundingClientRect();
        const head = document.querySelector(".chead")?.getBoundingClientRect();
        return { prompt, head };
      });
      expect(box.prompt).toBeTruthy();
      expect(box.head).toBeTruthy();
      expect(box.prompt!.top).toBeGreaterThan(box.head!.bottom);

      // 4. 离开对话切到应用页后通知弹窗收起；同一次打开再回到对话页不再出现
      await page.locator(".rail button", { hasText: "应用" }).click();
      await page.waitForSelector(".apps-page");
      expect(await page.locator(".push-prompt").count()).toBe(0);

      await page.locator(".rail button", { hasText: "首页" }).click();
      await page.locator(".sidepane.home .pin").filter({ hasText: "Hob" }).first().click();
      await page.waitForSelector("main.chat");
      expect(await page.locator(".push-prompt").count()).toBe(0);

      // 5. 新建助手：写一句就发出去，输入框里不留东西
      await page.getByTitle("新建助手或建群").click();
      await page.getByRole("menuitem", { name: "新建助手" }).click();
      await page.getByLabel("填写助手的职责").fill("整理读书笔记");
      await page.getByRole("button", { name: "创建", exact: true }).click();
      await page.getByText("我想创建一个专属助手，负责：整理读书笔记").first().waitFor();
      expect(await page.locator("main.chat textarea").first().inputValue()).toBe("");
    } finally {
      await context.close();
    }
  }, TIMEOUT);

  it("手机端（390×844）对话报错可点到添加服务商，未配好前卡片留着，收到回复后通知弹窗不压住首屏和标题", async () => {
    // 另起一个全新的 HOB_HOME 验证手机端从零开始
    const mobileHome = mkdtempSync(join(tmpdir(), "hob-onboarding-mobile-"));
    const prevMemory = process.env.PI_MEMORY_DIR;
    applyEngineEnv(process.env, mobileHome);
    mkdirSync(join(mobileHome, "system"), { recursive: true });
    writeFileSync(
      join(mobileHome, "system", "config.json"),
      JSON.stringify({ passwordHash: hashPassword("testpass"), cookieSecret: "test-secret", host: "127.0.0.1", port: 0, apps: { port: false } }),
    );
    const mobileHob = await startHob({ home: mobileHome, port: 0 });
    const mobileCache = mkdtempSync(join(tmpdir(), "hob-onboarding-mobile-vite-"));
    const mobileVite = await createServer({
      cacheDir: mobileCache,
      server: {
        port: 0,
        host: "127.0.0.1",
        proxy: {
          "/api": {
            target: `http://127.0.0.1:${mobileHob.port}`,
            changeOrigin: true,
            ws: true,
            configure: (proxy) => {
              const forwardHost = (proxyReq: { setHeader: (name: string, value: string) => void }, req: { headers: { host?: string } }) => {
                if (req.headers.host) proxyReq.setHeader("x-forwarded-host", req.headers.host);
              };
              proxy.on("proxyReq", forwardHost);
              proxy.on("proxyReqWs", forwardHost);
            },
          },
        },
      },
    });
    await mobileVite.listen();
    await mobileVite.transformRequest("/src/main.tsx");
    const mobileBase = `http://127.0.0.1:${(mobileVite.httpServer!.address() as AddressInfo).port}`;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await installPushMock(page);
    try {
      await page.goto(mobileBase);
      await page.locator('input[type="password"]').fill("testpass");
      await page.getByRole("button", { name: "登录" }).click();

      // 打开就在主对话里，三步的卡片从头看得到，没有通知弹窗
      await page.waitForSelector(".mpane.chat .welcome #connect-url");
      const top = await page.evaluate(() => ({ card: document.querySelector(".welcome")!.getBoundingClientRect().top, head: document.querySelector(".chead.mobile")!.getBoundingClientRect().bottom }));
      expect(top.card).toBeGreaterThanOrEqual(top.head - 1);
      expect(await page.locator(".push-prompt").count()).toBe(0);

      // 没配就先发一条消息：报错可点，前往设置卡片不消失
      await page.locator(".mcomp textarea").fill("先试着发一句");
      await page.locator(".mcomp .sendbtn").click();
      await page.waitForSelector(".sys-setup");
      expect(await page.locator(".mpane.chat .setup").count()).toBe(1);

      // 点报错直接进入添加服务商，添加模型保存后回到对话页且卡片消失
      await page.locator(".sys-setup").click();
      await page.locator("#connect-url").fill(fakeOpenAi.url);
      await page.locator("#connect-key").fill("sk-mobile");
      await page.getByRole("button", { name: "立即连接" }).click();

      await page.waitForSelector(".setpage.settings-page", { state: "detached" });
      await page.waitForSelector(".mpane.chat .mmsgs");
      expect(await page.locator(".mpane.chat .setup").count()).toBe(0);

      // 再发一句，收到回复后才出现通知弹窗，且不压住顶部标题；离开对话回到首页后通知收起、统计卡出现
      await page.locator(".mcomp textarea").fill("现在应该通了");
      await page.locator(".mcomp .sendbtn").click();
      await expect.poll(() => page.locator(".mpane.chat .hov .b").allInnerTexts(), { timeout: 30_000 }).toEqual(
        expect.arrayContaining([expect.stringContaining("你好，我已经准备好协助你了。")]),
      );
      await page.waitForSelector(".push-prompt");
      const chatBox = await page.evaluate(() => {
        const prompt = document.querySelector(".push-prompt")?.getBoundingClientRect();
        const head = document.querySelector(".chead.mobile")?.getBoundingClientRect();
        return { prompt, head };
      });
      expect(chatBox.prompt).toBeTruthy();
      expect(chatBox.head).toBeTruthy();
      expect(chatBox.prompt!.top).toBeGreaterThan(chatBox.head!.bottom);

      await page.locator(".chead.mobile .chead-btn.left").click();
      await page.locator(".mtab", { hasText: "首页" }).click();
      await page.waitForSelector(".ph-dock .ph-say");
      expect(await page.locator("main.ph .hs-tiles").count()).toBe(1);
      expect(await page.locator(".ph-quiet").count()).toBe(0);
      expect(await page.locator(".push-prompt").count()).toBe(0);
    } finally {
      await context.close();
      await mobileVite.close();
      await mobileHob.close();
      if (prevMemory === undefined) delete process.env.PI_MEMORY_DIR;
      else process.env.PI_MEMORY_DIR = prevMemory;
      rmSync(mobileHome, { recursive: true, force: true });
      rmSync(mobileCache, { recursive: true, force: true });
    }
  }, TIMEOUT);
});
