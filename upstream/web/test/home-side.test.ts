// 首页回归（343）：整页（不是只挂 Home 的 fixture）在 1440×900 打开就要看得见左栏的整条。
// 340 给 .home 加的 align-items: flex-start 误伤了同样带 home 类的 .sidepane.home，侧栏被撑到内容高度、
// 滚不动、底部按钮掉出屏幕。这条用真页面拦住它；导航改版后左栏不再有底部按钮，改看竖栏的「我」在屏幕里。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type ViteDevServer } from "vite";
import type { Browser, Page } from "playwright-core";
import { SIDE_WIDTH_DEFAULT, SIDE_WIDTH_MAX, SIDE_WIDTH_MIN } from "../src/sidebar-resize.ts";
import { launchTestBrowser } from "./chrome.ts";

const VIEW = { width: 1440, height: 900 };
const TIMEOUT = 90_000;

let server: ViteDevServer;
let cacheDir: string;
let browser: Browser;
let page: Page;
let base: string;

beforeAll(async () => {
  cacheDir = mkdtempSync(join(tmpdir(), "hob-home-side-"));
  server = await createServer({ cacheDir, server: { port: 0, host: "127.0.0.1" } });
  await server.listen();
  await server.transformRequest("/src/main.tsx");
  const address = server.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("测试服务器没有端口");
  base = `http://127.0.0.1:${address.port}`;
  // 关掉无头 Chrome 默认的 --hide-scrollbars 和叠层滚动条，按经典滚动条宽度（::-webkit-scrollbar 的 8px）测横向溢出
  browser = await launchTestBrowser(["--disable-features=OverlayScrollbar"], { ignoreDefaultArgs: ["--hide-scrollbars"] });
  page = await browser.newPage({ locale: "zh-CN", viewport: VIEW });
  page.setDefaultTimeout(60_000);
  page.setDefaultNavigationTimeout(60_000);
  await page.addInitScript(() => localStorage.setItem("hob.push-prompt-dismissed", "1"));
});
afterAll(async () => {
  await page?.close();
  await browser?.close();
  await server?.close();
  if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
});

describe("桌面首页下的左栏和竖栏", () => {
  it("整窗高度；一屏放不下时能滚，竖栏的「我」留在屏幕内", async () => {
    await page.goto(`${base}/?mock=1`, { waitUntil: "load" });
    await page.locator(".side-home").first().click();
    await page.waitForSelector("main.home .hboard");

    const side = await page.locator(".side").boundingBox();
    expect(side).not.toBeNull();
    expect(Math.round(side!.height)).toBe(VIEW.height);

    const scroll = page.locator(".side-scroll");
    const before = await scroll.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, scrollTop: el.scrollTop }));
    expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);
    const after = await scroll.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    });
    expect(after).toBeGreaterThan(0);

    // 左栏不再放收藏、插件、知识库、应用、设置；它们在竖栏上，设置在最底下
    expect(await page.locator(".side-foot").count()).toBe(0);
    const rail = await page.locator(".rail").boundingBox();
    expect(rail).not.toBeNull();
    expect(Math.round(rail!.height)).toBe(VIEW.height);
    const me = await page.locator(".rail-settings").boundingBox();
    expect(me).not.toBeNull();
    expect(me!.y).toBeGreaterThan(0);
    expect(me!.y + me!.height).toBeLessThanOrEqual(VIEW.height);
  }, TIMEOUT);

  it("数字方块里的「等你处理」点了能滚到那个模块", async () => {
    await page.setViewportSize({ width: VIEW.width, height: 620 });
    try {
      await page.goto(`${base}/?mock=1`, { waitUntil: "load" });
      await page.locator(".side-home").first().click();
      await page.waitForSelector('main.home [data-module="asks"]');
      const home = page.locator("main.home");
      await home.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      expect(await home.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      await page.locator(".hs-tile", { hasText: "等你处理" }).click();
      await page.waitForFunction(() => {
        const main = document.querySelector("main.home")!;
        const asks = document.querySelector('[data-module="asks"]')!;
        const gap = asks.getBoundingClientRect().top - main.getBoundingClientRect().top;
        return gap >= 0 && gap <= 40;
      });
    } finally {
      await page.setViewportSize(VIEW);
    }
  }, TIMEOUT);

  it("经典滚动条宽度下左栏、话题栏、右栏和消息区不出现横向溢出", async () => {
    const widths = [SIDE_WIDTH_MIN, SIDE_WIDTH_DEFAULT, SIDE_WIDTH_MAX];
    for (const scene of ["s1", "proactive-routines", "job-cards"]) {
      for (const lang of ["zh-CN", "en"]) {
        await page.goto(`${base}/?mock=1&scene=${scene}&lang=${lang}`, { waitUntil: "load" });
        await page.locator(".side-home").first().click();
        await page.waitForSelector("main.home .hboard");
        await page.evaluate(() => document.fonts.ready);

        for (const layout of ["rounded", "flat"] as const) {
          await page.evaluate((lay) => {
            if (lay === "flat") document.documentElement.setAttribute("data-layout", "flat");
            else document.documentElement.removeAttribute("data-layout");
          }, layout);
          for (const width of widths) {
            const metrics = await page.evaluate((w) => {
              document.querySelector<HTMLElement>(".sidestack")?.style.setProperty("--side-width", `${w}px`);
              document.querySelector<HTMLElement>(".side")?.style.setProperty("--side-width", `${w}px`);
              const sc = document.querySelector<HTMLElement>(".sidepane.home .side-scroll")!;
              const jobTitles = Array.from(sc.querySelectorAll<HTMLElement>(".home-row.job .nm")).map((el) => el.getBoundingClientRect().width);
              const taggedRoutineTitles = Array.from(sc.querySelectorAll<HTMLElement>(".home-row .tag")).map(
                (tag) => tag.closest(".home-row")!.querySelector<HTMLElement>(".nm")!.getBoundingClientRect().width,
              );
              return {
                scrollWidth: sc.scrollWidth,
                clientWidth: sc.clientWidth,
                offsetWidth: sc.offsetWidth,
                scrollHeight: sc.scrollHeight,
                clientHeight: sc.clientHeight,
                minJobTitle: jobTitles.length ? Math.min(...jobTitles) : null,
                minTaggedRoutineTitle: taggedRoutineTitles.length ? Math.min(...taggedRoutineTitles) : null,
              };
            }, width);
            expect(metrics.scrollHeight, `${scene}/${lang}/${layout}/w${width} 应能竖向滚动`).toBeGreaterThan(metrics.clientHeight);
            expect(metrics.offsetWidth - metrics.clientWidth, `${scene}/${lang}/${layout}/w${width} 应按经典滚动条占宽`).toBeGreaterThan(0);
            expect(metrics.scrollWidth, `${scene}/${lang}/${layout}/w${width} 左栏不应横向溢出`).toBeLessThanOrEqual(metrics.clientWidth);
            if (metrics.minJobTitle !== null) expect(metrics.minJobTitle, `${scene}/${lang}/${layout}/w${width} 任务标题不应被挤成 0`).toBeGreaterThan(0);
            if (metrics.minTaggedRoutineTitle !== null) expect(metrics.minTaggedRoutineTitle, `${scene}/${lang}/${layout}/w${width} 跟进定时任务名不应被挤成 0`).toBeGreaterThan(0);
          }
        }
      }
    }

    // 顺带检查话题栏、右栏和消息区在平铺（overflow-x: auto）下也不横向溢出
    await page.goto(`${base}/?mock=1&scene=readme-mobile-todos&lang=en#/group/t-readme`, { waitUntil: "load" });
    await page.waitForSelector(".side-scroll.gside-rows");
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-layout", "flat");
      document.querySelector<HTMLElement>(".sidestack")?.style.setProperty("--side-width", "248px");
      for (const s of Array.from(document.querySelectorAll<HTMLElement>(".side"))) s.style.setProperty("--side-width", "248px");
    });
    const other = await page.evaluate(() => {
      const check = (sel: string) => {
        const el = document.querySelector<HTMLElement>(sel);
        return el && el.clientWidth > 0 ? { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth } : null;
      };
      return {
        topics: check(".side-scroll.gside-rows"),
        panel: check("aside.panel"),
        msgs: check(".msgs"),
      };
    });
    expect(other.topics).not.toBeNull();
    expect(other.topics!.scrollWidth).toBeLessThanOrEqual(other.topics!.clientWidth);
    expect(other.panel).not.toBeNull();
    expect(other.panel!.scrollWidth).toBeLessThanOrEqual(other.panel!.clientWidth);
    expect(other.msgs).not.toBeNull();
    expect(other.msgs!.scrollWidth).toBeLessThanOrEqual(other.msgs!.clientWidth);

    await page.evaluate(() => {
      document.documentElement.removeAttribute("data-layout");
      document.querySelector<HTMLElement>(".sidestack")?.style.removeProperty("--side-width");
      for (const s of Array.from(document.querySelectorAll<HTMLElement>(".side"))) s.style.removeProperty("--side-width");
    });
  }, TIMEOUT);
});
