// 随 Hob 带的应用（builtin-apps/<id>/）：每个用户装一次，在主助手名下，平时不运行，点开时才启动。
// 用户删掉的不补回来；代码没被改过的跟着 Hob 一起更新，改过的留着他自己的那份。
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { newerPluginVersion } from "../../shared/plugin-version.ts";
import { parseAppManifest } from "./app-manifest.ts";
import { computeAppDirSnapshot, installAppFromDir, updateMarketApp } from "./app-market.ts";
import type { AppRecord } from "./apps.ts";
import { readSeeded, writeSeeded } from "./dev-team.ts";
import { listSubdirs } from "./fs-scan.ts";
import type { HobRuntime } from "./runtime.ts";
import { sandboxFor } from "./sandbox/index.ts";

const ROOT = fileURLToPath(new URL("./builtin-apps", import.meta.url));

function read(dir: string) {
  const manifest = parseAppManifest(JSON.parse(readFileSync(join(dir, "app.json"), "utf8")), dir);
  return { manifest, digest: computeAppDirSnapshot({ path: dir, source: "builtin" }, "", manifest).treeSha256 };
}

/** 装着的代码和当时装进去的不一样，就是用户或助手改过 */
async function changed(runtime: HobRuntime, rec: AppRecord, installed: string | undefined): Promise<boolean> {
  const sandbox = sandboxFor(runtime.home);
  if (sandbox.kind !== "container") try { return read(rec.dir).digest !== installed; } catch { return true; }
  const copy = join(runtime.home, "cache", `builtin-${randomUUID()}`);
  try {
    await sandbox.copyOut(rec.dir, copy);
    try { return read(copy).digest !== installed; } catch { return true; }
  } finally { rmSync(copy, { recursive: true, force: true }); }
}

export async function syncBuiltinApps(runtime: HobRuntime, root = ROOT): Promise<void> {
  for (const id of listSubdirs(root)) {
    try {
      const dir = join(root, id), { manifest, digest } = read(dir);
      const done = readSeeded(runtime.home).apps ?? {};
      const rec = runtime.apps.list().find((app) => app.source?.sourceId === "builtin" && app.source.appId === id);
      if (rec) {
        if (rec.source!.modified || !newerPluginVersion(manifest.version, rec.source!.version)) continue;
        if (await changed(runtime, rec, done[id])) {
          rec.source = { ...rec.source!, modified: true };
          runtime.apps.save(rec);
          continue;
        }
        await updateMarketApp(runtime, rec.id, { from: { entry: { path: dir, source: "builtin", sourceName: "Hob 自带" }, manifest } });
      } else {
        // 装过又没有了是用户删的；他自己有一个同名的，就不再放一个
        if (done[id] || runtime.apps.get(id)) continue;
        await installAppFromDir(runtime, { dir, manifest, assistantId: "hob", source: { sourceId: "builtin", appId: id, version: manifest.version, ...(manifest.run ? { run: manifest.run } : {}) } });
      }
      writeSeeded(runtime.home, { apps: { ...done, [id]: digest } });
    } catch (error) {
      console.error(`自带应用 ${id} 没有装好，下次启动再试：`, error instanceof Error ? error.message : error);
    }
  }
}
