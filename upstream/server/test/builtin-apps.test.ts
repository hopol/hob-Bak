// 随 Hob 带的应用：装一次、平时不运行、删了不补、没改过的跟着更新。
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { syncBuiltinApps } from "../src/builtin-apps.ts";
import { makeHob, type TestHob } from "./helpers.ts";
import { readFileSync, rmSync } from "./stored-files.ts";

let hob: TestHob;
let root: string;
const release = (version: string) => {
  mkdirSync(join(root, "clock"), { recursive: true });
  writeFileSync(join(root, "clock/app.json"), JSON.stringify({ id: "clock", version, name: "钟", description: "看时间", run: "node server.mjs", web: true, autostart: false, license: "MIT" }));
  writeFileSync(join(root, "clock/server.mjs"), `// ${version}`);
};
const sync = () => syncBuiltinApps(hob.runtime, root);
const app = () => hob.runtime.apps.get("clock");

beforeEach(() => { hob = makeHob(); root = mkdtempSync(join(tmpdir(), "hob-builtin-")); release("1.0.0"); });
afterEach(async () => { await hob.runtime.apps.close(); hob.close(); rmSync(root, { recursive: true, force: true }); });

it("装在主助手名下，不启动；再来一次不重复", async () => {
  await sync(); await sync();
  expect(hob.runtime.apps.list().map(({ id, assistantId, running, source }) => ({ id, assistantId, running, from: source?.sourceId }))).toEqual([{ id: "clock", assistantId: "hob", running: false, from: "builtin" }]);
  expect(hob.runtime.apps.summary(app()!).source?.sourceName).toBe("Hob 自带");
});

it("删了不补回来", async () => {
  await sync();
  hob.runtime.apps.remove(app()!);
  release("1.1.0");
  await sync();
  expect(app()).toBeUndefined();
});

it("没改过的跟着更新，改过的留着", async () => {
  await sync();
  release("1.1.0"); await sync();
  expect(app()!.source).toMatchObject({ version: "1.1.0", previousVersion: "1.0.0" });
  writeFileSync(join(app()!.dir, "server.mjs"), "// 用户改过");
  release("1.2.0"); await sync();
  expect(app()!.source).toMatchObject({ version: "1.1.0", modified: true });
  expect(readFileSync(join(app()!.dir, "server.mjs"), "utf8")).toBe("// 用户改过");
});

it("用户自己有一个同名的，不动它", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await sync();
  const mine = app()!; delete mine.source; hob.runtime.apps.save(mine);
  release("1.1.0"); await sync();
  expect(hob.runtime.apps.list()).toHaveLength(1);
  expect(error).not.toHaveBeenCalled();
});

it("真正带的几个都装得上", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await syncBuiltinApps(hob.runtime);
  expect(error).not.toHaveBeenCalled();
  expect(hob.runtime.apps.get("hob-os")?.running).toBe(false);
});
