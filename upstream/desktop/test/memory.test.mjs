import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { allowInternalPages, endLargestPage, idleTabs, memoryUsed, watchTabUse } from "../desktopd/memory.mjs";

const GB = 2 ** 30, KB = 1024;
const files = (all) => (file) => { if (!(file in all)) throw new Error(`没有 ${file}`); return all[file]; };
const near = (value, want) => assert.ok(Math.abs(value - want) < 0.001, `${value} 应约等于 ${want}`);

test("用了几成：缓存不算，没设上限就不管", () => {
  const v2 = (max) => files({ "/sys/fs/cgroup/memory.max": max, "/sys/fs/cgroup/memory.current": `${3 * GB}\n`, "/sys/fs/cgroup/memory.stat": `anon ${GB}\nfile ${2 * GB}\nshmem ${GB}\n` });
  near(memoryUsed(v2(`${4 * GB}\n`)), 0.5);
  assert.equal(memoryUsed(v2("max\n")), 0);
  const v1 = (limit, stat) => files({ "/sys/fs/cgroup/memory/memory.limit_in_bytes": `${limit}`, "/sys/fs/cgroup/memory/memory.usage_in_bytes": `${2 * GB}`, ...stat });
  near(memoryUsed(v1(4 * GB, { "/sys/fs/cgroup/memory/memory.stat": `total_cache ${GB}\ntotal_shmem 0\n` })), 0.25);
  assert.equal(memoryUsed(v1("9223372036854771712", {})), 0);
  // gVisor 没有 memory.stat；镜像里映射进来的程序文件不占上限
  near(memoryUsed(v1(4 * GB, { "/proc/meminfo": `MemTotal: ${4 * GB / KB} kB\nCached: ${GB / KB} kB\nShmem: 0 kB\n` })), 0.2875);
  assert.equal(memoryUsed(files({})), 0);
});

test("只释放闲够久、浏览器说能放、助手没在用的网页", () => {
  const tab = (url, idle, ...reasons) => ({ url, idle, reasons });
  const infos = [
    tab("https://old.example/", 700, "Tab is currently using DevTools"),
    tab("https://seen.example/", 610, "Tab is recently visible"),
    tab("https://new.example/", 30),
    tab("https://form.example/", 900, "Tab is currently using DevTools", "Tab has form interactions"),
    tab("https://busy.example/", 900),
    tab("https://unknown.example/", 900, "Some future reason"),
    tab("chrome://settings/", 900),
  ];
  assert.deepEqual(idleTabs(infos, { seconds: 600, busy: new Set(["https://busy.example/"]) }).map(({ url }) => url), ["https://old.example/", "https://seen.example/"]);
});

test("助手动过哪个标签页", () => {
  const used = new Map(), send = (message) => Buffer.from(JSON.stringify(message)); let uses = 0;
  const watch = watchTabUse(used, () => { uses++; });
  const attach = (sessionId, targetId, url = "https://a.example/", type = "page") => watch.fromBrowser(send({ method: "Target.attachedToTarget", params: { sessionId, targetInfo: { targetId, type, url } } }));
  attach("S1", "T1"); attach("S2", "T2", "chrome://discards/"); attach("S3", "T3", "https://a.example/", "iframe");
  watch.fromBrowser(Buffer.from("不是 JSON"));
  // 对浏览器本身说的、对我们自己那一页说的，都不算在用
  watch.fromClient(send({ id: 1, method: "Target.getTargets" }));
  watch.fromClient(send({ id: 2, method: "Runtime.enable", sessionId: "S2" }));
  assert.equal(uses, 0);
  watch.fromClient(send({ id: 3, method: "Input.insertText", params: { text: '"sessionId":"S2"' }, sessionId: "S1" }));
  assert.equal(uses, 1);
  assert.deepEqual([...used.keys()], ["T1"]);
});

test("结束最占内存的网页，扩展和小网页不动", () => {
  const proc = fs.mkdtempSync(path.join(os.tmpdir(), "hob-proc-")), killed = [];
  const add = (pid, args, mb) => { fs.mkdirSync(path.join(proc, pid)); fs.writeFileSync(path.join(proc, pid, "cmdline"), args.join("\0")); fs.writeFileSync(path.join(proc, pid, "statm"), `0 ${mb * 256} 0 0 0 0 0`); };
  try {
    add("10", ["chrome", "--type=renderer"], 150);
    assert.equal(endLargestPage({ proc, kill: (pid) => killed.push(pid) }), 0);
    add("11", ["chrome", "--type=renderer"], 300); add("12", ["chrome", "--type=renderer"], 500);
    add("13", ["chrome", "--type=renderer", "--extension-process"], 900); add("14", ["chrome", "--type=gpu-process"], 900); add("15", ["chrome"], 900);
    assert.equal(endLargestPage({ proc, kill: (pid) => killed.push(pid) }), 500);
    assert.deepEqual(killed, [12]);
  } finally { fs.rmSync(proc, { recursive: true, force: true }); }
});

test("打开内部页面的开关，不动别的设置", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hob-state-")), file = path.join(dir, "Local State");
  try {
    allowInternalPages(dir);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { internal_only_uis_enabled: true });
    fs.writeFileSync(file, '{"browser":{"a":1}}'); allowInternalPages(dir);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { browser: { a: 1 }, internal_only_uis_enabled: true });
    fs.writeFileSync(file, "坏的"); allowInternalPages(dir);
    assert.equal(fs.readFileSync(file, "utf8"), "坏的");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
