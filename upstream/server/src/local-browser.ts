// 这台电脑上能用的 Chromium 内核浏览器。desktop/test/browser-mode-check.mjs 直接用 node 读这个文件，所以不引别的模块。
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";

const LINUX = ["google-chrome-stable", "google-chrome", "microsoft-edge-stable", "chromium", "chromium-browser", "uos-browser-stable", "browser360-cn-stable", "brave-browser"];
const NAMES: readonly [RegExp, string][] = [[/edge/i, "Microsoft Edge"], [/brave/i, "Brave"], [/uos-browser/i, "UOS 浏览器"], [/browser360/i, "360 浏览器"], [/chromium/i, "Chromium"], [/chrome/i, "Google Chrome"]];

/** wanted 是用户自己填的路径，填了就只认它 */
export function findBrowser({ wanted, platform = process.platform, env = process.env, exists = existsSync }: {
  wanted?: string; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; exists?: (path: string) => boolean;
} = {}): string | undefined {
  if (wanted) return exists(wanted) ? wanted : undefined;
  if (platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter((root) => root !== undefined);
    return ["Google\\Chrome\\Application\\chrome.exe", "Microsoft\\Edge\\Application\\msedge.exe", "Chromium\\Application\\chrome.exe", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"]
      .flatMap((file) => roots.map((root) => win32.join(root, file))).find((file) => exists(file));
  }
  if (platform === "darwin") {
    const dirs = ["/Applications", ...(env.HOME ? [`${env.HOME}/Applications`] : [])];
    return ["Google Chrome", "Microsoft Edge", "Chromium", "Brave Browser"].flatMap((name) => dirs.map((dir) => `${dir}/${name}.app/Contents/MacOS/${name}`)).find((file) => exists(file));
  }
  // 服务管理器给的 PATH 常常不全
  const dirs = [...new Set([...(env.PATH ?? "").split(":"), "/usr/bin", "/usr/local/bin", "/snap/bin"])].filter((dir) => dir.startsWith("/"));
  return LINUX.flatMap((name) => dirs.map((dir) => posix.join(dir, name))).find((file) => exists(file));
}

export function browserName(path: string): string {
  const file = path.split(/[\\/]/).at(-1) ?? path;
  return NAMES.find(([pattern]) => pattern.test(file))?.[1] ?? file;
}
