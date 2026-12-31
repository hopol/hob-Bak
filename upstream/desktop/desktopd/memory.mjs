// 省内存。很久没用的标签页让浏览器自己释放：标签还在，点开时重新加载。
// 容器快到内存上限时，先释放标签页，再让没在用的屏幕休眠，还不够就结束最占内存的那个网页：真到了上限，被停掉的可能是整个桌面。
import fs from "node:fs";
import path from "node:path";
import { WebSocket } from "ws";
import { Cdp } from "./browser-screen.mjs";

/** 休眠前最多留几个标签页，下次打开时恢复；不设上限会越攒越多 */
const KEEP_TABS = 10;

/** 容器的内存用了几成；没设上限就是 0，整台机器够不够用不归这里管。文件缓存随时能收回，不算。 */
export function memoryUsed(read = (file) => fs.readFileSync(file, "utf8")) {
  const of = (text, name) => Number(new RegExp(`^${name}:?\\s+(\\d+)`, "m").exec(text)?.[1] ?? 0);
  const limited = (limit) => limit > 0 && limit < 2 ** 50;
  const v2 = "/sys/fs/cgroup/", v1 = "/sys/fs/cgroup/memory/";
  try {
    const limit = Number(read(`${v2}memory.max`)), stat = read(`${v2}memory.stat`);
    return limited(limit) ? (Number(read(`${v2}memory.current`)) - of(stat, "file") + of(stat, "shmem")) / limit : 0;
  } catch { /* 不是 cgroup v2 */ }
  try {
    const limit = Number(read(`${v1}memory.limit_in_bytes`)), usage = Number(read(`${v1}memory.usage_in_bytes`));
    if (!limited(limit)) return 0;
    try {
      const stat = read(`${v1}memory.stat`);
      return (usage - of(stat, "total_cache") + of(stat, "total_shmem")) / limit;
    } catch {
      // gVisor：/proc/meminfo 就是这个容器的。它把镜像里映射进来的程序文件也算进用量，这些不占上限，要扣掉；
      // 它自己的开销不在里面，按和宿主机对照的结果加 15%
      const info = read("/proc/meminfo");
      return (usage - (of(info, "Cached") - of(info, "Shmem")) * 1024) * 1.15 / limit;
    }
  } catch { return 0; }
}

/**
 * 哪些标签页可以释放。能不能放由浏览器说了算（填过表单、在放声音、正显示着的都不行）；
 * 只有两条不听它的：助手连着时每个标签页都算「正在调试」，另外看 `busy`；刚看过的按这里定的时间算。
 */
export function idleTabs(infos, { seconds, busy = new Set() }) {
  return infos.filter((tab) => /^https?:/i.test(tab.url) && tab.idle >= seconds && !busy.has(tab.url)
    && tab.reasons.every((reason) => reason === "Tab is currently using DevTools" || reason === "Tab is recently visible"));
}

/** 打开浏览器自己管标签页的那一页，做完就关。它是隐藏的，画面里和助手那边都看不到。开着的不到 `least` 个就不用打开。 */
async function withTabs(entry, work, { least = 2, ms = 15_000 } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${entry.port}${entry.wsPath}`, { perMessageDeflate: false });
  const timer = setTimeout(() => ws.terminate(), ms);
  try {
    await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const cdp = new Cdp(ws, () => {});
    const targets = (await cdp.send("Target.getTargets")).targetInfos.filter(({ type }) => type === "page");
    if (targets.length < least) return 0;
    const { targetId } = await cdp.send("Target.createTarget", { url: "chrome://discards/", hidden: true });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const run = async (body) => {
      const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression: `(async()=>{globalThis.tabs??=(await import("chrome://discards/discards.mojom-webui.js")).DetailsProvider.getRemote();${body}})()` }, sessionId);
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    const list = () => run('return (await tabs.getTabDiscardsInfo()).infos.filter((i)=>!i.cannotDiscardReasons.includes("The Page is not a tab")).map((i)=>({id:i.id,url:i.tabUrl,idle:i.lastActiveSeconds,reasons:i.cannotDiscardReasons}))');
    let infos;
    // 刚建的页面还没加载好
    for (let i = 0; !infos; i++) { try { infos = await list(); } catch (error) { if (i >= 20) throw error; await new Promise((resolve) => setTimeout(resolve, 100)); } }
    return await work({ cdp, run, infos, targets });
  } finally { clearTimeout(timer); ws.terminate(); }
}

/** 释放 `seconds` 秒没用过的标签页，返回放了几个 */
export function releaseTabs(entry, seconds) {
  return withTabs(entry, async ({ run, infos, targets }) => {
    const recent = Date.now() - seconds * 1000;
    const busy = new Set(targets.filter(({ targetId }) => entry.tabUse.get(targetId) > recent).map(({ url }) => url));
    const tabs = idleTabs(infos, { seconds, busy });
    // 0：由外面的程序决定释放，助手连着时也放
    for (const { id } of tabs) await run(`await tabs.discardById(${id},0)`);
    return tabs.length;
  });
}

/** 关掉最久没用的，只留 `KEEP_TABS` 个 */
export async function trimTabs(entry) {
  await withTabs(entry, async ({ cdp, infos, targets }) => {
    for (const { url } of infos.sort((a, b) => a.idle - b.idle).slice(KEEP_TABS)) {
      const at = targets.findIndex((target) => target.url === url);
      if (at >= 0) await cdp.send("Target.closeTarget", { targetId: targets.splice(at, 1)[0].targetId });
    }
  }, { least: KEEP_TABS + 1, ms: 2000 });
}

/** 从助手和浏览器之间的消息里看它最近动过哪个标签页，记进 `used`（标签页 → 时间）；动了就叫一次 `onUse` */
export function watchTabUse(used, onUse = () => {}) {
  const pages = new Map(), KEY = '"sessionId":"';
  return {
    fromClient(data) {
      const at = data.lastIndexOf(KEY);
      const page = at >= 0 && pages.get(data.toString("latin1", at + KEY.length, data.indexOf('"', at + KEY.length)));
      if (page) { used.set(page, Date.now()); onUse(); }
    },
    fromBrowser(data) {
      if (data.length > 8192 || !data.includes('"Target.attachedToTarget"')) return;
      const { sessionId, targetInfo } = JSON.parse(data).params ?? {};
      // 我们自己打开的那一页也会通知到助手的连接，助手程序会跟着回几句，不算它在用
      if (targetInfo?.type === "page" && !targetInfo.url.startsWith("chrome://discards")) pages.set(sessionId, targetInfo.targetId);
    },
  };
}

/** 结束最占内存的那个网页，返回它占了多少 MB；没有大的就不动，那是别的程序占的 */
export function endLargestPage({ minMb = 200, proc = "/proc", kill = (pid) => process.kill(pid, "SIGKILL") } = {}) {
  let worst = { mb: minMb };
  for (const pid of fs.readdirSync(proc).filter((name) => /^\d+$/.test(name))) {
    try {
      const args = fs.readFileSync(path.join(proc, pid, "cmdline"), "utf8");
      if (!args.includes("--type=renderer") || args.includes("--extension-process")) continue;
      const [, resident, shared] = fs.readFileSync(path.join(proc, pid, "statm"), "utf8").split(" ").map(Number);
      const mb = (resident - shared) * 4096 / 1048576;
      if (mb > worst.mb) worst = { pid: Number(pid), mb };
    } catch { /* 刚退出 */ }
  }
  if (!worst.pid) return 0;
  kill(worst.pid);
  return Math.round(worst.mb);
}

/** 让 `withTabs` 要的那一页打得开：浏览器默认不开放自己的内部页面 */
export function allowInternalPages(userDir) {
  const file = path.join(userDir, "Local State");
  let state = {};
  try { state = JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) { if (error.code !== "ENOENT") return; }
  if (state.internal_only_uis_enabled) return;
  fs.writeFileSync(file, JSON.stringify({ ...state, internal_only_uis_enabled: true }), { mode: 0o600 });
}
