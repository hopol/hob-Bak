import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { launchTestBrowser, startTestVite, type TestViteServer } from "./chrome.ts";

let server: TestViteServer;
let browser: Browser;
let page: Page;
let baseUrl: string;

beforeAll(async () => {
  server = await startTestVite("hob-plugin-direct-link-vite-");
  baseUrl = server.url;
  browser = await launchTestBrowser();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  page.setDefaultTimeout(30_000);
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function visitPluginHash(id: string) {
  await page.goto("about:blank");
  await page.goto(`${baseUrl}/?mock=1&lang=zh-CN#/plugins/${encodeURIComponent(id)}`, { waitUntil: "load" });
}

describe("插件详情页直达链接 #/plugins/<id>", () => {
  it("未安装但在市场里的插件直接打开市场详情页，返回可回到市场", async () => {
    await visitPluginHash("slack");

    await page.waitForSelector(".plugin-back-link");
    expect((await page.locator(".plugin-title").textContent())?.trim()).toBe("Slack");
    expect(await page.getByRole("button", { name: "安装" }).isVisible()).toBe(true);
    expect(await page.locator(".plugin-content").textContent()).not.toContain("插件详情加载失败");

    await page.locator(".plugin-back-link").click();
    await page.waitForSelector(".plugin-grid .plugin-card");
    expect(await page.evaluate(() => location.hash)).toBe("#/plugins/market");
  });

  it("已安装的插件直接打开已安装详情页", async () => {
    await visitPluginHash("github");

    await page.waitForSelector(".plugin-identity");
    expect((await page.locator(".plugin-title").textContent())?.trim()).toBe("GitHub");
    expect(await page.locator(".plugin-back-link").count()).toBe(0);
    expect(await page.locator(".plugin-content").textContent()).toContain("可用的助手");
    expect(await page.evaluate(() => location.hash)).toBe("#/plugins/github");
  });

  it("既未安装也不在市场里的编号保持原有报错表现", async () => {
    await visitPluginHash("no-such-plugin");

    await page.waitForSelector(".plugin-content .hob-error-state");
    const text = (await page.locator(".plugin-content .hob-error-state").textContent()) ?? "";
    expect(text).toContain("插件详情加载失败");
    expect(text).toContain("没有这个插件");
  });
});
