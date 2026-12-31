// 在用户的电脑（macOS、Windows）上准备 Cua Driver：没有就装固定的版本，启动，看权限。可以重复运行。
// 用法：node cua.mjs [--check]；--check 只看，不装也不启动
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";

const VERSION = "0.89.0";
const PACKAGES = {
  darwin: ["darwin-universal.tar.gz", "0a041c63b012469381bd57256c620a4e5dfe92df3104c8e270c45137fb37765a"],
  "win32-x64": ["windows-x86_64.zip", "72054ed9aa720e09629ff90fc95d7dfb7055d83e2e1a361f082e5c33cea2f982"],
  "win32-arm64": ["windows-arm64.zip", "ba3e576b7e9f20f70e2e5151979aa931c99e0c6e8ce6d38885a0b25a21d95960"],
};
const mac = process.platform === "darwin";
const [file, sha256] = PACKAGES[mac ? "darwin" : `${process.platform}-${process.arch}`] ?? fail("只支持 macOS 14 以上和 Windows，这台电脑用不了。");
const app = "/Applications/CuaDriver.app";
const home = mac ? app : join(homedir(), ".hob-connect", `cua-driver-${VERSION}`);
const driver = mac ? `${app}/Contents/MacOS/cua-driver` : join(home, "cua-driver.exe");
const system = (name) => mac ? name : join(process.env.SystemRoot || "C:\\Windows", "System32", `${name}.exe`);

const NO_DESKTOP = "看不到桌面：要有人登录在这台电脑上，Hob 的连接程序也要在他的桌面里运行，从 SSH 启动的不行。";

function fail(message) { console.error(message); process.exit(1); }
function run(command, args, options = {}) {
  const done = spawnSync(command, args, { encoding: "utf8", windowsHide: true, ...options });
  if (done.error || done.status !== 0) fail(`${command} 没有成功：${done.error?.message ?? (done.stderr || done.stdout || `退出码 ${done.status}`).trim()}`);
  return done.stdout;
}
const ask = (...args) => spawnSync(driver, args, { encoding: "utf8", input: "", windowsHide: true, timeout: 20_000 });

const check = process.argv.includes("--check");
if (check && !existsSync(driver)) { console.log("还没有安装。"); process.exit(); }
if (check && ask("status").status !== 0) { console.log("已经安装，没有在运行。"); process.exit(); }

if (!existsSync(driver)) {
  const url = `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${VERSION}/cua-driver-rs-${VERSION}-${file}`;
  const temp = mkdtempSync(join(tmpdir(), "hob-cua-"));
  try {
    console.log(`正在下载 Cua Driver ${VERSION}…`);
    const archive = join(temp, file), hash = createHash("sha256");
    run(system("curl"), ["-fsSL", "--retry", "3", "--connect-timeout", "20", "-o", archive, url]);
    await pipeline(createReadStream(archive), hash);
    if (hash.digest("hex") !== sha256) fail("下载的文件和预期的不一样，没有安装。");
    run(system("tar"), ["-xf", archive, "-C", temp]);
    const unpacked = join(temp, `cua-driver-rs-${VERSION}-${file.replace(/\.(tar\.gz|zip)$/, "")}`);
    if (mac) run("ditto", [join(unpacked, "CuaDriver.app"), app]);
    else { mkdirSync(join(homedir(), ".hob-connect"), { recursive: true }); renameSync(unpacked, home); }
  } finally { rmSync(temp, { recursive: true, force: true }); }
  // 它默认上报匿名的使用统计，替用户装的先关掉；用户自己装过的不改他的设置
  ask("telemetry", "disable");
  console.log("已安装。");
}

if (ask("status").status !== 0) {
  if (mac) run("open", ["-g", app, "--args", "serve"]);
  else spawn(driver, ["serve"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  for (let i = 0; i < 20 && ask("status").status !== 0; i++) await sleep(500);
  if (ask("status").status !== 0) fail(`Cua Driver 没有启动起来。${mac ? "" : NO_DESKTOP}`);
}

console.log(`Cua Driver ${ask("--version").stdout.trim().split(" ").pop()} 正在运行。命令：${mac ? driver : driver.replaceAll("\\", "/")}`);
if (mac) {
  const { accessibility, screen_recording: screen } = JSON.parse(ask("permissions", "status", "--json").stdout);
  if (accessibility && screen) console.log("权限齐了，可以用。");
  else if (check) console.log("还缺权限，运行 node cua.mjs 会在那台 Mac 上打开授权窗口。");
  else {
    // 会一直等到用户打开开关，不在这里等
    spawn(driver, ["permissions", "grant"], { detached: true, stdio: "ignore" }).unref();
    console.log(`还缺权限：${[!accessibility && "辅助功能", !screen && "录屏与系统录音"].filter(Boolean).join("、")}。已经在那台 Mac 的屏幕上打开了授权窗口，要用户本人在「系统设置 → 隐私与安全性」里给 CuaDriver 打开；列表里没有就点「+」，从「应用程序」里选它。打开以后再运行一次这个脚本。`);
  }
} else {
  const windows = ask("call", "list_windows");
  if (windows.status !== 0 || !JSON.parse(windows.stdout).windows?.length) console.log(NO_DESKTOP);
  else console.log("可以用。");
}
