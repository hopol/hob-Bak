import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import {
  PROXY_BYPASS_LIST,
  PROXY_HOST_RESOLVER_RULES,
  gpuLaunchArgs,
  hasHardwareGpu,
  pointerLaunchArgs,
  proxyLaunchArgs,
} from "../desktopd/browser-launch.mjs";

const source = fs.readFileSync(new URL("../desktopd/server.mjs", import.meta.url), "utf8");
const policies = JSON.parse(fs.readFileSync(new URL("../chromium-policies.json", import.meta.url), "utf8"));
const code = source.slice(source.indexOf("function ensureBrowser("), source.indexOf("// 没在跑的 child"));

test("浏览器始终按带调试口的模式启动并移除无效/强覆盖参数", () => {
  assert.match(source, /--disable-blink-features=AutomationControlled/);
  assert.match(source, /--webrtc-ip-handling-policy=disable_non_proxied_udp/);
  assert.match(source, /pointerLaunchArgs\(/);
  assert.match(source, /gpuLaunchArgs\(/);
  assert.match(source, /proxyLaunchArgs\(/);
  assert.doesNotMatch(source, /SpoofWebGLInfo/);
  assert.doesNotMatch(source, /ReducedSystemInfo/);
  assert.doesNotMatch(source, /--use-angle=gl/);
  assert.doesNotMatch(source, /--use-gl=angle/);
  assert.doesNotMatch(source, /--ignore-gpu-blocklist/);
  assert.doesNotMatch(source, /--enable-automation/);
  assert.doesNotMatch(source, /clean-start/);
});

test("pointerLaunchArgs 与 chromiumArgs 输出仅含一个 --blink-settings= 且四个键值完整", () => {
  const ptr = pointerLaunchArgs();
  assert.deepEqual(ptr, [
    "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
  ]);
  // 提取并运行 server.mjs 中的 chromiumArgs，核实整条命令行只有唯一一个 --blink-settings=
  const startIdx = source.indexOf("function chromiumArgs(");
  const endIdx = source.indexOf("\nasync function launchBrowser(");
  assert.ok(startIdx >= 0 && endIdx > startIdx);
  const fnCode = source.slice(startIdx, endIdx);
  const ctx = {
    BROWSER_ONLY: false,
    LANG_SETTING: { tag: "zh-CN", acceptLanguage: "zh-CN,zh;q=0.9" },
    hasHardwareGpu: () => false,
    pointerLaunchArgs,
    gpuLaunchArgs,
    proxyLaunchArgs,
  };
  vm.createContext(ctx);
  vm.runInContext(fnCode, ctx);
  const args = ctx.chromiumArgs("demo", "/tmp/profile", false, null, { hasGpu: false });
  const blinkArgs = args.filter((arg) => arg.startsWith("--blink-settings="));
  assert.equal(blinkArgs.length, 1);
  assert.equal(
    blinkArgs[0],
    "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
  );
  // 也核实带代理与硬件 GPU 时仍唯一
  const argsWithProxy = ctx.chromiumArgs("demo", "/tmp/profile", false, { localProxyUrl: "http://127.0.0.1:43210" }, { hasGpu: true });
  assert.equal(argsWithProxy.filter((arg) => arg.startsWith("--blink-settings=")).length, 1);
  assert.equal(argsWithProxy.filter((arg) => arg === "--enable-unsafe-swiftshader").length, 0);
});

test("GPU 探测与软件回退参数策略", () => {
  assert.deepEqual(gpuLaunchArgs({ hasGpu: true }), ["--use-angle=vulkan", "--ignore-gpu-blocklist"]);
  // SwiftShader 只当后备：排第一的必须是 Mesa，不然有真人验证的网站会一直重复验证
  assert.deepEqual(gpuLaunchArgs({ hasGpu: false }), ["--use-angle=gl-egl", "--ignore-gpu-blocklist", "--disable-gpu-compositing", "--enable-unsafe-swiftshader"]);
  assert.match(fs.readFileSync(new URL("../Dockerfile", import.meta.url), "utf8"), /\blibegl1\b/);

  assert.equal(
    hasHardwareGpu({
      driDir: "/mock/dri",
      readdirSync: () => ["card0", "renderD128"],
      accessSync: () => {},
    }),
    true,
  );
  assert.equal(
    hasHardwareGpu({
      driDir: "/mock/dri",
      readdirSync: () => ["card0"],
      accessSync: () => {},
    }),
    false,
  );
  assert.equal(
    hasHardwareGpu({
      driDir: "/mock/dri",
      readdirSync: () => ["renderD128"],
      accessSync: () => { throw new Error("EACCES"); },
    }),
    false,
  );
  assert.equal(
    hasHardwareGpu({
      driDir: "/nonexistent/dri",
      readdirSync: () => { throw new Error("ENOENT"); },
      accessSync: () => {},
    }),
    false,
  );
});

test("代理屏幕 DNS 防旁路启动参数与策略默认值", () => {
  assert.deepEqual(proxyLaunchArgs(null), []);
  assert.deepEqual(proxyLaunchArgs("http://127.0.0.1:43210"), [
    "--proxy-server=http://127.0.0.1:43210",
    `--proxy-bypass-list=${PROXY_BYPASS_LIST}`,
    `--host-resolver-rules=${PROXY_HOST_RESOLVER_RULES}`,
  ]);
  assert.match(PROXY_HOST_RESOLVER_RULES, /MAP \* ~NOTFOUND/);
  assert.match(PROXY_HOST_RESOLVER_RULES, /EXCLUDE 127\.0\.0\.1/);
  assert.match(PROXY_HOST_RESOLVER_RULES, /EXCLUDE localhost/);
  assert.match(PROXY_HOST_RESOLVER_RULES, /EXCLUDE ::1(?![\]])/);

  // 通知权限恢复普通桌面 Chrome 默认态（default / prompt）
  assert.equal(Object.hasOwn(policies, "DefaultNotificationsSetting"), false);
  assert.equal(policies.PasswordManagerEnabled, false);
  assert.equal(policies.PasswordLeakDetectionEnabled, false);
  assert.equal(policies.BrowserSignin, 0);
  assert.equal(policies.SyncDisabled, true);
});

test("启动中 stop 和随后 start 必须按顺序完成", async () => {
  const events = [];
  let finishStart;
  const context = {
    browsers: new Map(), shuttingDown: false, HttpError: Error, console, publish: () => {}, syncBrowserCookies: async () => {}, sharedLogin: { snapshot: () => [] },
    launchBrowser: async (profile, entry) => {
      events.push("start");
      entry.child = {};
      if (events.length === 1) await new Promise((resolve) => { finishStart = resolve; });
      return entry;
    },
    cdpClose: async () => { events.push("close"); },
    waitForExit: async () => true,
    killAndWait: async () => { throw new Error("不应强杀"); },
  };
  vm.createContext(context);
  vm.runInContext(code, context);
  const first = context.ensureBrowser("a");
  const stop = context.stopBrowser("a");
  const next = context.ensureBrowser("a");
  assert.deepEqual(events, ["start"]);
  finishStart();
  await Promise.all([first, stop, next]);
  assert.deepEqual(events, ["start", "close", "start"]);
});
