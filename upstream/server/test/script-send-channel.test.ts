// 脚本里的 tools.send_to_channel：检查脚本真发（含相对路径文件、无输出算 quiet 不叫醒助手）、
// 试跑只校验不真发并回报次数、检查失败重跑去重、应用里排除 send_to_channel。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appScriptTools } from "../src/apps-tools.ts";
import type { AppRecord } from "../src/apps.ts";
import { buildRouterTools } from "../src/router-tools.ts";
import { scriptToolList } from "../src/script-tools.ts";
import { FULL, fakePlatform } from "./channel-fake.ts";
import { makeHob, type TestHob } from "./helpers.ts";

let hob: TestHob;

afterEach(async () => {
  if (hob) {
    await hob.runtime.channels.stop();
    hob.close();
  }
  vi.restoreAllMocks();
});

async function setup() {
  const fake = fakePlatform(FULL);
  hob = makeHob({}, { memory: "off", channels: { platforms: [fake.platform] } });
  await hob.runtime.channels.start();
  const { id } = await hob.runtime.channels.createLine("fake", { token: "good-token" });
  fake.say(hob.runtime.channels.store.line(id)!.pairing!.code);
  await hob.runtime.channels.idle();
  await hob.runtime.router.waitIdle("hob");
  fake.sent.length = 0;
  return { fake, lineId: id };
}

describe("脚本里的 tools.send_to_channel", () => {
  it("检查脚本真正调 tools.send_to_channel 发文字和相对路径文件；没有标准输出算 quiet 不叫醒助手", async () => {
    const { fake, lineId } = await setup();
    hob.runtime.channels.onWeb({ kind: "assistant", assistantId: "hob" });
    let woke = false;
    hob.faux.setResponses([() => { woke = true; return fauxAssistantMessage([fauxText("不应该被叫醒")]); }]);

    const script = `
      printf '指标正常' > status.txt
      node --input-type=module -e 'await tools.send_to_channel({ text: "脚本巡检告警", files: ["status.txt"], channel: ${JSON.stringify(lineId)} })'
    `;
    const rt = hob.runtime.routines.create({
      assistantId: "hob",
      name: "脚本发消息",
      instruction: "处理告警",
      schedules: ["*/5 * * * *"],
      check: { script, then: "job" },
    });

    const tick = await hob.runtime.routines.runNow(rt.id);
    await hob.runtime.channels.idle();
    await hob.runtime.router.waitIdle("hob");

    expect(tick.outcome).toBe("quiet");
    expect(woke).toBe(false);
    expect(fake.sent.some((m) => m.text.includes("脚本巡检告警"))).toBe(true);
    expect(fake.sent.some((m) => m.file?.name === "status.txt")).toBe(true);
  }, 20_000);

  it("试跑时照样校验参数但不真发也不写对话，并回报脚本里的发送次数", async () => {
    const { fake, lineId } = await setup();
    const createTool = buildRouterTools(hob.runtime, "hob").find((tool) => tool.name === "create_routine")!;
    const itemsBefore = hob.runtime.router.items("hob", { limit: 50 }).items.length;

    // 1) 参数合法的试跑：不真发、不增对话条目，回报发送次数
    const script = `
      node --input-type=module -e '
        const r1 = await tools.send_to_channel({ text: "试跑消息一", channel: ${JSON.stringify(lineId)} });
        const r2 = await tools.send_to_channel({ text: "试跑消息二", channel: ${JSON.stringify(lineId)} });
        if (!r1.includes("试跑：没有真的发出") || !r2.includes("试跑：没有真的发出")) process.exit(2);
      '
    `;
    const res = await createTool.execute("tc-trial", {
      name: "试跑检查",
      instruction: "检查",
      schedules: ["*/10 * * * *"],
      check: { script, then: "job" },
    });
    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).toContain("2 次发到聊天软件的调用");
    expect(res.content[0].text).toContain("试跑时没有真的发出");
    expect(fake.sent).toHaveLength(0);
    // 对话里只有 create_routine 的一条 note，没有脚本发出的 assistant 消息
    const newItems = hob.runtime.router.items("hob", { limit: 50 }).items.slice(itemsBefore);
    expect(newItems.some((item) => item.kind === "assistant")).toBe(false);

    // 2) 参数不合法（不存在的线路）试跑时仍然校验报错
    const badScript = `node --input-type=module -e 'await tools.send_to_channel({ text: "坏线路", channel: "ln-bad" })'`;
    const badRes = await createTool.execute("tc-trial-bad", {
      name: "试跑坏参数",
      instruction: "检查",
      schedules: ["*/10 * * * *"],
      check: { script: badScript, then: "job" },
    });
    expect(badRes.content[0].text).toContain("检查脚本试跑失败");
    expect(badRes.content[0].text).toContain("没有这条线路");
  }, 20_000);

  it("检查失败后自动重跑时，前一次已发出的相同消息不重复发，未发出的补发", async () => {
    const { fake, lineId } = await setup();
    hob.runtime.routines.checkRetryMs = 50;

    // 第一次跑发出 A 然后非零退出；第二次跑再发 A（应跳过）和 B（应发出）并成功退出
    const script = `
      node --input-type=module -e 'await tools.send_to_channel({ text: "告警 A", channel: ${JSON.stringify(lineId)} })'
      if [ ! -f tried ]; then
        touch tried
        exit 1
      fi
      node --input-type=module -e 'await tools.send_to_channel({ text: "告警 B", channel: ${JSON.stringify(lineId)} })'
    `;
    const rt = hob.runtime.routines.create({
      assistantId: "hob",
      name: "重试去重",
      instruction: "检查",
      schedules: ["*/5 * * * *"],
      check: { script, then: "notify" },
    });

    await hob.runtime.routines.fire(rt.id);
    await hob.runtime.channels.idle();

    const texts = fake.sent.map((m) => m.text);
    expect(texts.filter((t) => t.includes("告警 A"))).toHaveLength(1);
    expect(texts.filter((t) => t.includes("告警 B"))).toHaveLength(1);
  }, 20_000);

  it("对话和任务脚本名单包含 send_to_channel，应用脚本里排除它", async () => {
    await setup();
    const routerTools = buildRouterTools(hob.runtime, "hob");
    const allowed = scriptToolList(routerTools, false);
    expect(allowed.some((tool) => tool.name === "send_to_channel")).toBe(true);

    const appDir = join(hob.home, "assistants", "hob", "work");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, "index.html"), "<h1>demo</h1>", "utf8");
    const fakeApp: AppRecord = {
      id: "demo-app",
      name: "示例应用",
      summary: "测试",
      assistantId: "hob",
      dir: appDir,
      web: true,
      access: "private",
      running: false,
      status: "stopped",
      since: new Date().toISOString(),
      autostart: false,
      createdAt: new Date().toISOString(),
    };
    const appToolsList = await appScriptTools(hob.runtime, fakeApp);
    expect(appToolsList.some((tool) => tool.name === "send_to_channel")).toBe(false);
    expect(appToolsList.some((tool) => tool.name === "$notify")).toBe(true);
  }, 20_000);
});
