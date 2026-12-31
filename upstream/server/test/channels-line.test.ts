// LINE：对着假的 Messaging API 服务器和真实 Hob 路由跑，覆盖卡片 postback、长文拆分、replyToken 50 秒/群隔离、签名临时文件地址安全与状态上限。
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { linePlatform } from "../src/channels/line.ts";
import { createApp } from "../src/http.ts";
import { checkContent } from "./channel-check.ts";
import { makeHob, text, type MakeHobOptions, type TestHob } from "./helpers.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const TOKEN = "LINE_CHANNEL_ACCESS_TOKEN_GOOD";
const SECRET = "line-channel-secret-987654";
const BOT_ID = "U_BOT_LINE";
const USER = "U_LIN";
const OTHER = "U_OTHER";
const GROUP = "C_GROUP_1";

interface Call {
  method: string;
  path: string;
  body: any;
  headers: Record<string, string | string[] | undefined>;
  sentIds?: string[];
}

const sign = (body: string, secret = SECRET) => createHmac("sha256", secret).update(body).digest("base64");

function checkLineMessages(messages: any[]): void {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 5) {
    throw new Error(`invalid messages count: ${messages?.length}`);
  }
  for (const m of messages) {
    if (m.type === "text") {
      if (!m.text || m.text.length > 5000) throw new Error("text too long");
    } else if (m.type === "template") {
      if (!m.altText || m.altText.length > 400) throw new Error("altText too long");
      if (!m.template?.text || m.template.text.length > 160) throw new Error(`template text too long: ${m.template?.text?.length}`);
      if (!Array.isArray(m.template.actions) || m.template.actions.length > 4) throw new Error("too many template actions");
      for (const a of m.template.actions) {
        if (!a.label || a.label.length > 20) throw new Error(`template label too long: ${a.label}`);
        if (a.type === "postback" && String(a.data ?? "").length > 300) throw new Error("postback data too long");
      }
    } else if (m.type === "flex") {
      if (!m.altText || m.altText.length > 400) throw new Error("flex altText too long");
    } else if (m.type === "image") {
      if (!m.originalContentUrl || !m.previewImageUrl) throw new Error("missing image url");
    }
  }
}

function fakeLine() {
  const calls: Call[] = [];
  let server: Server;
  let seq = 1000;

  const fake = {
    calls,
    url: "",
    drop: 0,
    reply: {} as Record<string, (call: Call) => { status?: number; body: unknown; headers?: Record<string, string> } | undefined>,
    sentCalls: () => calls.filter((c) => c.path === "/v2/bot/message/reply" || c.path === "/v2/bot/message/push"),
    start: async () => {
      server = createServer((req, res) => {
        const parts: Buffer[] = [];
        req.on("data", (chunk) => parts.push(chunk));
        req.on("end", () => {
          const raw = Buffer.concat(parts);
          const url = new URL(req.url!, "http://127.0.0.1");
          const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
            res.writeHead(status, { "content-type": "application/json", ...headers });
            res.end(JSON.stringify(body));
          };

          if (req.headers.authorization !== `Bearer ${TOKEN}`) {
            return send(401, { message: "Authentication failed." });
          }
          if (fake.drop > 0 && req.method === "POST") {
            fake.drop -= 1;
            req.socket.destroy();
            return;
          }

          if (req.method === "GET" && /^\/v2\/bot\/message\/[^/]+\/content$/.test(url.pathname)) {
            calls.push({ method: "GET", path: url.pathname, body: undefined, headers: req.headers });
            res.writeHead(200, { "content-type": "image/png", "content-length": String(PNG.length) });
            res.end(PNG);
            return;
          }

          const body = raw.length ? JSON.parse(raw.toString()) : {};
          const call: Call = { method: req.method!, path: url.pathname, body, headers: req.headers };
          const custom = fake.reply[url.pathname]?.(call);
          if (custom) {
            calls.push(call);
            return send(custom.status ?? 200, custom.body, custom.headers);
          }

          if (req.method === "GET" && url.pathname === "/v2/bot/info") {
            calls.push(call);
            return send(200, { userId: BOT_ID, displayName: "Hob LINE" });
          }
          if (req.method === "GET" && url.pathname === "/v2/bot/channel/webhook/endpoint") {
            calls.push(call);
            return send(200, { endpoint: "https://hob.example.test/api/channels/hook/ln-1", active: true });
          }
          if (req.method === "PUT" && url.pathname === "/v2/bot/channel/webhook/endpoint") {
            calls.push(call);
            return send(200, {});
          }
          if (req.method === "POST" && url.pathname === "/v2/bot/channel/webhook/test") {
            calls.push(call);
            return send(200, { success: true, statusCode: 200, reason: "OK" });
          }
          if (req.method === "POST" && (url.pathname === "/v2/bot/message/reply" || url.pathname === "/v2/bot/message/push")) {
            try {
              checkLineMessages(body.messages);
            } catch (error) {
              calls.push(call);
              return send(400, { message: (error as Error).message });
            }
            const sentMessages = (body.messages as any[]).map(() => ({ id: String(++seq) }));
            call.sentIds = sentMessages.map((m) => m.id);
            calls.push(call);
            return send(200, { sentMessages });
          }

          calls.push(call);
          send(404, { message: `unknown ${url.pathname}` });
        });
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    stop: () => new Promise<void>((done) => {
      server.closeAllConnections();
      server.close(() => done());
    }),
  };
  return fake;
}

let fake: ReturnType<typeof fakeLine>;
let hob: TestHob | undefined;
let evtSeq = 1;

beforeEach(async () => {
  fake = fakeLine();
  await fake.start();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await hob?.runtime.channels.stop();
  hob?.close();
  hob = undefined;
  await fake.stop();
});

async function until(check: () => unknown, seconds = 3): Promise<void> {
  for (let tries = 0; !check(); tries += 1) {
    if (tries > seconds * 100) throw new Error(`等不到：${check}\n${JSON.stringify(fake.calls.map((c) => [c.method, c.path])).slice(0, 1500)}`);
    await new Promise((done) => setTimeout(done, 10));
  }
  await new Promise((done) => setTimeout(done, 60)); // 假服务器先收到，Hob 拿到回应才记下这条的编号
}

async function pushEvents(lineId: string, events: object[]) {
  const payload = JSON.stringify({ destination: BOT_ID, events });
  return hob!.runtime.channels.webhook(lineId, {
    method: "POST",
    path: "",
    query: {},
    headers: { "x-line-signature": sign(payload) },
    body: payload,
  });
}

async function setup(options: { hob?: MakeHobOptions; publicUrl?: string | null; now?: () => number } = {}): Promise<string> {
  hob = makeHob({}, {
    memory: "off",
    ...options.hob,
    channels: { platforms: [linePlatform(fake.url)], ...(options.now ? { now: options.now } : {}) },
  });
  const { channels } = hob.runtime;
  if (options.publicUrl !== null) channels.setPublicUrl(options.publicUrl ?? "https://hob.example.test");
  await channels.start();
  const { id } = await channels.createLine("line", { token: TOKEN, secret: SECRET });
  if (options.publicUrl === null) return id;
  await until(() => channels.live(id)?.status.state === "online");
  const code = channels.store.line(id)!.pairing!.code;
  await pushEvents(id, [{
    type: "message",
    webhookEventId: `wh-${evtSeq++}`,
    replyToken: `rt-pair-${evtSeq}`,
    timestamp: Date.now(),
    source: { type: "user", userId: USER },
    message: { id: String(10000 + evtSeq), type: "text", text: code },
  }]);
  await until(() => channels.store.line(id)!.owner);
  channels.bindLine(id, { kind: "assistant", assistantId: "hob" });
  await channels.idle();
  fake.calls.length = 0;
  return id;
}

it("每张示例卡都放得下，不丢内容，按钮流程可走完", async () => {
  expect(await checkContent(linePlatform().capabilities)).toBeTruthy();
}, 60_000);

it("test 检查凭据与自动登记 Webhook；无公网地址报错；验签与 400/200 立即返回", async () => {
  const platform = linePlatform(fake.url);
  expect(await platform.test({ token: "", secret: SECRET })).toEqual({ ok: false, error: "请填写「Channel access token」。" });
  const bad = await platform.test({ token: "bad-line-token", secret: SECRET });
  expect(bad.ok).toBe(false);
  expect(JSON.stringify(bad)).not.toContain("bad-line-token");

  const ok = await platform.test({ token: TOKEN, secret: SECRET });
  expect(ok).toMatchObject({ ok: true, botName: "Hob LINE" });

  // 无公网地址时明确报错
  const noUrlId = await setup({ publicUrl: null });
  expect(hob!.runtime.channels.lineView(noUrlId).status.state).toBe("error");
  await hob!.runtime.channels.stop();
  hob!.close();
  hob = undefined;

  // 有公网地址时自动登记 endpoint 并测试
  const id = await setup();
  expect(hob!.runtime.channels.live(id)?.status.state).toBe("online");

  // 签名错误 → 401
  const badSig = await hob!.runtime.channels.webhook(id, {
    method: "POST", path: "", query: {}, headers: { "x-line-signature": "wrong" }, body: "{\"events\":[]}",
  });
  expect(badSig.status).toBe(401);

  // 非法 JSON → 400
  const broken = "{not-json";
  const badJson = await hob!.runtime.channels.webhook(id, {
    method: "POST", path: "", query: {}, headers: { "x-line-signature": sign(broken) }, body: broken,
  });
  expect(badJson.status).toBe(400);

  // 处理报错也已先回 200，不致 500
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const inboundSpy = vi.spyOn(hob!.runtime.channels.inbox, "receive").mockRejectedValueOnce(new Error("boom"));
  const res = await pushEvents(id, [{
    type: "message",
    webhookEventId: `wh-err-${evtSeq++}`,
    timestamp: Date.now(),
    source: { type: "user", userId: USER },
    message: { id: String(20000 + evtSeq), type: "text", text: "触发错误" },
  }]);
  expect(res.status).toBe(200);
  await until(() => inboundSpy.mock.calls.length === 1);
  errSpy.mockRestore();
});

it("端到端卡片交互：postback 不带来源编号也能通过 data + state.refs 找回卡片（重启后仍可用）；replyTo 编号一致", async () => {
  const id = await setup();
  hob!.faux.setResponses([
    text('<card title="请假申请"><input name="days" label="天数" required /><button submit variant="primary">提交申请</button></card>'),
    text("请假申请已通过"),
    text("收到引用回复"),
  ]);
  // 关闭单卡网页以便在聊天内直接走按钮填写流程
  vi.spyOn(hob!.runtime.channels, "baseUrl").mockReturnValue(undefined);

  await pushEvents(id, [{
    type: "message",
    webhookEventId: `wh-${evtSeq++}`,
    replyToken: `rt-${evtSeq}`,
    timestamp: Date.now(),
    source: { type: "user", userId: USER },
    message: { id: "90001", type: "text", text: "我要请假" },
  }]);
  await until(() => fake.sentCalls().some((c) => c.body.messages.some((m: any) => m.type === "template")));

  const tplCall1 = fake.sentCalls().findLast((c) => c.body.messages.some((m: any) => m.type === "template"))!;
  const tpl1 = tplCall1.body.messages.find((m: any) => m.type === "template");
  const inputAction = tpl1.template.actions.find((a: any) => a.label.includes("天数"));
  expect(inputAction.type).toBe("postback");

  // 模拟重启后再点按钮：line.state.refs 持久化仍在
  await hob!.runtime.channels.startLine(id);
  await until(() => hob!.runtime.channels.live(id)?.status.state === "online");

  await pushEvents(id, [{
    type: "postback",
    webhookEventId: `wh-${evtSeq++}`,
    replyToken: `rt-${evtSeq}`,
    timestamp: Date.now(),
    source: { type: "user", userId: USER },
    postback: { data: inputAction.data },
  }]);
  await until(() => fake.sentCalls().some((c) => c.body.messages.some((m: any) => m.template?.text?.includes("天数") || m.text?.includes("天数"))));

  // 输入内容并点击提交
  const beforeFill = fake.sentCalls().length;
  await pushEvents(id, [{
    type: "message",
    webhookEventId: `wh-${evtSeq++}`,
    replyToken: `rt-${evtSeq}`,
    timestamp: Date.now(),
    source: { type: "user", userId: USER },
    message: { id: "90002", type: "text", text: "2天" },
  }]);
  await until(() => fake.sentCalls().slice(beforeFill).some((c) => c.body.messages.some((m: any) => m.type === "template")));

  const tplCall2 = fake.sentCalls().findLast((c) => c.body.messages.some((m: any) => m.type === "template"))!;
  const tpl2 = tplCall2.body.messages.find((m: any) => m.type === "template");
  const submitAction = tpl2.template.actions.find((a: any) => a.label === "提交申请");
  expect(submitAction).toBeTruthy();

  await pushEvents(id, [{
    type: "postback",
    webhookEventId: `wh-${evtSeq++}`,
    replyToken: `rt-${evtSeq}`,
    timestamp: Date.now(),
    source: { type: "user", userId: USER },
    postback: { data: submitAction.data },
  }]);
  await until(() => fake.sentCalls().some((c) => c.body.messages.some((m: any) => m.text?.includes("请假申请已通过"))));

  const cards = Object.values(hob!.runtime.store.cards());
  expect(cards[0]?.status).toBe("done");
  expect(cards[0]?.values?.days).toBe("2天");

  // 用助手回复的 sentMessages[0].id 作为 quotedMessageId 引用回复，验证编号一致
  const replyCall = fake.sentCalls().findLast((c) => c.body.messages.some((m: any) => m.text?.includes("请假申请已通过")))!;
  await pushEvents(id, [{
    type: "message",
    webhookEventId: `wh-quote-${evtSeq++}`,
    replyToken: `rt-${evtSeq}`,
    timestamp: Date.now(),
    source: { type: "user", userId: USER },
    message: { id: "90003", type: "text", text: "收到", quotedMessageId: replyCall.sentIds![0] },
  }]);
  await until(() => fake.sentCalls().some((c) => c.body.messages.some((m: any) => m.text?.includes("收到引用回复"))));
  const userItems = hob!.runtime.router.items("hob").items.filter((i) => i.kind === "user") as any[];
  expect(userItems.at(-1)?.quote?.text).toContain("请假申请已通过");
});

it("replyToken 规则：50 秒内首条走 reply、第二条起直走 push；超 50 秒直接 push 不试错；群里他人发言不顶掉上一人的 replyToken", async () => {
  let clock = 1_700_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  const id = await setup();
  const conn = hob!.runtime.channels.live(id)!.conn;

  // 1. 私聊收到消息：首条走 reply，同轮第二条直接走 push
  await pushEvents(id, [{
    type: "message",
    webhookEventId: `wh-r1-${evtSeq++}`,
    replyToken: "rt-fresh-1",
    timestamp: clock,
    source: { type: "user", userId: USER },
    message: { id: "91001", type: "text", text: "你好" },
  }]);
  await until(() => fake.sentCalls().length >= 1);
  // 清空本次测试调用，直接测试 conn.send 连续发两条
  fake.calls.length = 0;
  await pushEvents(id, [{
    type: "message",
    webhookEventId: `wh-r2-${evtSeq++}`,
    replyToken: "rt-fresh-2",
    timestamp: clock,
    source: { type: "user", userId: "U_DIRECT" },
    message: { id: "91002", type: "text", text: "触发记录" },
  }]);
  await new Promise((r) => setTimeout(r, 20));
  await conn.send({ chat: { chatId: "U_DIRECT" }, text: "第一条", blocks: [{ type: "text", spans: [{ text: "第一条" }] }] });
  await conn.send({ chat: { chatId: "U_DIRECT" }, text: "第二条", blocks: [{ type: "text", spans: [{ text: "第二条" }] }] });
  expect(fake.sentCalls().map((c) => c.path)).toEqual(["/v2/bot/message/reply", "/v2/bot/message/push"]);
  expect(fake.sentCalls()[0]!.body.replyToken).toBe("rt-fresh-2");

  // 没过期但平台说这个 replyToken 用不了：这条没有发出去，改走 push
  fake.calls.length = 0;
  fake.reply["/v2/bot/message/reply"] = () => ({ status: 400, body: { message: "Invalid reply token" } });
  await pushEvents(id, [{ type: "message", webhookEventId: `wh-r2b-${evtSeq++}`, replyToken: "rt-used", timestamp: clock, source: { type: "user", userId: "U_USED" }, message: { id: "91013", type: "text", text: "重新送来的" } }]);
  await new Promise((r) => setTimeout(r, 20));
  await conn.send({ chat: { chatId: "U_USED" }, text: "照样送到", blocks: [{ type: "text", spans: [{ text: "照样送到" }] }] });
  expect(fake.sentCalls().map((c) => c.path)).toEqual(["/v2/bot/message/reply", "/v2/bot/message/push"]);
  delete fake.reply["/v2/bot/message/reply"];

  // 2. 超过 50 秒：直接走 push，不先试 reply
  fake.calls.length = 0;
  await pushEvents(id, [{
    type: "message",
    webhookEventId: `wh-r3-${evtSeq++}`,
    replyToken: "rt-stale",
    timestamp: clock,
    source: { type: "user", userId: "U_STALE" },
    message: { id: "91003", type: "text", text: "等很久" },
  }]);
  await new Promise((r) => setTimeout(r, 20));
  clock += 51_000;
  await conn.send({ chat: { chatId: "U_STALE" }, text: "超时后发送", blocks: [{ type: "text", spans: [{ text: "超时后发送" }] }] });
  expect(fake.sentCalls().map((c) => c.path)).toEqual(["/v2/bot/message/push"]);

  // 3. 群里主人点名后，别人插话（未点名与点名）都不能拿走或顶掉上一个人的 replyToken
  fake.calls.length = 0;
  await pushEvents(id, [
    {
      type: "message",
      webhookEventId: `wh-g1-${evtSeq++}`,
      replyToken: "rt-group-owner",
      timestamp: clock,
      source: { type: "group", groupId: GROUP, userId: "U_OWNER_G" },
      message: { id: "91010", type: "text", text: "@Hob 查一下", mention: { mentionees: [{ index: 0, length: 4, userId: BOT_ID }] } },
    },
    {
      type: "message",
      webhookEventId: `wh-g2-${evtSeq++}`,
      replyToken: "rt-group-chatter",
      timestamp: clock + 1000,
      source: { type: "group", groupId: GROUP, userId: OTHER },
      message: { id: "91011", type: "text", text: "普通群聊插话" },
    },
    {
      type: "message",
      webhookEventId: `wh-g3-${evtSeq++}`,
      replyToken: "rt-group-other-mention",
      timestamp: clock + 2000,
      source: { type: "group", groupId: GROUP, userId: OTHER },
      message: { id: "91012", type: "text", text: "@Hob 我也问一句", mention: { mentionees: [{ index: 0, length: 4, userId: BOT_ID }] } },
    },
  ]);
  await new Promise((r) => setTimeout(r, 20));
  await conn.send({ chat: { chatId: GROUP }, text: "群里回复", blocks: [{ type: "text", spans: [{ text: "群里回复" }] }] });
  expect(fake.sentCalls()[0]!.path).toBe("/v2/bot/message/reply");
  expect(fake.sentCalls()[0]!.body.replyToken).toBe("rt-group-owner");
});

it("长文带按钮不截断、按钮名超长加「…」、Flex 5+ 按钮与链接按钮、月度额度与无编号报错、状态上限一批存一次", async () => {
  const id = await setup();
  const conn = hob!.runtime.channels.live(id)!.conn;

  // 1. 超过 160 字的 template 按钮消息 → 先发完整正文再发短模板，返回后者编号，按钮标签超 20 字以「…」结尾
  const longText = `开头-${"一二三四五六七八九十".repeat(25)}-结尾`;
  const longBtnLabel = "这是一个超过二十个字的按钮标题测试截断省略号";
  const sent = await conn.send({
    chat: { chatId: USER },
    text: longText,
    blocks: [{ type: "text", spans: [{ text: longText }] }],
    buttons: [[
      { label: longBtnLabel, token: "c1.ok" },
      { label: "查看文档", url: "https://example.com/doc" },
    ]],
  });
  const call = fake.sentCalls().at(-1)!;
  expect(call.body.messages).toHaveLength(2);
  expect(call.body.messages[0]).toEqual({ type: "text", text: longText });
  expect(call.body.messages[1].type).toBe("template");
  expect(call.body.messages[1].template.actions[0].label.length).toBe(20);
  expect(call.body.messages[1].template.actions[0].label.endsWith("…")).toBe(true);
  expect(call.body.messages[1].template.actions[1]).toEqual({ type: "uri", label: "查看文档", uri: "https://example.com/doc" });
  expect(sent.id).toBe(call.sentIds![1]);

  // 2. 5 个按钮走 Flex，且不支持 URI 的链接写入正文不丢失
  await conn.send({
    chat: { chatId: USER },
    text: "请选择操作",
    blocks: [{ type: "text", spans: [{ text: "请选择操作" }] }],
    buttons: [[
      { label: "一", token: "c2.1" },
      { label: "二", token: "c2.2" },
      { label: "三", token: "c2.3" },
      { label: "四", token: "c2.4" },
      { label: "五", token: "c2.5" },
      { label: "自定义协议", url: "custom://open/item" },
    ]],
  });
  const flexMsg = fake.sentCalls().at(-1)!.body.messages[0];
  expect(flexMsg.type).toBe("flex");
  expect(flexMsg.contents.body.contents[0].text).toContain("自定义协议：custom://open/item");

  // 3. 平台未返回 sentMessages[0].id → 照实报错
  fake.reply["/v2/bot/message/push"] = () => ({ status: 200, body: { sentMessages: [] } });
  await expect(conn.send({ chat: { chatId: USER }, text: "无编号", blocks: [{ type: "text", spans: [{ text: "无编号" }] }] })).rejects.toThrow("未返回消息编号");

  // 4. 月度额度用尽（429 monthly limit）直接报错不重试
  let quotaHits = 0;
  fake.reply["/v2/bot/message/push"] = () => {
    quotaHits += 1;
    return { status: 429, body: { message: "You have reached your monthly limit." } };
  };
  await expect(conn.send({ chat: { chatId: USER }, text: "超额", blocks: [{ type: "text", spans: [{ text: "超额" }] }] })).rejects.toThrow("月度消息额度已达上限");
  expect(quotaHits).toBe(1);

  // 5. 一批 550 条事件只存一次状态，seen 留 500
  delete fake.reply["/v2/bot/message/push"];
  const patchSpy = vi.spyOn(hob!.runtime.channels.store, "patchState");
  const bulk = Array.from({ length: 550 }, (_, i) => ({
    type: "message",
    webhookEventId: `wh-bulk-${i}`,
    timestamp: Date.now(),
    source: { type: "user", userId: `U_BULK_${i % 10}` },
    message: { id: String(50000 + i), type: "text", text: `hi-${i}` },
  }));
  expect((await pushEvents(id, bulk)).status).toBe(200);
  await until(() => patchSpy.mock.calls.length === 1);
  expect(patchSpy).toHaveBeenCalledTimes(1);
  expect((hob!.runtime.channels.store.state(id) as { seen: string[] }).seen).toHaveLength(500);
});

it("LINE 发图走短期文件地址：不登录可取、过期取不到、改一个字符取不到、不能列出别的文件、最多留 20 个", async () => {
  let clock = 1_700_000_000_000;
  const id = await setup({ now: () => clock });
  const app = createApp(hob!.runtime, { home: hob!.home });
  const conn = hob!.runtime.channels.live(id)!.conn;

  // 发送图片：拿到 /api/channels/hook/:id/_file/:token
  await conn.send({
    chat: { chatId: USER },
    text: "",
    blocks: [],
    file: { name: "chart.png", mime: "image/png", data: PNG },
  });
  const imgMsg = fake.sentCalls().at(-1)!.body.messages[0];
  expect(imgMsg.type).toBe("image");
  const parsedUrl = new URL(imgMsg.originalContentUrl);
  expect(parsedUrl.pathname).toMatch(new RegExp(`^/api/channels/hook/${id}/_file/[^/]+$`));

  // 1. 不带任何登录 Cookie 可以取出该文件
  const okRes = await app.request(parsedUrl.pathname);
  expect(okRes.status).toBe(200);
  expect(okRes.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await okRes.arrayBuffer()).equals(PNG)).toBe(true);

  // 2. 编号差一个字符就取不到
  const token = parsedUrl.pathname.split("/").at(-1)!;
  const flipChar = (str: string, idx: number) => `${str.slice(0, idx)}${str[idx] === "a" ? "b" : "a"}${str.slice(idx + 1)}`;
  expect((await app.request(`/api/channels/hook/${id}/_file/${flipChar(token, 0)}`)).status).toBe(404);
  // 换一条线路编号也取不到
  expect((await app.request(`/api/channels/hook/ln-other/_file/${token}`)).status).toBe(404);

  // 3. 不能列出别的文件
  for (const listPath of [
    `/api/channels/hook/${id}/_file`,
    `/api/channels/hook/${id}/_file/`,
    `/api/channels/hook/${id}/_file/${token}/extra`,
  ]) {
    expect((await app.request(listPath)).status).toBe(404);
  }

  // 4. 超过 10 分钟后过期取不到
  clock += 10 * 60_000 + 1;
  expect((await app.request(parsedUrl.pathname)).status).toBe(404);

  // 5. 最多留 20 个文件：连续放 25 个后，前 5 个被淘汰，后 20 个可取
  const hostedPaths: string[] = [];
  for (let i = 0; i < 25; i += 1) {
    const url = hob!.runtime.channels.hostFile(id, { name: `f${i}.png`, mime: "image/png", data: Buffer.from(`img-${i}`) })!;
    hostedPaths.push(new URL(url).pathname);
  }
  for (const dropped of hostedPaths.slice(0, 5)) {
    expect((await app.request(dropped)).status).toBe(404);
  }
  for (const kept of hostedPaths.slice(5)) {
    expect((await app.request(kept)).status).toBe(200);
  }

  // 6. 下载入站附件
  const chunks: Uint8Array[] = [];
  for await (const part of await conn.download!("99001")) chunks.push(part);
  expect(Buffer.concat(chunks).equals(PNG)).toBe(true);
});
