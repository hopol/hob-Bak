// send_to_channel 工具、借用线路（发消息/引用回复/直接说话带事实/解绑后引用/网页接管）、离线暂存、拒收补推送与回话时限。
// 每条都跑两遍：内置平台一遍，插件通道一遍。
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { messengerPlatform } from "../src/channels/messenger.ts";
import { channelDeclaration } from "../src/channels/plugin.ts";
import type { ChannelCapabilities, ChannelConnection } from "../src/channels/types.ts";
import { weixinPlatform } from "../src/channels/weixin.ts";
import { whatsappPlatform } from "../src/channels/whatsapp.ts";
import { buildRouterTools } from "../src/router-tools.ts";
import { FULL, fakePlatform } from "./channel-fake.ts";
import { makeHob, waitFor, type TestHob } from "./helpers.ts";

let hob: TestHob;
let plugin = false;

afterEach(async () => {
  if (hob) {
    await hob.runtime.channels.stop();
    hob.close();
  }
  vi.restoreAllMocks();
});

async function setup(
  capabilities: ChannelCapabilities = FULL,
  options: { connection?: Partial<ChannelConnection>; extraCapabilities?: ChannelCapabilities; pushSender?: () => Promise<void> } = {},
) {
  const fake = fakePlatform(capabilities, { connection: options.connection, plugin });
  const platforms = [fake.platform];
  let second: ReturnType<typeof fakePlatform> | undefined;
  if (options.extraCapabilities) {
    second = fakePlatform(options.extraCapabilities, { platform: { id: "fake2", name: "青鸟" }, plugin });
    platforms.push(second.platform);
  }
  hob = makeHob({}, {
    memory: "off",
    channels: { platforms },
    ...(options.pushSender ? { pushSender: options.pushSender } : {}),
  });
  const { channels } = hob.runtime;
  await channels.start();
  const { id } = await channels.createLine("fake", { token: "good-token" });
  fake.say(channels.store.line(id)!.pairing!.code);
  await settle();
  fake.sent.length = 0;
  return { fake, second, lineId: id };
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

describe("平台回话时限能力（replyHours）", () => {
  it("微信、WhatsApp、Messenger 声明 24 小时回话时限；插件声明校验 replyHours", () => {
    expect(weixinPlatform().capabilities.replyHours).toBe(24);
    expect(whatsappPlatform().capabilities.replyHours).toBe(24);
    expect(messengerPlatform().capabilities.replyHours).toBe(24);

    const valid = channelDeclaration({
      extensions: { "com.hob.plugins": { channel: { capabilities: { maxText: 2000, replyHours: 24 } } } },
    });
    expect(valid?.capabilities.replyHours).toBe(24);

    for (const bad of [0, -12, "24", Number.NaN]) {
      expect(() => channelDeclaration({
        extensions: { "com.hob.plugins": { channel: { capabilities: { maxText: 2000, replyHours: bad } } } },
      })).toThrow(/replyHours/);
    }
  });
});

describe.each([["内置平台", false], ["插件带来的平台", true]])("%s", (_kind, through) => {
  beforeEach(() => { plugin = through; });

  it("没有已配对可用线路时不列出 send_to_channel；有线路时列出并说明回话时限且不写在线状态", async () => {
    const fake = fakePlatform({ ...FULL, replyHours: 24 }, { plugin });
    hob = makeHob({}, { memory: "off", channels: { platforms: [fake.platform] } });
    await hob.runtime.channels.start();
    expect(buildRouterTools(hob.runtime, "hob").some((tool) => tool.name === "send_to_channel")).toBe(false);

    const { id } = await hob.runtime.channels.createLine("fake", { token: "good-token" });
    // 未配对时不列出
    expect(buildRouterTools(hob.runtime, "hob").some((tool) => tool.name === "send_to_channel")).toBe(false);

    fake.say(hob.runtime.channels.store.line(id)!.pairing!.code);
    await settle();

    const tool = buildRouterTools(hob.runtime, "hob").find((item) => item.name === "send_to_channel")!;
    expect(tool).toBeDefined();
    const channelDesc = (tool.parameters as { properties: { channel: { description: string } } }).properties.channel.description;
    expect(channelDesc).toContain(id);
    expect(channelDesc).toContain("纸鹤");
    expect(channelDesc).toContain("用户最近 24 小时在那边说过话才发得到");
    expect(channelDesc).not.toMatch(/在线|离线|连接中/);

    // 停用后不再列出
    await hob.runtime.channels.updateLine(id, { disabled: true });
    expect(buildRouterTools(hob.runtime, "hob").some((item) => item.name === "send_to_channel")).toBe(false);
  }, 20_000);

  it("用户在网页说话后，助手调用 send_to_channel 仍发到聊天软件并带文件和卡片，发成功不推网页推送，回 NO_REPLY 不挂 👀", async () => {
    const pushed: string[] = [];
    const { fake, lineId } = await setup(FULL, {
      pushSender: async () => { pushed.push("push"); },
    });
    subscribePush();
    // 用户在网页上说话
    hob.runtime.channels.onWeb({ kind: "assistant", assistantId: "hob" });
    const filePath = join(hob.home, "assistants", "hob", "work", "summary.txt");
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, "本周摘要内容", "utf8");

    hob.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("send_to_channel", { text: "早报已准备好\n\n<card title=\"概览\"><stat label=\"进度\" value=\"100%\" /></card>", files: ["summary.txt"] })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("NO_REPLY")]),
    ]);

    const userItem = await hob.runtime.router.send("hob", { text: "把早报和摘要发到我的纸鹤" });
    await settle();

    // 聊天软件收到正文消息和文件消息
    expect(fake.sent.length).toBeGreaterThanOrEqual(2);
    expect(fake.sent.some((m) => m.text.includes("早报已准备好"))).toBe(true);
    expect(fake.sent.some((m) => m.file?.name === "summary.txt")).toBe(true);
    // 对话里留下助手条目并标了平台 via
    const items = hob.runtime.router.items("hob", { limit: 20 }).items;
    const sentAssistant = items.find((item) => item.kind === "assistant" && item.text.includes("早报已准备好"));
    expect(sentAssistant?.via).toBe("fake");
    expect(sentAssistant?.viaLine).toBe(lineId);
    // 不推网页推送
    expect(pushed).toHaveLength(0);
    // 用户消息没有被挂 👀
    const refreshedUser = items.find((item) => item.id === userItem.id);
    expect(refreshedUser?.kind === "user" ? refreshedUser.reactions : undefined).toBeUndefined();
  }, 20_000);

  it("没接线路的助手借用线路发送带「名字」：，引用回复回到它并带名字，直接说话回到绑定对话且 now 块带借用事实，网页说话后留在网页", async () => {
    const { fake, lineId } = await setup(FULL);
    addAssistant("ops", "灯塔");

    // 用户先在纸鹤里跟主助手说一句
    hob.faux.setResponses([fauxAssistantMessage([fauxText("收到。")])]);
    fake.say("你好");
    await settle();
    fake.sent.length = 0;

    // 没接线路的「灯塔」调用 send_to_channel 借用这条线路发消息
    const opsTool = buildRouterTools(hob.runtime, "ops").find((tool) => tool.name === "send_to_channel")!;
    const res = await opsTool.execute("tc-1", { text: "备份已全部完成，耗时 3 分钟。", channel: lineId });
    expect(res.content[0].text).toContain("已发到");
    await settle(["hob", "ops"]);

    expect(fake.sent).toHaveLength(1);
    const borrowedMsg = fake.sent[0]!;
    expect(borrowedMsg.text).toContain("「灯塔」：");
    expect(borrowedMsg.text).toContain("备份已全部完成，耗时 3 分钟。");
    expect(borrowedMsg.chat.chatId).toBe("chat-1");

    // 1) 用户直接说话（不引用）：交给线路绑定的主助手，且交给模型的 now 块里有刚才「灯塔」发的事实
    let hobPrompt = "";
    hob.faux.setResponses([
      (ctx) => {
        const last = ctx.messages.at(-1);
        hobPrompt = typeof last?.content === "string" ? last.content : last?.content.map((p) => (p.type === "text" ? p.text : "")).join("\n") ?? "";
        return fauxAssistantMessage([fauxText("看到了，灯塔刚报备份完成了。")]);
      },
    ]);
    fake.say("刚才那个备份没问题吧？");
    await settle(["hob", "ops"]);
    expect(hobPrompt).toContain("别的对话借这条线路发过");
    expect(hobPrompt).toContain("「灯塔」");
    expect(hobPrompt).toContain("备份已全部完成");
    expect(fake.sent.at(-1)!.text).toContain("看到了，灯塔刚报备份完成了");

    // 2) 用户引用「灯塔」那条消息回复：交给灯塔，灯塔的回复回到同一聊天且带「灯塔」：
    fake.sent.length = 0;
    let opsPrompt = "";
    hob.faux.setResponses([
      (ctx) => {
        const last = ctx.messages.at(-1);
        opsPrompt = typeof last?.content === "string" ? last.content : last?.content.map((p) => (p.type === "text" ? p.text : "")).join("\n") ?? "";
        return fauxAssistantMessage([fauxText("一共 42 GB，全部校验通过。")]);
      },
    ]);
    fake.say("备份多大？", { replyTo: borrowedMsg.id });
    await settle(["hob", "ops"]);
    expect(opsPrompt).toContain("用户在 纸鹤 的私聊里发来这条");
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.text).toContain("「灯塔」：");
    expect(fake.sent[0]!.text).toContain("一共 42 GB");
    // 借用回复生效期间 takesPush 也为 true
    expect(hob.runtime.channels.takesPush("assistant:ops")).toBe(true);

    // 3) 线路解绑以后，再引用旧的借用消息：对话还在就照样交给灯塔
    hob.runtime.channels.bindLine(lineId, null);
    fake.sent.length = 0;
    hob.faux.setResponses([fauxAssistantMessage([fauxText("保留 30 天。")])]);
    fake.say("留多久？", { replyTo: borrowedMsg.id });
    await settle(["hob", "ops"]);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.text).toContain("「灯塔」：");
    expect(fake.sent[0]!.text).toContain("保留 30 天");

    // 4) 用户在网页上对灯塔说话后，回答留在网页，不再发到聊天软件
    fake.sent.length = 0;
    hob.runtime.channels.onWeb({ kind: "assistant", assistantId: "ops" });
    expect(hob.runtime.channels.takesPush("assistant:ops")).toBe(false);
    hob.faux.setResponses([fauxAssistantMessage([fauxText("好的，留在网页说。")])]);
    await hob.runtime.router.send("ops", { text: "切回网页吧" });
    await settle(["hob", "ops"]);
    expect(fake.sent).toHaveLength(0);
  }, 25_000);

  it("点击借用发出的交互卡片按钮，结果交给发的那个对话且回答回到聊天带名字", async () => {
    const { fake, lineId } = await setup(FULL);
    addAssistant("ops", "灯塔");
    hob.runtime.channels.onWeb({ kind: "assistant", assistantId: "ops" });

    const opsTool = buildRouterTools(hob.runtime, "ops").find((tool) => tool.name === "send_to_channel")!;
    const cardMd = '确认执行清理吗？\n\n<card title="清理确认"><button id="go" type="primary">确认清理</button></card>';
    const res = await opsTool.execute("tc-card", { text: cardMd, channel: lineId });
    expect(res.content[0].text).toContain("已发到");
    await settle(["hob", "ops"]);

    expect(fake.sent.some((m) => m.buttons?.flat().some((b) => b.label === "确认清理"))).toBe(true);
    const before = fake.sent.length;

    hob.faux.setResponses([fauxAssistantMessage([fauxText("已按确认执行清理。")])]);
    fake.press("确认清理");
    await settle(["hob", "ops"]);
    expect(fake.sent.slice(before).some((m) => m.text.includes("「灯塔」：") && m.text.includes("已按确认执行清理"))).toBe(true);
  }, 20_000);

  it("群借用线路发送带群名和成员名；支持 identity 的平台走 speaker", async () => {
    const { fake, second, lineId } = await setup(FULL, { extraCapabilities: { ...FULL, identity: true } });
    addAssistant("ops", "灯塔");
    const group = hob.runtime.groups.create({ name: "运维群", purpose: "值班", ownerId: "hob", members: ["hob", "ops"] });

    // 绑定第二条支持 identity 的线路并配对
    const line2 = await hob.runtime.channels.createLine("fake2", { token: "good-token" });
    second!.say(hob.runtime.channels.store.line(line2.id)!.pairing!.code);
    await settle();
    second!.sent.length = 0;

    // 群里成员灯塔发到普通线路（无 identity）
    const groupTools = buildRouterTools(hob.runtime, "ops", { groupId: group.id });
    const sendTool = groupTools.find((tool) => tool.name === "send_to_channel")!;
    await sendTool.execute("tc-g1", { text: "值班交接完毕", channel: lineId });
    await settle();
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.text).toContain("「运维群 · 灯塔」：");

    // 发到支持 identity 的线路
    await sendTool.execute("tc-g2", { text: "第二条线路测试", channel: line2.id });
    await settle();
    expect(second!.sent).toHaveLength(1);
    expect(second!.sent[0]!.speaker?.name).toBe("运维群 · 灯塔");
    expect(second!.sent[0]!.text).not.toContain("「运维群 · 灯塔」：");
  }, 20_000);

  it("线路没连上时先存着、返回说明，连上后再发出", async () => {
    const { fake, lineId } = await setup(FULL);
    fake.line.status({ state: "error", detail: "网络断开" });
    await settle();

    const tool = buildRouterTools(hob.runtime, "hob").find((item) => item.name === "send_to_channel")!;
    const res = await tool.execute("tc-off", { text: "离线期间的重要消息", channel: lineId });
    expect(res.content[0].text).toContain("没连上");
    expect(res.content[0].text).toContain("已存着");
    expect(fake.sent).toHaveLength(0);

    // 重新连上后自动发出
    fake.line.status({ state: "online" });
    await waitFor(() => fake.sent.some((m) => m.text.includes("离线期间的重要消息")));
    expect(fake.sent).toHaveLength(1);
  }, 20_000);

  it("平台拒收时返回原因并补发一次手机推送（即便对话另接了在线线路）", async () => {
    const pushed: string[] = [];
    const { second } = await setup(FULL, {
      extraCapabilities: FULL,
      pushSender: async () => { pushed.push("push"); },
    });
    subscribePush();
    // hob 已经接着在线的 line1，再配一条会拒收的 line2
    const line2 = await hob.runtime.channels.createLine("fake2", { token: "good-token" });
    second!.say(hob.runtime.channels.store.line(line2.id)!.pairing!.code);
    await settle();
    second!.sent.length = 0;
    second!.quota = 0; // 模拟平台 24 小时窗外拒收（later）

    const tool = buildRouterTools(hob.runtime, "hob").find((item) => item.name === "send_to_channel")!;
    const res = await tool.execute("tc-fail", { text: "超时拒收测试", channel: line2.id });
    expect(res.content[0].text).toContain("你先说句话");
    expect(res.content[0].text).toContain("已给用户的手机发了推送");
    await waitFor(() => pushed.length === 1);
    expect(pushed).toHaveLength(1);
  }, 20_000);
});
