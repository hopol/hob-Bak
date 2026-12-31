// Messenger：对着假的 Graph API 服务器跑，覆盖 postback 与 quick_reply 端到端卡片交互、长文拆分、附件收发与域名/无令牌校验、状态上限与 24 小时规则。
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { messengerPlatform } from "../src/channels/messenger.ts";
import { PlatformError } from "../src/channels/net.ts";
import { checkContent } from "./channel-check.ts";
import { makeHob, text, type MakeHobOptions, type TestHob } from "./helpers.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const TOKEN = "EAA_PAGE_ACCESS_TOKEN_GOOD";
const SECRET = "messenger-app-secret-012345";
const PROOF = createHmac("sha256", SECRET).update(TOKEN).digest("hex");
const USER = "psid-1001";

interface Call {
  method: string;
  path: string;
  body: any;
  headers: Record<string, string | string[] | undefined>;
  sentId?: string;
}

const sign = (body: string, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

function checkOutbound(body: any): void {
  if (body.sender_action) return;
  const msg = body.message;
  if (!msg) throw new Error("missing message");
  if (msg.text && msg.text.length > 2000) throw new Error(`text too long: ${msg.text.length}`);
  if (msg.quick_replies) {
    if (msg.quick_replies.length > 13) throw new Error("too many quick replies");
    for (const qr of msg.quick_replies) {
      if (!qr.title || qr.title.length > 20) throw new Error(`quick reply title too long: ${qr.title}`);
      if (String(qr.payload ?? "").length > 1000) throw new Error("quick reply payload too long");
    }
  }
  if (msg.attachment?.type === "template" && msg.attachment.payload?.template_type === "button") {
    const p = msg.attachment.payload;
    if (!p.text || p.text.length > 640) throw new Error(`button template text too long: ${p.text?.length}`);
    if (!Array.isArray(p.buttons) || p.buttons.length === 0 || p.buttons.length > 3) throw new Error("invalid template buttons");
    for (const b of p.buttons) {
      if (!b.title || b.title.length > 20) throw new Error(`button title too long: ${b.title}`);
      if (b.type === "postback" && String(b.payload ?? "").length > 1000) throw new Error("postback payload too long");
    }
  }
}

function fakeMessenger() {
  const calls: Call[] = [];
  const downloads: { path: string; auth?: string }[] = [];
  let server: Server;
  let seq = 500;

  const fake = {
    calls,
    downloads,
    url: "",
    drop: 0,
    reply: {} as Record<string, (call: Call) => { status?: number; body: unknown; headers?: Record<string, string> } | undefined>,
    sentMessages: () => calls.filter((c) => c.method === "POST" && c.path === "/me/messages" && c.body?.message),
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

          if (url.pathname.startsWith("/cdn/")) {
            downloads.push({ path: url.pathname, auth: req.headers.authorization });
            res.writeHead(200, { "content-type": "image/png", "content-length": String(PNG.length) });
            res.end(PNG);
            return;
          }

          if (req.headers.authorization !== `Bearer ${TOKEN}` || url.searchParams.get("appsecret_proof") !== PROOF) {
            return send(401, { error: { code: 190, message: "Invalid OAuth access token or appsecret_proof." } });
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

          const custom = fake.reply[url.pathname]?.(call);
          if (custom) {
            calls.push(call);
            return send(custom.status ?? 200, custom.body, custom.headers);
          }

          if (req.method === "GET" && url.pathname === "/me") {
            calls.push(call);
            return send(200, { id: "page-1", name: "Hob Page" });
          }
          if (req.method === "POST" && url.pathname === "/me/message_attachments") {
            calls.push(call);
            return send(200, { attachment_id: `att_${++seq}` });
          }
          if (req.method === "POST" && url.pathname === "/me/messages") {
            try {
              checkOutbound(body);
            } catch (error) {
              calls.push(call);
              return send(400, { error: { code: 100, message: (error as Error).message } });
            }
            if (body.sender_action) {
              calls.push(call);
              return send(200, { recipient_id: body.recipient.id });
            }
            const sentId = `m_out_${++seq}`;
            call.sentId = sentId;
            calls.push(call);
            return send(200, { recipient_id: body.recipient.id, message_id: sentId });
          }

          calls.push(call);
          send(404, { error: { code: 404, message: `unknown ${url.pathname}` } });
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

let fake: ReturnType<typeof fakeMessenger>;
let hob: TestHob | undefined;
let msgSeq = 1;

beforeEach(async () => {
  fake = fakeMessenger();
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

async function pushMessaging(lineId: string, messaging: object[]) {
  const payload = JSON.stringify({ object: "page", entry: [{ id: "page-1", time: Date.now(), messaging }] });
  return hob!.runtime.channels.webhook(lineId, {
    method: "POST",
    path: "",
    query: {},
    headers: { "x-hub-signature-256": sign(payload) },
    body: payload,
  });
}

async function setup(options: { hob?: MakeHobOptions; publicUrl?: string | null } = {}): Promise<string> {
  hob = makeHob({}, { memory: "off", ...options.hob, channels: { platforms: [messengerPlatform(fake.url)] } });
  const { channels } = hob.runtime;
  if (options.publicUrl !== null) channels.setPublicUrl(options.publicUrl ?? "https://hob.example.test");
  await channels.start();
  const { id } = await channels.createLine("messenger", { pageToken: TOKEN, appSecret: SECRET });
  if (options.publicUrl === null) return id;
  await until(() => channels.live(id)?.status.state === "online");
  const code = channels.store.line(id)!.pairing!.code;
  await pushMessaging(id, [{ sender: { id: USER }, recipient: { id: "page-1" }, timestamp: Date.now(), message: { mid: `m_in_${msgSeq++}`, text: code } }]);
  await until(() => channels.store.line(id)!.owner);
  channels.bindLine(id, { kind: "assistant", assistantId: "hob" });
  await channels.idle();
  fake.calls.length = 0;
  return id;
}

it("每张示例卡都放得下，不丢内容，按钮流程可走完", async () => {
  expect(await checkContent(messengerPlatform().capabilities)).toBeTruthy();
}, 60_000);

it("test 检查凭据与 appsecret_proof；无公网地址报错；Webhook 握手、验签、400 与立即返回 200", async () => {
  const platform = messengerPlatform(fake.url);
  expect(await platform.test({ pageToken: "", appSecret: SECRET })).toEqual({ ok: false, error: "请填写「Page access token」。" });
  const bad = await platform.test({ pageToken: "bad-page-token", appSecret: SECRET });
  expect(bad.ok).toBe(false);
  expect(JSON.stringify(bad)).not.toContain("bad-page-token");
  expect(await platform.test({ pageToken: TOKEN, appSecret: SECRET })).toMatchObject({ ok: true, botName: "Hob Page" });

  const noUrlId = await setup({ publicUrl: null });
  expect(hob!.runtime.channels.lineView(noUrlId).status.state).toBe("error");
  await hob!.runtime.channels.stop();
  hob!.close();
  hob = undefined;

  const id = await setup();
  const note = hob!.runtime.channels.lineView(id).status.notes?.[0] ?? "";
  const verifyToken = note.split("：").at(-1)!;
  expect((await hob!.runtime.channels.webhook(id, {
    method: "GET", path: "", query: { "hub.mode": "subscribe", "hub.verify_token": verifyToken, "hub.challenge": "ch-1" }, headers: {}, body: "",
  })).body).toBe("ch-1");
  expect((await hob!.runtime.channels.webhook(id, {
    method: "GET", path: "", query: { "hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "ch-1" }, headers: {}, body: "",
  })).status).toBe(403);

  expect((await hob!.runtime.channels.webhook(id, { method: "POST", path: "", query: {}, headers: { "x-hub-signature-256": "sha256=bad" }, body: "{}" })).status).toBe(401);
  const broken = "{broken";
  expect((await hob!.runtime.channels.webhook(id, { method: "POST", path: "", query: {}, headers: { "x-hub-signature-256": sign(broken) }, body: broken })).status).toBe(400);

  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const inboundSpy = vi.spyOn(hob!.runtime.channels.inbox, "receive").mockRejectedValueOnce(new Error("boom"));
  const res = await pushMessaging(id, [{ sender: { id: USER }, recipient: { id: "page-1" }, timestamp: Date.now(), message: { mid: `m_err_${msgSeq++}`, text: "出错" } }]);
  expect(res.status).toBe(200);
  await until(() => inboundSpy.mock.calls.length === 1);
  errSpy.mockRestore();
});

it("端到端卡片交互：postback（按钮模板）和 quick_reply（多按钮）均能找回卡片并提交，重启后仍可用；replyTo 编号一致", async () => {
  const id = await setup();
  hob!.faux.setResponses([
    text('<card title="出差计划"><input name="city" label="城市" required /><button submit variant="primary">保存计划</button></card>'),
    text("行程单已保存"),
    text('<card title="选择方案"><button action="a">方案甲</button><button action="b">方案乙</button><button action="c">方案丙</button><button action="d">方案丁</button></card>'),
    text("已选定方案丙"),
    text("收到你的引用回复"),
  ]);
  vi.spyOn(hob!.runtime.channels, "baseUrl").mockReturnValue(undefined);

  // 1. 表单卡片走 Button Template postback（不带来源 messageId）
  await pushMessaging(id, [{ sender: { id: USER }, recipient: { id: "page-1" }, timestamp: Date.now(), message: { mid: `m_in_${msgSeq++}`, text: "安排出差" } }]);
  await until(() => fake.sentMessages().some((c) => c.body.message.attachment?.type === "template"));

  const tpl1 = fake.sentMessages().findLast((c) => c.body.message.attachment?.type === "template")!.body.message.attachment.payload;
  const inputBtn = tpl1.buttons.find((b: any) => b.title.includes("城市"));
  expect(inputBtn.type).toBe("postback");

  // 重启线路后再点 postback，验证 state.refs 持久化
  await hob!.runtime.channels.startLine(id);
  await until(() => hob!.runtime.channels.live(id)?.status.state === "online");

  await pushMessaging(id, [{ sender: { id: USER }, recipient: { id: "page-1" }, timestamp: Date.now(), postback: { title: inputBtn.title, payload: inputBtn.payload } }]);
  await until(() => fake.sentMessages().some((c) => c.body.message.attachment?.payload?.text?.includes("城市")));

  const beforeCity = fake.sentMessages().length;
  await pushMessaging(id, [{ sender: { id: USER }, recipient: { id: "page-1" }, timestamp: Date.now(), message: { mid: `m_in_${msgSeq++}`, text: "京都" } }]);
  await until(() => fake.sentMessages().slice(beforeCity).some((c) => c.body.message.attachment?.type === "template"));

  const tpl2 = fake.sentMessages().findLast((c) => c.body.message.attachment?.type === "template")!.body.message.attachment.payload;
  const submitBtn = tpl2.buttons.find((b: any) => b.title === "保存计划");
  await pushMessaging(id, [{ sender: { id: USER }, recipient: { id: "page-1" }, timestamp: Date.now(), postback: { title: submitBtn.title, payload: submitBtn.payload } }]);
  await until(() => fake.sentMessages().some((c) => c.body.message.text?.includes("行程单已保存")));

  // 2. 4 个按钮走 quick_replies，按 quick_reply 回调提交卡片
  const beforeQr = fake.sentMessages().length;
  await pushMessaging(id, [{ sender: { id: USER }, recipient: { id: "page-1" }, timestamp: Date.now(), message: { mid: `m_in_${msgSeq++}`, text: "给我四个方案" } }]);
  await until(() => fake.sentMessages().slice(beforeQr).some((c) => Array.isArray(c.body.message.quick_replies)));

  const qrMsg = fake.sentMessages().findLast((c) => Array.isArray(c.body.message.quick_replies))!;
  const pickC = qrMsg.body.message.quick_replies.find((q: any) => q.title === "方案丙");
  expect(pickC).toBeTruthy();
  await pushMessaging(id, [{
    sender: { id: USER },
    recipient: { id: "page-1" },
    timestamp: Date.now(),
    message: { mid: `m_in_${msgSeq++}`, text: "方案丙", quick_reply: { payload: pickC.payload } },
  }]);
  await until(() => fake.sentMessages().some((c) => c.body.message.text?.includes("已选定方案丙")));

  const cards = Object.values(hob!.runtime.store.cards());
  expect(cards).toHaveLength(2);
  expect(cards.every((c) => c.status === "done")).toBe(true);
  expect(cards.some((c) => c.values?.city === "京都")).toBe(true);

  // 3. 用助手回复的 message_id 作为 reply_to.mid 引用回复，验证编号一致
  const replyMsg = fake.sentMessages().findLast((c) => c.body.message.text?.includes("已选定方案丙"))!;
  await pushMessaging(id, [{
    sender: { id: USER },
    recipient: { id: "page-1" },
    timestamp: Date.now(),
    message: { mid: `m_in_${msgSeq++}`, text: "好的", reply_to: { mid: replyMsg.sentId } },
  }]);
  await until(() => fake.sentMessages().some((c) => c.body.message.text?.includes("收到你的引用回复")));
  const userItems = hob!.runtime.router.items("hob").items.filter((i) => i.kind === "user") as any[];
  expect(userItems.at(-1)?.quote?.text).toContain("已选定方案丙");
});

it("长文带按钮先发正文再发按钮；链接按钮在 quick_reply 时写入正文；附件上传与 Meta 域名/无令牌下载", async () => {
  const id = await setup();
  const conn = hob!.runtime.channels.live(id)!.conn;

  // 1. 超过 640 字的按钮模板 → 先发完整正文再发短按钮模板，返回后者编号，超长标题加「…」
  const longText = `起头-${"甲乙丙丁戊己庚辛壬癸".repeat(80)}-收尾`;
  fake.calls.length = 0;
  const sent = await conn.send({
    chat: { chatId: USER },
    text: longText,
    blocks: [{ type: "text", spans: [{ text: longText }] }],
    buttons: [[
      { label: "这是一个超过二十个字的按钮名称用于检查省略号", token: "c1.a" },
      { label: "打开网页", url: "https://example.com/page" },
    ]],
  });
  const batch = fake.sentMessages();
  expect(batch).toHaveLength(2);
  expect(batch[0]!.body.message.text).toBe(longText);
  const tpl = batch[1]!.body.message.attachment.payload;
  expect(tpl.buttons[0].title.length).toBe(20);
  expect(tpl.buttons[0].title.endsWith("…")).toBe(true);
  expect(tpl.buttons[1]).toEqual({ type: "web_url", title: "打开网页", url: "https://example.com/page" });
  expect(sent.id).toBe(batch[1]!.sentId);

  // 2. 超过 3 个按钮且含链接按钮 → 链接写入正文「名字：网址」，其余 token 按钮走 quick_replies
  fake.calls.length = 0;
  await conn.send({
    chat: { chatId: USER },
    text: "挑一个",
    blocks: [{ type: "text", spans: [{ text: "挑一个" }] }],
    buttons: [[
      { label: "甲", token: "c2.1" },
      { label: "乙", token: "c2.2" },
      { label: "丙", token: "c2.3" },
      { label: "丁", token: "c2.4" },
      { label: "参考资料", url: "https://example.com/ref" },
    ]],
  });
  const qrCall = fake.sentMessages().at(-1)!;
  expect(qrCall.body.message.text).toContain("参考资料：https://example.com/ref");
  expect(qrCall.body.message.quick_replies).toHaveLength(4);

  // 3. 发送图片与文件（附件上传接口）
  await conn.send({ chat: { chatId: USER }, text: "", blocks: [], file: { name: "photo.png", mime: "image/png", data: PNG } });
  expect(fake.sentMessages().at(-1)!.body.message.attachment.type).toBe("image");
  await conn.send({ chat: { chatId: USER }, text: "", blocks: [], file: { name: "doc.pdf", mime: "application/pdf", data: Buffer.from("%PDF") } });
  expect(fake.sentMessages().at(-1)!.body.message.attachment.type).toBe("file");

  // 4. 附件下载不带 Authorization 令牌，且拒绝非 Meta 域名
  const chunks: Uint8Array[] = [];
  for await (const part of await conn.download!(`${fake.url}/cdn/pic.png`)) chunks.push(part);
  expect(Buffer.concat(chunks).equals(PNG)).toBe(true);
  expect(fake.downloads.at(-1)!.auth).toBeUndefined();

  for (const badUrl of [
    "https://evil.example/a.png",
    "http://scontent.fbcdn.net/a.png",
    "https://fbcdn.net.evil.com/a.png",
    "https://evil-fbsbx.com/a.png",
    "https://facebook.com/a.png",
  ]) {
    await expect(conn.download!(badUrl)).rejects.toThrow("不在允许的 Meta 域名内");
  }
});

it("状态上限且一批存一次；typing 失败不刷屏；无 message_id 照实报错；24 小时窗口与 429 限流", async () => {
  const id = await setup();
  const patchSpy = vi.spyOn(hob!.runtime.channels.store, "patchState");

  // 一批 550 条来自 60 个聊天 → 只存一次，seen 留 500，lastInbound 留 50
  const bulk = Array.from({ length: 550 }, (_, i) => ({
    sender: { id: `psid-bulk-${i % 60}` },
    recipient: { id: "page-1" },
    timestamp: Date.now() + i,
    message: { mid: `m_bulk_${i}`, text: `msg-${i}` },
  }));
  expect((await pushMessaging(id, bulk)).status).toBe(200);
  await until(() => patchSpy.mock.calls.length === 1);
  expect(patchSpy).toHaveBeenCalledTimes(1);
  const state = hob!.runtime.channels.store.state(id) as { seen: string[]; lastInbound: Record<string, unknown> };
  expect(state.seen).toHaveLength(500);
  expect(Object.keys(state.lastInbound)).toHaveLength(50);

  // typing 失败不抛错、只记一次日志，恢复后重置
  let failTyping = true;
  fake.reply["/me/messages"] = (call) => (call.body?.sender_action && failTyping ? { status: 500, body: { error: { code: 500, message: "typing failed" } } } : undefined);
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const conn = hob!.runtime.channels.live(id)!.conn;
  await conn.typing!({ chatId: USER });
  await conn.typing!({ chatId: USER });
  expect(errSpy.mock.calls.filter((a) => String(a[0]).includes("正在输入"))).toHaveLength(1);
  failTyping = false;
  await conn.typing!({ chatId: USER });
  failTyping = true;
  await conn.typing!({ chatId: USER });
  expect(errSpy.mock.calls.filter((a) => String(a[0]).includes("正在输入"))).toHaveLength(2);

  // 未返回 message_id → 照实报错，不返回 recipient_id 或编造编号
  fake.reply["/me/messages"] = () => ({ status: 200, body: { recipient_id: USER } });
  await expect(conn.send({ chat: { chatId: USER }, text: "无编号", blocks: [{ type: "text", spans: [{ text: "无编号" }] }] })).rejects.toThrow("未返回消息编号");

  // 429 限流按 retry-after 重试成功
  let limited = false;
  fake.reply["/me/messages"] = () => {
    if (!limited) {
      limited = true;
      return { status: 429, body: { error: { code: 429, message: "rate limited" } }, headers: { "retry-after": "0.05" } };
    }
    return undefined;
  };
  await conn.send({ chat: { chatId: USER }, text: "限流恢复", blocks: [{ type: "text", spans: [{ text: "限流恢复" }] }] });

  // 发出后断线不重发
  delete fake.reply["/me/messages"];
  const beforeDrop = fake.sentMessages().length;
  fake.drop = 1;
  await expect(conn.send({ chat: { chatId: USER }, text: "断线", blocks: [{ type: "text", spans: [{ text: "断线" }] }] })).rejects.toThrow(/无法连接到 Messenger/);
  expect(fake.sentMessages()).toHaveLength(beforeDrop);

  // 24 小时窗口（本地状态过期 & 平台返回 subcode 2018278）均抛 later=true
  hob!.runtime.channels.store.patchState(id, { lastInbound: { [USER]: { at: Date.now() - 25 * 3600_000, id: "m_old" } } });
  await hob!.runtime.channels.startLine(id);
  const reloadedConn = hob!.runtime.channels.live(id)!.conn;
  const localErr = await reloadedConn.send({ chat: { chatId: USER }, text: "超时", blocks: [{ type: "text", spans: [{ text: "超时" }] }] }).catch((e) => e);
  expect(localErr).toBeInstanceOf(PlatformError);
  expect((localErr as PlatformError).later).toBe(true);

  fake.reply["/me/messages"] = () => ({ status: 400, body: { error: { code: 10, error_subcode: 2018278, message: "This message is sent outside of allowed window." } } });
  const apiErr = await reloadedConn.send({ chat: { chatId: "psid-new" }, text: "超时", blocks: [{ type: "text", spans: [{ text: "超时" }] }] }).catch((e) => e);
  expect(apiErr).toBeInstanceOf(PlatformError);
  expect((apiErr as PlatformError).later).toBe(true);
});
