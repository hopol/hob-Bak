// 定时任务的「发到」聊天线路：到点回复、notify 检查输出、派生任务结果、检查失败提示、NO_REPLY 不发、
// 线路停用/删除回退与灰字提示、工具和 HTTP 接口校验、replyHours 事实、删线路确认提示。
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/http.ts";
import { buildRouterTools } from "../src/router-tools.ts";
import { SETTINGS_AREAS } from "../src/settings-areas.ts";
import type { ChannelCapabilities } from "../src/channels/types.ts";
import { FULL, fakePlatform } from "./channel-fake.ts";
import { makeHob, waitFor, type TestHob } from "./helpers.ts";

let hob: TestHob;

afterEach(async () => {
  if (hob) {
    await hob.runtime.channels.stop();
    hob.close();
  }
  vi.restoreAllMocks();
});

async function setup(capabilities: ChannelCapabilities = FULL, pushSender?: () => Promise<void>) {
  const fake = fakePlatform(capabilities);
  hob = makeHob({}, {
    memory: "off",
    channels: { platforms: [fake.platform] },
    ...(pushSender ? { pushSender } : {}),
  });
  await hob.runtime.channels.start();
  const { id } = await hob.runtime.channels.createLine("fake", { token: "good-token" });
  fake.say(hob.runtime.channels.store.line(id)!.pairing!.code);
  await settle();
  fake.sent.length = 0;
  return { fake, lineId: id };
}

async function settle(assistants: string[] = ["hob"]): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await hob.runtime.channels.idle();
    for (const id of assistants) await hob.runtime.router.waitIdle(id);
    await new Promise((done) => setTimeout(done, 20));
  }
}

function addAssistant(id: string, name: string) {
  const base = hob.runtime.store.assistant("hob")!;
  hob.runtime.store.saveAssistant({ ...base, id, name, primary: false, pinned: false, notify: true });
}

function subscribePush() {
  hob.runtime.push.subscribe({ endpoint: "https://push.example/dev-1", keys: { p256dh: "k1", auth: "a1" } }, "测试手机");
}

describe("定时任务指定聊天线路（routine.channel）", () => {
  it("上次在网页说话，到点回复、notify 输出、任务结果、检查失败提示都发到指定线路（含借用带名字），网页推送让路", async () => {
    const pushed: string[] = [];
    const { fake, lineId } = await setup(FULL, async () => { pushed.push("push"); });
    subscribePush();
    addAssistant("ops", "灯塔");
    // 两个对话都在网页上说过话
    hob.runtime.channels.onWeb({ kind: "assistant", assistantId: "hob" });
    hob.runtime.channels.onWeb({ kind: "assistant", assistantId: "ops" });

    // 1) 到点回复：由没接线路的「灯塔」借用 lineId 发出，并告知模型会发到哪
    const rt = hob.runtime.routines.create({
      assistantId: "ops",
      name: "早报",
      instruction: "汇报今日值班摘要",
      schedules: ["0 8 * * *"],
      channel: lineId,
    });
    let promptSeen = "";
    hob.faux.setResponses([
      (ctx) => {
        const last = ctx.messages.at(-1);
        promptSeen = typeof last?.content === "string" ? last.content : last?.content.map((p) => (p.type === "text" ? p.text : "")).join("\n") ?? "";
        return fauxAssistantMessage([fauxText("今天一切平稳，无告警。")]);
      },
    ]);
    await hob.runtime.routines.runNow(rt.id);
    await settle(["hob", "ops"]);

    expect(promptSeen).toContain("你这一轮的回复会发到用户的 纸鹤");
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.text).toContain("「灯塔」：");
    expect(fake.sent[0]!.text).toContain("今天一切平稳，无告警。");
    // 网页对话里照旧有，且网页推送让路
    expect(hob.runtime.router.items("ops", { limit: 20 }).items.some((i) => i.kind === "assistant" && i.text.includes("今天一切平稳"))).toBe(true);
    expect(pushed).toHaveLength(0);

    // 2) then=notify 检查脚本输出发到指定线路，网页推送让路
    fake.sent.length = 0;
    const rtNotify = hob.runtime.routines.create({
      assistantId: "ops",
      name: "价格提醒",
      instruction: "提醒",
      schedules: ["*/10 * * * *"],
      channel: lineId,
      check: { script: "echo '有新价格变动：¥199'", then: "notify" },
    });
    await hob.runtime.routines.runNow(rtNotify.id);
    await settle(["hob", "ops"]);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.text).toContain("「灯塔」：");
    expect(fake.sent[0]!.text).toContain("有新价格变动：¥199");
    expect(pushed).toHaveLength(0);

    // 3) 检查失败提示发到指定线路
    fake.sent.length = 0;
    const rtFail = hob.runtime.routines.create({
      assistantId: "ops",
      name: "坏检查",
      instruction: "检查",
      schedules: ["*/10 * * * *"],
      channel: lineId,
      check: { script: "echo boom >&2; exit 1", then: "notify" },
    });
    await hob.runtime.routines.runNow(rtFail.id);
    await settle(["hob", "ops"]);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.text).toContain("「灯塔」：");
    expect(fake.sent[0]!.text).toContain("坏检查");
    expect(fake.sent[0]!.text).toContain("检查未成功");

    // 4) 定时任务派出的后台任务做完以后那一轮也发到指定线路
    fake.sent.length = 0;
    let routerCalls = 0;
    hob.faux.setResponses([
      (ctx) => {
        const isWorker = ctx.tools?.some((tool) => tool.name === "report");
        if (isWorker) return fauxAssistantMessage([fauxToolCall("report", { outcome: "done", summary: "本月账单共 320 元。" })], { stopReason: "toolUse" });
        routerCalls += 1;
        if (routerCalls === 1) return fauxAssistantMessage([fauxToolCall("start_job", { title: "拉取账单", note: "拉取本月账单并汇总" })], { stopReason: "toolUse" });
        if (routerCalls === 2) return fauxAssistantMessage([fauxText("NO_REPLY")]);
        return fauxAssistantMessage([fauxText("账单整理好了：本月共 320 元。")]);
      },
      (ctx) => {
        const isWorker = ctx.tools?.some((tool) => tool.name === "report");
        if (isWorker) return fauxAssistantMessage([fauxToolCall("report", { outcome: "done", summary: "本月账单共 320 元。" })], { stopReason: "toolUse" });
        routerCalls += 1;
        if (routerCalls === 2) return fauxAssistantMessage([fauxText("NO_REPLY")]);
        return fauxAssistantMessage([fauxText("账单整理好了：本月共 320 元。")]);
      },
      (ctx) => {
        const isWorker = ctx.tools?.some((tool) => tool.name === "report");
        if (isWorker) return fauxAssistantMessage([fauxToolCall("report", { outcome: "done", summary: "本月账单共 320 元。" })], { stopReason: "toolUse" });
        routerCalls += 1;
        if (routerCalls === 2) return fauxAssistantMessage([fauxText("NO_REPLY")]);
        return fauxAssistantMessage([fauxText("账单整理好了：本月共 320 元。")]);
      },
      (ctx) => {
        const isWorker = ctx.tools?.some((tool) => tool.name === "report");
        if (isWorker) return fauxAssistantMessage([fauxToolCall("report", { outcome: "done", summary: "本月账单共 320 元。" })], { stopReason: "toolUse" });
        return fauxAssistantMessage([fauxText("账单整理好了：本月共 320 元。")]);
      },
      fauxAssistantMessage([fauxText("账单整理好了：本月共 320 元。")]),
    ]);
    await hob.runtime.routines.runNow(rt.id);
    await hob.runtime.jobs.waitIdle();
    await waitFor(() => fake.sent.some((m) => m.text.includes("账单整理好了")));
    await settle(["hob", "ops"]);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.text).toContain("「灯塔」：");
    expect(fake.sent[0]!.text).toContain("账单整理好了：本月共 320 元。");
    expect(pushed).toHaveLength(0);
  }, 30_000);

  it("到点那一轮回 NO_REPLY 时不向指定线路发任何消息", async () => {
    const { fake, lineId } = await setup(FULL);
    hob.runtime.channels.onWeb({ kind: "assistant", assistantId: "hob" });
    const rt = hob.runtime.routines.create({
      assistantId: "hob",
      name: "静默巡检",
      instruction: "没事就不要说话",
      schedules: ["0 9 * * *"],
      channel: lineId,
    });
    hob.faux.setResponses([fauxAssistantMessage([fauxText("NO_REPLY")])]);
    await hob.runtime.routines.runNow(rt.id);
    await settle();
    expect(fake.sent).toHaveLength(0);
  }, 20_000);

  it("线路停用或删除后退回对话原规则、留一行灰字提示，不改 routine.channel；删线路确认卡列出几个定时在用", async () => {
    const { fake, lineId } = await setup(FULL);
    hob.runtime.channels.onWeb({ kind: "assistant", assistantId: "hob" });
    const rt = hob.runtime.routines.create({
      assistantId: "hob",
      name: "午报",
      instruction: "汇报进展",
      schedules: ["0 12 * * *"],
      channel: lineId,
    });

    // 删线路确认卡列出定时任务数量
    const area = SETTINGS_AREAS.find((item) => item.id === "channels")!;
    const confirmResult = await area.update!({ runtime: hob.runtime, assistantId: "hob" }, { id: lineId, remove: true });
    expect(confirmResult.confirm?.lines.join("\n")).toContain("1 个定时任务");

    // 停用线路后运行：退回网页（不发到聊天软件），留灰字提示，routine.channel 保持不变
    await hob.runtime.channels.updateLine(lineId, { disabled: true });
    hob.faux.setResponses([fauxAssistantMessage([fauxText("午间进展已整理。")])]);
    await hob.runtime.routines.runNow(rt.id);
    await settle();
    expect(fake.sent).toHaveLength(0);
    expect(hob.runtime.store.routine(rt.id)?.channel).toBe(lineId);
    const itemsAfterDisable = hob.runtime.router.items("hob", { limit: 20 }).items;
    expect(itemsAfterDisable.some((item) => item.kind === "note" && item.text.includes("已停用"))).toBe(true);

    // 删除线路后运行：同样退回原规则，留灰字提示，routine.channel 保持不变
    await hob.runtime.channels.deleteLine(lineId);
    hob.faux.setResponses([fauxAssistantMessage([fauxText("再次汇报。")])]);
    await hob.runtime.routines.runNow(rt.id);
    await settle();
    expect(hob.runtime.store.routine(rt.id)?.channel).toBe(lineId);
    const itemsAfterDelete = hob.runtime.router.items("hob", { limit: 20 }).items;
    expect(itemsAfterDelete.some((item) => item.kind === "note" && item.text.includes("已删除"))).toBe(true);
  }, 20_000);

  it("create_routine / update_routine 工具和 POST/PATCH /api/routines 校验 channel 并返回回话时限事实", async () => {
    const { lineId } = await setup({ ...FULL, replyHours: 24 });
    // 再建一条未配对的线路
    const unpaired = await hob.runtime.channels.createLine("fake", { token: "good-token" });

    const tools = buildRouterTools(hob.runtime, "hob");
    const createTool = tools.find((tool) => tool.name === "create_routine")!;
    const updateTool = tools.find((tool) => tool.name === "update_routine")!;

    // 传不存在的线路报错并列出可用线路
    const badRes = await createTool.execute("t1", { name: "测试", instruction: "做", schedules: ["0 9 * * *"], channel: "ln-nope" });
    expect(badRes.isError).toBe(true);
    expect(badRes.content[0].text).toContain("没有这条线路");
    expect(badRes.content[0].text).toContain(lineId);

    // 传未配对的线路报错
    const unpairedRes = await createTool.execute("t2", { name: "测试", instruction: "做", schedules: ["0 9 * * *"], channel: unpaired.id });
    expect(unpairedRes.isError).toBe(true);
    expect(unpairedRes.content[0].text).toContain("还没有配对");

    // 创建每周一次的定时任务（间隔 > 24h）：返回发往目标和回话时限事实
    const okRes = await createTool.execute("t3", { name: "周报", instruction: "发周报", schedules: ["0 9 * * 1"], channel: lineId });
    expect(okRes.isError).toBeFalsy();
    expect(okRes.content[0].text).toContain("纸鹤");
    expect(okRes.content[0].text).toContain("24 小时回话时限");
    expect(okRes.content[0].text).toContain("间隔超过了 24 小时");

    const created = hob.runtime.store.routines().find((r) => r.name === "周报")!;
    expect(created.channel).toBe(lineId);

    // update_routine 传 null 清除 channel
    const clearRes = await updateTool.execute("t4", { routineId: created.id, channel: null });
    expect(clearRes.isError).toBeFalsy();
    expect(clearRes.content[0].text).toContain("改回跟随对话");
    expect(hob.runtime.store.routine(created.id)?.channel).toBeUndefined();

    // HTTP 接口 POST/PATCH 同样校验并支持 null 清掉
    const app = createApp(hob.runtime, { home: hob.home });
    const login = await app.request("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "test" }) });
    const headers = { cookie: login.headers.get("set-cookie")!.split(";")[0]!, "content-type": "application/json" };
    const postBad = await app.request("/api/routines", {
      method: "POST",
      headers,
      body: JSON.stringify({ assistantId: "hob", name: "接口测", instruction: "查", schedules: ["0 9 * * *"], channel: unpaired.id }),
    });
    expect(postBad.status).toBe(400);

    const postOk = await app.request("/api/routines", {
      method: "POST",
      headers,
      body: JSON.stringify({ assistantId: "hob", name: "接口测", instruction: "查", schedules: ["0 9 * * *"], channel: lineId }),
    });
    expect(postOk.status).toBe(200);
    const { routine: httpRoutine } = await postOk.json() as { routine: { id: string; channel?: string } };
    expect(httpRoutine.channel).toBe(lineId);

    const patchClear = await app.request(`/api/routines/${httpRoutine.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ channel: null }),
    });
    expect(patchClear.status).toBe(200);
    const { routine: patched } = await patchClear.json() as { routine: { channel?: string } };
    expect(patched.channel).toBeUndefined();
  }, 20_000);
});
