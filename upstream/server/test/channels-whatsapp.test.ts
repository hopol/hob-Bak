// WhatsApp：对着假的 Graph API 服务器跑，覆盖全流程卡片交互、排版、长文拆分、列表阈值、状态上限、域名限制与 24 小时规则。
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlatformError } from "../src/channels/net.ts";
import { whatsappPlatform } from "../src/channels/whatsapp.ts";
import { checkContent } from "./channel-check.ts";
import { makeHob, text, type MakeHobOptions, type TestHob } from "./helpers.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const PHONE_ID = "109876543210";
const TOKEN = "EAAG_GOOD_SYSTEM_USER_TOKEN";
const SECRET = "wa-app-secret-0123456789";
const USER = "15550001111";

interface Call {
  method: string;
  path: string;
  body: any;
  headers: Record<string, string | string[] | undefined>;
  sentId?: string;
}

const sign = (body: string, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

function checkOutbound(body: any): void {
  if (body.status === "read" || body.type === "reaction") return;
  if (body.type === "text") {
    if (!body.text?.body || body.text.body.length > 4096) throw new Error("text body invalid");
    return;
  }
  if (body.type === "interactive") {
    const ix = body.interactive;
    if (!ix?.body?.text || ix.body.text.length > 1024) throw new Error(`interactive body too long: ${ix?.body?.text?.length}`);
    if (ix.type === "button") {
      if (!Array.isArray(ix.action?.buttons) || ix.action.buttons.length === 0 || ix.action.buttons.length > 3) {
        throw new Error("invalid reply buttons count");
      }
      for (const b of ix.action.buttons) {
        if (!b.reply?.title || b.reply.title.length > 20) throw new Error(`button title too long: ${b.reply?.title}`);
      }
    } else if (ix.type === "list") {
      const rows = ix.action?.sections?.[0]?.rows ?? [];
      if (rows.length === 0 || rows.length > 10) throw new Error("invalid list rows count");
      for (const r of rows) {
        if (!r.title || r.title.length > 24) throw new Error(`list row title too long: ${r.title}`);
        if (r.description && r.description.length > 72) throw new Error(`list row description too long: ${r.description}`);
      }
    }
  }
}

function fakeWhatsApp() {
  const calls: Call[] = [];
  const uploadedMedia = new Map<string, Buffer>();
  let server: Server;
  let seq = 100;

  const fake = {
    calls,
    uploadedMedia,
    url: "",
    drop: 0,
    mediaMeta: {} as Record<string, { url: string; file_size?: number }>,
    reply: {} as Record<string, (call: Call) => { status?: number; body: unknown; headers?: Record<string, string> } | undefined>,
    sentMessages: () => calls.filter((c) => c.method === "POST" && c.path.endsWith("/messages") && c.body?.status !== "read" && c.body?.type !== "reaction"),
    readCalls: () => calls.filter((c) => c.method === "POST" && c.path.endsWith("/messages") && c.body?.status === "read"),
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

          if (url.pathname.startsWith("/download/")) {
            if (req.headers.authorization !== `Bearer ${TOKEN}`) {
              res.writeHead(401);
              res.end("unauthorized");
              return;
            }
            res.writeHead(200, { "content-type": "image/png" });
            res.end(PNG);
            return;
          }

          if (req.headers.authorization !== `Bearer ${TOKEN}`) {
            return send(401, { error: { code: 190, message: "Invalid OAuth access token." } });
          }
          if (fake.drop > 0 && req.method === "POST") {
            fake.drop -= 1;
            req.socket.destroy();
            return;
          }

          const ct = req.headers["content-type"] ?? "";
          let body: any = {};
          if (ct.includes("application/json") && raw.length) body = JSON.parse(raw.toString());
          const call: Call = { method: req.method!, path: url.pathname, body, headers: req.headers };

          const custom = fake.reply[url.pathname]?.(call) ?? fake.reply[req.method!]?.(call);
          if (custom) {
            calls.push(call);
            return send(custom.status ?? 200, custom.body, custom.headers);
          }

          if (req.method === "GET" && url.pathname === `/${PHONE_ID}`) {
            calls.push(call);
            return send(200, { id: PHONE_ID, verified_name: "Hob Cloud", display_phone_number: "+1 555-0100" });
          }
          if (req.method === "GET" && url.pathname.startsWith("/media-")) {
            calls.push(call);
            const id = url.pathname.slice(1);
            const meta = fake.mediaMeta[id] ?? { url: `${fake.url}/download/${id}`, file_size: PNG.length };
            return send(200, meta);
          }
          if (req.method === "POST" && url.pathname === `/${PHONE_ID}/media`) {
            const mediaId = `m-${++seq}`;
            uploadedMedia.set(mediaId, raw);
            calls.push(call);
            return send(200, { id: mediaId });
          }
          if (req.method === "POST" && url.pathname === `/${PHONE_ID}/messages`) {
            try {
              checkOutbound(body);
            } catch (error) {
              calls.push(call);
              return send(400, { error: { code: 100, message: (error as Error).message } });
            }
            if (body.status === "read") {
              calls.push(call);
              return send(200, { success: true });
            }
            const sentId = `wamid.out.${++seq}`;
            call.sentId = sentId;
            calls.push(call);
            return send(200, { messaging_product: "whatsapp", messages: [{ id: sentId }] });
          }
          calls.push(call);
          send(404, { error: { code: 404, message: `unknown path ${url.pathname}` } });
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

let fake: ReturnType<typeof fakeWhatsApp>;
let hob: TestHob | undefined;
let msgSeq = 1;

beforeEach(async () => {
  fake = fakeWhatsApp();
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
    if (tries > seconds * 100) throw new Error(`等不到：${check}\n${JSON.stringify(fake.calls.map((c) => [c.method, c.path, c.body?.type ?? c.body?.status])).slice(0, 1500)}`);
    await new Promise((done) => setTimeout(done, 10));
  }
  await new Promise((done) => setTimeout(done, 60)); // 假服务器先收到，Hob 拿到回应才记下这条的编号
}

async function pushWebhook(lineId: string, messages: object[], extraHeaders: Record<string, string> = {}) {
  const payload = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{
      id: "waba-1",
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          contacts: [{ wa_id: USER, profile: { name: "小林" } }],
          messages,
        },
      }],
    }],
  });
  return hob!.runtime.channels.webhook(lineId, {
    method: "POST",
    path: "",
    query: {},
    headers: { "x-hub-signature-256": sign(payload), ...extraHeaders },
    body: payload,
  });
}

async function setup(options: { hob?: MakeHobOptions; publicUrl?: string | null } = {}): Promise<string> {
  hob = makeHob({}, { memory: "off", ...options.hob, channels: { platforms: [whatsappPlatform(fake.url)] } });
  const { channels } = hob.runtime;
  if (options.publicUrl !== null) channels.setPublicUrl(options.publicUrl ?? "https://hob.example.test");
  await channels.start();
  const { id } = await channels.createLine("whatsapp", { phoneNumberId: PHONE_ID, token: TOKEN, appSecret: SECRET });
  if (options.publicUrl === null) return id;
  await until(() => channels.live(id)?.status.state === "online");
  const code = channels.store.line(id)!.pairing!.code;
  await pushWebhook(id, [{ from: USER, id: `wamid.in.${msgSeq++}`, type: "text", text: { body: code } }]);
  await until(() => channels.store.line(id)!.owner);
  channels.bindLine(id, { kind: "assistant", assistantId: "hob" });
  await channels.idle();
  fake.calls.length = 0;
  return id;
}

it("每张示例卡都放得下，不丢内容，按钮流程可走完", async () => {
  expect(await checkContent(whatsappPlatform().capabilities)).toBeTruthy();
}, 60_000);

it("test 检查必填项与令牌有效性，不泄露凭据；无公网地址时明确报错", async () => {
  const platform = whatsappPlatform(fake.url);
  expect(await platform.test({ phoneNumberId: "", token: TOKEN, appSecret: SECRET })).toEqual({ ok: false, error: "请填写「Phone number ID」。" });
  const bad = await platform.test({ phoneNumberId: PHONE_ID, token: "bad-secret-token", appSecret: SECRET });
  expect(bad.ok).toBe(false);
  expect(JSON.stringify(bad)).not.toContain("bad-secret-token");

  const ok = await platform.test({ phoneNumberId: PHONE_ID, token: TOKEN, appSecret: SECRET });
  expect(ok).toMatchObject({ ok: true, botName: "Hob Cloud" });

  const id = await setup({ publicUrl: null });
  const view = hob!.runtime.channels.lineView(id);
  expect(view.status.state).toBe("error");
  expect(view.status.detail).toContain("Hob 的网址");
});

it("Webhook 握手校验、验签、非法 JSON 返回 400、验签后立即返回 200 且异常不致 500", async () => {
  const id = await setup();
  const note = hob!.runtime.channels.lineView(id).status.notes?.[0] ?? "";
  const verifyToken = note.split("：").at(-1)!;
  expect(verifyToken).toMatch(/^[0-9a-f]{32}$/);

  const badChallenge = await hob!.runtime.channels.webhook(id, {
    method: "GET", path: "", query: { "hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "c1" }, headers: {}, body: "",
  });
  expect(badChallenge.status).toBe(403);

  const okChallenge = await hob!.runtime.channels.webhook(id, {
    method: "GET", path: "", query: { "hub.mode": "subscribe", "hub.verify_token": verifyToken, "hub.challenge": "c-ok" }, headers: {}, body: "",
  });
  expect(okChallenge).toMatchObject({ status: 200, body: "c-ok" });

  // 签名错误 → 401
  const badSig = await hob!.runtime.channels.webhook(id, {
    method: "POST", path: "", query: {}, headers: { "x-hub-signature-256": "sha256=deadbeef" }, body: "{}",
  });
  expect(badSig.status).toBe(401);

  // 签名正确但非合法 JSON → 400
  const broken = "{not-json";
  const badJson = await hob!.runtime.channels.webhook(id, {
    method: "POST", path: "", query: {}, headers: { "x-hub-signature-256": sign(broken) }, body: broken,
  });
  expect(badJson.status).toBe(400);

  // 处理过程出错仍立即返回 200，错误只记日志
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const badEventPayload = JSON.stringify({ entry: [{ changes: [{ field: "messages", value: { messages: [{ from: USER, id: `wamid.err.${msgSeq++}`, type: "text", text: { body: "触发日志" } }] } }] }] });
  const inboundSpy = vi.spyOn(hob!.runtime.channels.inbox, "receive").mockRejectedValueOnce(new Error("boom"));
  const res = await hob!.runtime.channels.webhook(id, {
    method: "POST", path: "", query: {}, headers: { "x-hub-signature-256": sign(badEventPayload) }, body: badEventPayload,
  });
  expect(res.status).toBe(200);
  await until(() => inboundSpy.mock.calls.length === 1);
  errSpy.mockRestore();
});

it("端到端卡片交互：按钮卡和带输入项的表单卡均可点按钮完成提交并触发助手回话；replyTo 编号一致", async () => {
  const id = await setup();
  hob!.faux.setResponses([
    text('<card title="行程确认"><text>周五上午出发，请确认是否安排。</text><button action="approve" variant="primary">确认安排</button><button action="cancel">暂缓</button></card>'),
    text("行程已确认"),
    text('<card title="报销申请"><input name="reason" label="事由" required /><button submit variant="primary">确认提交</button></card>'),
    text("报销申请已收到"),
    text("已看到你引用的内容"),
  ]);

  // 1. 有公网地址时，纯动作卡片走原生按钮并完整提交
  await pushWebhook(id, [{ from: USER, id: `wamid.in.${msgSeq++}`, type: "text", text: { body: "确认一下周五行程" } }]);
  await until(() => fake.sentMessages().some((c) => c.body.type === "interactive"));
  const approveCardMsg = fake.sentMessages().findLast((c) => c.body.type === "interactive")!;
  const approveBtn = approveCardMsg.body.interactive.action.buttons.find((b: any) => b.reply.title === "确认安排");
  expect(approveBtn).toBeTruthy();

  await pushWebhook(id, [{
    from: USER,
    id: `wamid.in.${msgSeq++}`,
    type: "interactive",
    context: { id: approveCardMsg.sentId },
    interactive: { type: "button_reply", button_reply: { id: approveBtn.reply.id, title: approveBtn.reply.title } },
  }]);
  await until(() => fake.sentMessages().some((c) => c.body.type === "text" && c.body.text.body.includes("行程已确认")));

  // 2. 带输入项的卡片（无单卡网页时退回按钮填写）：点填写按钮 → 输文字 → 点提交 → 卡片变为 submitted
  vi.spyOn(hob!.runtime.channels, "baseUrl").mockReturnValue(undefined);
  const beforeForm = fake.sentMessages().length;
  await pushWebhook(id, [{ from: USER, id: `wamid.in.${msgSeq++}`, type: "text", text: { body: "帮我提交报销" } }]);
  await until(() => fake.sentMessages().slice(beforeForm).some((c) => c.body.type === "interactive"));

  const cardMsg1 = fake.sentMessages().findLast((c) => c.body.type === "interactive")!;
  const inputBtn = cardMsg1.body.interactive.action.buttons.find((b: any) => b.reply.title.includes("事由"));
  expect(inputBtn).toBeTruthy();

  await pushWebhook(id, [{
    from: USER,
    id: `wamid.in.${msgSeq++}`,
    type: "interactive",
    context: { id: cardMsg1.sentId },
    interactive: { type: "button_reply", button_reply: { id: inputBtn.reply.id, title: inputBtn.reply.title } },
  }]);
  await until(() => fake.sentMessages().some((c) => c.body.type === "interactive" && c.body.interactive.body.text.includes("事由")));

  const beforeFill = fake.sentMessages().length;
  await pushWebhook(id, [{ from: USER, id: `wamid.in.${msgSeq++}`, type: "text", text: { body: "出差高铁票" } }]);
  await until(() => fake.sentMessages().slice(beforeFill).some((c) => c.body.type === "interactive" && c.body.interactive.body.text.includes("出差高铁票")));

  const cardMsg2 = fake.sentMessages().findLast((c) => c.body.type === "interactive")!;
  const submitBtn = cardMsg2.body.interactive.action.buttons.find((b: any) => b.reply.title === "确认提交");
  expect(submitBtn).toBeTruthy();

  await pushWebhook(id, [{
    from: USER,
    id: `wamid.in.${msgSeq++}`,
    type: "interactive",
    context: { id: cardMsg2.sentId },
    interactive: { type: "button_reply", button_reply: { id: submitBtn.reply.id, title: submitBtn.reply.title } },
  }]);
  await until(() => fake.sentMessages().some((c) => c.body.type === "text" && c.body.text.body.includes("报销申请已收到")));

  const cards = Object.values(hob!.runtime.store.cards());
  expect(cards).toHaveLength(2);
  expect(cards.every((c) => c.status === "done")).toBe(true);
  expect(cards.some((c) => c.values?.reason === "出差高铁票")).toBe(true);

  // 3. 用助手回复的 sentId 作为 context.id 发送引用回复，验证消息编号前后一致
  const replyMsg = fake.sentMessages().findLast((c) => c.body.type === "text" && c.body.text.body.includes("报销申请已收到"))!;
  await pushWebhook(id, [{
    from: USER,
    id: `wamid.in.${msgSeq++}`,
    type: "text",
    context: { id: replyMsg.sentId },
    text: { body: "谢谢" },
  }]);
  await until(() => fake.sentMessages().some((c) => c.body.type === "text" && c.body.text.body.includes("已看到你引用的内容")));
  const userItems = hob!.runtime.router.items("hob").items.filter((i) => i.kind === "user") as any[];
  expect(userItems.at(-1)?.quote?.text).toContain("报销申请已收到");
});

it("排版直接按 ChannelBlock 输出 WhatsApp 语法；长文带按钮先发正文再发按钮；链接按钮写入正文；列表标题与 description 规则", async () => {
  const id = await setup();
  const conn = hob!.runtime.channels.live(id)!.conn;

  // 1. WhatsApp 原生排版
  await conn.send({
    chat: { chatId: USER },
    text: "fallback",
    blocks: [
      { type: "text", role: "heading", spans: [{ text: "周报摘要" }] },
      { type: "text", spans: [{ text: "重点", bold: true }, { text: "与" }, { text: "斜体", italic: true }, { text: "和" }, { text: "删除", strike: true }, { text: "及" }, { text: "npm test", code: true }] },
      { type: "list", items: [{ blocks: [{ type: "text", spans: [{ text: "第一项" }] }] }] },
      { type: "list", start: 1, items: [{ blocks: [{ type: "text", spans: [{ text: "步骤一" }] }] }] },
      { type: "quote", blocks: [{ type: "text", spans: [{ text: "引用内容" }] }] },
      { type: "code", language: "ts", text: "const x = 1;" },
    ],
  });
  const formatted = fake.sentMessages().at(-1)!.body.text.body as string;
  expect(formatted).toContain("*周报摘要*");
  expect(formatted).toContain("*重点*与_斜体_和~删除~及`npm test`");
  expect(formatted).toContain("- 第一项");
  expect(formatted).toContain("1. 步骤一");
  expect(formatted).toContain("> 引用内容");
  expect(formatted).toContain("```\nconst x = 1;\n```");

  // 2. 正文超过 1024 字且带按钮与链接按钮 → 不截断正文，先发正文再发短按钮消息并返回按钮消息编号
  const longBody = `开头标记-${"甲乙丙丁戊己庚辛壬癸".repeat(120)}-结尾标记`;
  fake.calls.length = 0;
  const sentLong = await conn.send({
    chat: { chatId: USER },
    text: longBody,
    blocks: [{ type: "text", spans: [{ text: longBody }] }],
    buttons: [[
      { label: "批准", token: "c1.ok" },
      { label: "打开详情", url: "https://example.com/detail" },
    ]],
  });
  const sentBatch = fake.sentMessages();
  expect(sentBatch).toHaveLength(2);
  expect(sentBatch[0]!.body.type).toBe("text");
  expect(sentBatch[0]!.body.text.body).toContain("开头标记-");
  expect(sentBatch[0]!.body.text.body).toContain("-结尾标记");
  expect(sentBatch[0]!.body.text.body).toContain("打开详情：https://example.com/detail");
  expect(sentBatch[1]!.body.type).toBe("interactive");
  expect(sentBatch[1]!.body.interactive.type).toBe("button");
  expect(sentLong.id).toBe(`${USER}/${sentBatch[1]!.sentId}`);

  // 3. 按钮标题超过 20 字（≤24 字）切列表；超过 24 字标题加「…」并把完整文字放进 description（≤72 字）
  const longLabel = "这是一个超过二十四个字的完整按钮标题用来检查描述字段是否保留原文";
  const superLongLabel = `${"很长的选项说明".repeat(12)}末尾`;
  fake.calls.length = 0;
  await conn.send({
    chat: { chatId: USER },
    text: "选一个",
    blocks: [{ type: "text", spans: [{ text: "选一个" }] }],
    buttons: [[
      { label: "刚好二十二个字的标题放不进按钮但放得进列表", token: "c1.a" },
      { label: longLabel, token: "c1.b" },
      { label: superLongLabel, token: "c1.c" },
    ]],
  });
  const listMsg = fake.sentMessages().at(-1)!.body.interactive;
  expect(listMsg.type).toBe("list");
  const rows = listMsg.action.sections[0].rows;
  expect(rows[0].title).toBe("刚好二十二个字的标题放不进按钮但放得进列表");
  expect(rows[0].description).toBeUndefined();
  expect(rows[1].title.length).toBe(24);
  expect(rows[1].title.endsWith("…")).toBe(true);
  expect(rows[1].description).toBe(longLabel);
  expect(rows[2].title.endsWith("…")).toBe(true);
  expect(rows[2].description.length).toBe(72);
  expect(rows[2].description.endsWith("…")).toBe(true);
});

it("状态有上限且一批事件只存一次；标已读和正在输入失败不刷屏也不影响收发", async () => {
  const id = await setup();
  const patchSpy = vi.spyOn(hob!.runtime.channels.store, "patchState");

  // 一批 550 条来自 60 个聊天的事件 → 只存一次，seen 留 500，lastInbound 留 50
  const batch = Array.from({ length: 550 }, (_, i) => ({
    from: `1555999${String(i % 60).padStart(4, "0")}`,
    id: `wamid.bulk.${i}`,
    type: "text",
    text: { body: `msg-${i}` },
  }));
  const res = await pushWebhook(id, batch);
  expect(res.status).toBe(200);
  await until(() => patchSpy.mock.calls.length === 1);
  expect(patchSpy).toHaveBeenCalledTimes(1);
  const state = hob!.runtime.channels.store.state(id) as { seen: string[]; lastInbound: Record<string, unknown> };
  expect(state.seen).toHaveLength(500);
  expect(state.seen.at(-1)).toBe("wamid.bulk.549");
  expect(Object.keys(state.lastInbound)).toHaveLength(50);

  // 标已读连续失败只记一次日志，且消息正常送达；成功后再次失败会重新记一次
  let failRead = true;
  fake.reply[`/${PHONE_ID}/messages`] = (call) => {
    if (call.body?.status === "read" && failRead) {
      return { status: 500, body: { error: { code: 500, message: "read error" } } };
    }
    return undefined;
  };
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  hob!.faux.setResponses([text("答一"), text("答二"), text("答三")]);
  await pushWebhook(id, [{ from: USER, id: `wamid.r1.${msgSeq++}`, type: "text", text: { body: "一" } }]);
  await until(() => fake.sentMessages().some((c) => c.body.text?.body === "答一"));
  await pushWebhook(id, [{ from: USER, id: `wamid.r2.${msgSeq++}`, type: "text", text: { body: "二" } }]);
  await until(() => fake.sentMessages().some((c) => c.body.text?.body === "答二"));
  expect(errSpy.mock.calls.filter((args) => String(args[0]).includes("标记已读"))).toHaveLength(1);

  // typing 失败同样只记一次且不抛错
  const conn = hob!.runtime.channels.live(id)!.conn;
  await conn.typing!({ chatId: USER });
  await conn.typing!({ chatId: USER });
  expect(errSpy.mock.calls.filter((args) => String(args[0]).includes("正在输入"))).toHaveLength(1);

  failRead = false;
  await conn.typing!({ chatId: USER });
  failRead = true;
  await conn.typing!({ chatId: USER });
  expect(errSpy.mock.calls.filter((args) => String(args[0]).includes("正在输入"))).toHaveLength(2);
});

it("媒体上传下载与域名白名单；不编造消息编号；24 小时窗口、429 限流与表情回应", async () => {
  const id = await setup();
  const conn = hob!.runtime.channels.live(id)!.conn;

  // 上传图片与文件
  const imgSent = await conn.send({
    chat: { chatId: USER },
    text: "图片说明",
    blocks: [{ type: "text", spans: [{ text: "图片说明" }] }],
    file: { name: "chart.png", mime: "image/png", data: PNG },
  });
  expect(imgSent.id).toMatch(new RegExp(`^${USER}/wamid\\.out\\.`));
  expect(fake.sentMessages().at(-1)!.body.type).toBe("image");

  await conn.send({
    chat: { chatId: USER },
    text: "",
    blocks: [],
    file: { name: "report.pdf", mime: "application/pdf", data: Buffer.from("%PDF") },
  });
  expect(fake.sentMessages().at(-1)!.body.type).toBe("document");

  // 下载：同源测试地址放行，非法域名一律拒绝且绝不带令牌发出请求
  const chunks: Uint8Array[] = [];
  for await (const part of await conn.download!(JSON.stringify({ id: "media-ok" }))) chunks.push(part);
  expect(Buffer.concat(chunks).equals(PNG)).toBe(true);

  for (const badUrl of [
    "https://evil.example/a.png",
    "http://lookaside.fbsbx.com/a.png",
    "https://lookaside.fbsbx.com.evil.com/a.png",
    "https://sub.graph.facebook.com/a.png",
  ]) {
    fake.mediaMeta["media-bad"] = { url: badUrl, file_size: 100 };
    await expect(conn.download!(JSON.stringify({ id: "media-bad" }))).rejects.toThrow("不在允许的 WhatsApp 域名内");
  }

  // 平台未返回消息编号 → 照实报错，不返回编造的编号
  fake.reply[`/${PHONE_ID}/messages`] = () => ({ status: 200, body: { messaging_product: "whatsapp", messages: [] } });
  await expect(conn.send({ chat: { chatId: USER }, text: "无编号", blocks: [{ type: "text", spans: [{ text: "无编号" }] }] })).rejects.toThrow("未返回消息编号");

  // 429 按 retry-after 重试成功
  let limited = false;
  fake.reply[`/${PHONE_ID}/messages`] = () => {
    if (!limited) {
      limited = true;
      return { status: 429, body: { error: { code: 429, message: "rate limited" } }, headers: { "retry-after": "0.05" } };
    }
    return undefined;
  };
  await conn.send({ chat: { chatId: USER }, text: "限流后成功", blocks: [{ type: "text", spans: [{ text: "限流后成功" }] }] });

  // 发出后断线不重发
  delete fake.reply[`/${PHONE_ID}/messages`];
  const sentCountBeforeDrop = fake.sentMessages().length;
  fake.drop = 1;
  await expect(conn.send({ chat: { chatId: USER }, text: "断线不重发", blocks: [{ type: "text", spans: [{ text: "断线不重发" }] }] })).rejects.toThrow(/无法连接到 WhatsApp/);
  expect(fake.sentMessages()).toHaveLength(sentCountBeforeDrop);

  // 表情回应
  await conn.react!(`${USER}/wamid.in.1`, "👍");
  expect(fake.calls.at(-1)!.body).toMatchObject({ type: "reaction", to: USER, reaction: { message_id: "wamid.in.1", emoji: "👍" } });

  // 超过 24 小时窗口抛 later=true 的 PlatformError（模拟重启后加载已过期状态，同时验证平台返回 131047）
  hob!.runtime.channels.store.patchState(id, { lastInbound: { [USER]: { at: Date.now() - 25 * 3600_000, id: "wamid.old" } } });
  await hob!.runtime.channels.startLine(id);
  const reloadedConn = hob!.runtime.channels.live(id)!.conn;
  const err = await reloadedConn.send({ chat: { chatId: USER }, text: "超时", blocks: [{ type: "text", spans: [{ text: "超时" }] }] }).catch((e) => e);
  expect(err).toBeInstanceOf(PlatformError);
  expect((err as PlatformError).later).toBe(true);

  fake.reply[`/${PHONE_ID}/messages`] = () => ({ status: 400, body: { error: { code: 131047, message: "Re-engagement message" } } });
  const apiErr = await reloadedConn.send({ chat: { chatId: "15559990000" }, text: "超时", blocks: [{ type: "text", spans: [{ text: "超时" }] }] }).catch((e) => e);
  expect(apiErr).toBeInstanceOf(PlatformError);
  expect((apiErr as PlatformError).later).toBe(true);
});
