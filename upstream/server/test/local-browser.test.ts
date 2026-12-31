import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { browserName, findBrowser } from "../src/local-browser.ts";
import { desktopPromptLines, placeLines } from "../src/prompt.ts";
import { updateDesktopSettings, type SettingsAreaContext } from "../src/settings-areas.ts";
import { makeHob, type TestHob } from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { vi.unstubAllEnvs(); for (const undo of cleanup.splice(0).reverse()) await undo(); });

async function start(browserPath?: string): Promise<TestHob> {
  vi.stubEnv("HOB_LOCAL_BROWSER", "");
  const hob = makeHob();
  cleanup.push(() => hob.close());
  if (browserPath !== undefined) hob.runtime.settings.setDesktop(hob.runtime.settings.get().revision, { url: "", enabled: false, browserPath });
  await hob.runtime.desktop.start();
  cleanup.push(() => hob.runtime.desktop.stop());
  return hob;
}
const context = ({ runtime, home }: TestHob) => ({ runtime, home, releaseSessions: () => {} }) as unknown as SettingsAreaContext;
const fake = () => {
  const dir = mkdtempSync(join(tmpdir(), "hob-browser-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "chromium");
  writeFileSync(path, "");
  return path;
};

describe("本机浏览器", () => {
  it("三个系统各自找得到，填了路径就只认那个", () => {
    const at = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv, ...files: string[]) => findBrowser({ platform, env, exists: (path) => files.includes(path) });
    expect(at("linux", { PATH: "/opt/bin" }, "/usr/bin/chromium")).toBe("/usr/bin/chromium");
    expect(at("linux", { PATH: "/opt/bin" }, "/usr/bin/chromium", "/opt/bin/google-chrome")).toBe("/opt/bin/google-chrome");
    expect(at("darwin", { HOME: "/Users/a" }, "/Users/a/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")).toContain("Microsoft Edge");
    expect(at("win32", { "PROGRAMFILES(X86)": "C:\\P86" }, "C:\\P86\\Microsoft\\Edge\\Application\\msedge.exe")).toContain("msedge.exe");
    expect(at("linux", {})).toBeUndefined();
    expect(findBrowser({ wanted: "/no/such", exists: (path) => path !== "/no/such" })).toBeUndefined();
    expect(["C:\\a\\msedge.exe", "/usr/bin/google-chrome-stable", "/usr/bin/uos-browser-stable", "/x/other"].map(browserName)).toEqual(["Microsoft Edge", "Google Chrome", "UOS 浏览器", "other"]);
  });

  it("什么都没配时默认用上；关掉、填了自己的地址、没有浏览器时不用", async () => {
    const hob = await start(fake()), { desktop, settings } = hob.runtime, ctx = context(hob);
    expect(desktop.browserOnly).toBe(true);
    expect(desktop.clientView()).toMatchObject({ url: "", enabled: true, managed: { allowed: true }, local: { browser: "Chromium" } });
    // 只盯着看的那条连接不把它叫起来
    expect(() => desktop.connection({ watch: true })).toThrow("未运行");
    expect(await desktop.state()).toEqual({ open: false, starting: false });

    const save = (patch: Partial<Parameters<typeof updateDesktopSettings>[1]>) => updateDesktopSettings(ctx, { revision: settings.get().revision, url: "", enabled: true, ...patch });
    expect(save({ enabled: false }).enabled).toBe(false);
    // 加代理预设不该把他关掉的又打开
    settings.setDesktopProxyPreset({ id: "exit", name: "出口", protocol: "http", host: "proxy.example.com", port: 8080 });
    expect(desktop.view().enabled).toBe(false);
    expect(save({ enabled: true }).enabled).toBe(true);

    expect(() => save({ browserPath: "/no/such/browser" })).toThrow("/no/such/browser");
    expect(save({ url: "http://127.0.0.1:6080", token: "t".repeat(32), enabled: false })).toMatchObject({ enabled: false, url: "http://127.0.0.1:6080" });
    expect(desktop.browserOnly).toBe(false);
    expect(desktop.view().local).toBeUndefined();
    // 关着的时候清掉地址，轮到本机浏览器也还是关着
    expect(save({ url: "", enabled: false })).toMatchObject({ enabled: false, local: { browser: "Chromium" } });

    settings.setDesktop(settings.get().revision, { url: "", enabled: false, browserPath: "/no/such/browser" });
    expect(desktop.managed).toBeUndefined();
    expect(desktop.clientView()).toMatchObject({ enabled: false, local: { path: "/no/such/browser" } });
  });

  it("提示词只讲浏览器，不提容器和桌面程序", () => {
    for (const role of ["router", "worker"] as const) {
      const text = desktopPromptLines({ role, browserOnly: true, desktopFiles: "/h/desktop/files/hob", abilities: { exec: true, write: true, image: true } }).join("\n");
      expect(text).toContain("/h/desktop/files/hob/downloads");
      for (const word of ["容器", "copy_files", "desktop_window", "desktop_app", 'computer: "desktop"', "镜像"]) expect(text).not.toContain(word);
    }
    expect(placeLines({ desktopEnabled: true, browserOnly: true })).toEqual([]);
  });

  it.skipIf(!findBrowser())("第一次用到才启动，停了会收干净", async () => {
    const { runtime } = await start();
    const health = await (await runtime.desktop.request("/api/health")).json() as { mode: string; capabilities: string[] };
    expect(health.mode).toBe("browser");
    expect(health.capabilities).not.toContain("exec");
    expect(await runtime.desktop.state()).toEqual({ open: true, starting: false });
    expect(runtime.desktop.connection({ watch: true }).url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await runtime.desktop.stop();
    expect(await runtime.desktop.state()).toEqual({ open: false, starting: false });
    // 停了以后再用，又会起来
    expect((await runtime.desktop.request("/api/health")).ok).toBe(true);
  });
});
