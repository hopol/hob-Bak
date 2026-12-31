// Discord：对着假的 HTTP API v10 + Gateway v10 服务器跑。假服务器照官方文档检查字数、组件数、弹窗限制与鉴权。
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { discordPlatform } from "../src/channels/discord.ts";
import { checkContent } from "./channel-check.ts";
import { makeHob, text, type MakeHobOptions, type TestHob } from "./helpers.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const BOT = { id: "9001", username: "hob_bot", bot: true };
const USER = { id: "4200", username: "lin", global_name: "小林" };
const DM = "10001";
const GUILD = "20001";
const GUILD_CH = "30001";

interface HttpCall { method: string; path: string; body: any; files: Record<string, File>; headers: Record<string, string | string[] | undefined>; id?: string }

function checkComponents(components: any[]): void {
  if (components.length > 5) throw new Error(`too many action rows: ${components.length}`);
  const customIds = new Set<string>();
  for (const row of components) {
    if (row.type !== 1 || !Array.isArray(row.components) || !row.components.length) throw new Error("invalid action row");
    const hasSelect = row.components.some((c: any) => c.type === 3);
    if (hasSelect && row.components.length !== 1) throw new Error("select must be alone in action row");
    if (!hasSelect && row.components.length > 5) throw new Error(`too many buttons in row: ${row.components.length}`);
    for (const c of row.components) {
      if (c.type === 2) {
        if (c.label && c.label.length > 80) throw new Error("button label too long");
        if (c.style === 5 && (!c.url || c.custom_id)) throw new Error("invalid link button");
        if (c.style !== 5 && !c.custom_id) throw new Error("button missing custom_id");
      }
      if (c.type === 3) {
        if (!Array.isArray(c.options) || !c.options.length || c.options.length > 25) throw new Error("invalid select options");
      }
      if (c.custom_id) {
        if (c.custom_id.length > 100) throw new Error("custom_id too long");
        if (customIds.has(c.custom_id)) throw new Error(`duplicate custom_id: ${c.custom_id}`);
        customIds.add(c.custom_id);
      }
    }
  }
}

function checkModal(data: any): void {
  if (!data?.title || data.title.length > 45) throw new Error("invalid modal title");
  if (!Array.isArray(data.components) || data.components.length < 1 || data.components.length > 5) throw new Error("invalid modal component count");
  for (const item of data.components) {
    if (item.type !== 18 || !item.label || item.label.length > 45 || !item.component) throw new Error("invalid modal label");
    const child = item.component;
    if (![3, 4, 23].includes(child.type)) throw new Error(`unsupported modal child type ${child.type}`);
    if (child.type === 3 && (!child.options?.length || child.options.length > 25)) throw new Error("invalid modal select");
    if (child.type === 3 && (child.required ?? true) && child.min_values === 0) throw new Error("required select cannot have min_values 0");
  }
}

function fakeDiscord() {
  const calls: HttpCall[] = [];
  const sockets = new Set<WebSocket>();
  const gatewaySent: any[] = [];
  let server: Server;
  let seq = 1;
  let msgSeq = 5000;
  let threadSeq = 8000;
  let ixSeq = 9000;
  let connections = 0;

  const fake = {
    calls,
    sockets,
    gatewaySent,
    url: "",
    app: { id: "777000", name: "Hob", flags: 1 << 19, interactions_endpoint_url: null as string | null },
    channels: new Map<string, any>([
      [DM, { id: DM, type: 1 }],
      [GUILD_CH, { id: GUILD_CH, type: 0, guild_id: GUILD, name: "general" }],
    ]),
    heartbeatInterval: 60_000,
    /** 收到 IDENTIFY 后直接用指定关闭码断线（测试 4004 / 4014 等不可重试关闭码） */
    closeOnIdentify: undefined as number | undefined,
    /** 下一次 HTTP 请求直接断线（跳过 GET） */
    drop: 0,
    /** 某个请求这样回（key 形如 "POST channels/"） */
    reply: {} as Record<string, (call: HttpCall) => { status: number; body?: unknown; headers?: Record<string, string> } | undefined>,
    get connections() { return connections; },
    sent: () => calls.filter((c) => /^channels\/[^/]+\/messages(\/[^/]+)?$/.test(c.path) && (c.method === "POST" || c.method === "PATCH")),
    callbacks: () => calls.filter((c) => /^interactions\/[^/]+\/[^/]+\/callback$/.test(c.path)),
    followups: () => calls.filter((c) => /^webhooks\/[^/]+\/[^/]+$/.test(c.path) && c.method === "POST"),
    dispatch: (t: string, d: any) => {
      const payload = JSON.stringify({ op: 0, t, s: ++seq, d });
      for (const ws of sockets) if (ws.readyState === 1) ws.send(payload);
    },
    sendGateway: (packet: object) => {
      const payload = JSON.stringify(packet);
      for (const ws of sockets) if (ws.readyState === 1) ws.send(payload);
    },
    say: (content: string, more: any = {}) => {
      const id = String(++msgSeq);
      fake.dispatch("MESSAGE_CREATE", {
        id,
        channel_id: DM,
        channel_type: 1,
        type: 0,
        author: USER,
        content,
        mentions: [],
        attachments: [],
        ...more,
      });
      return id;
    },
    press: (label: string, extra: any = {}) => {
      const last = fake.sent().findLast((c) => c.body?.components?.some((r: any) => r.components.some((b: any) => b.label?.includes(label))));
      const btn = last!.body.components.flatMap((r: any) => r.components).find((b: any) => b.label?.includes(label));
      const ch = last!.path.split("/")[1]!;
      const id = String(++ixSeq);
      fake.dispatch("INTERACTION_CREATE", {
        id,
        type: 3,
        token: `ixt-${id}`,
        channel_id: ch,
        user: USER,
        message: { id: last!.id ?? last!.path.split("/")[3], channel_id: ch },
        data: { component_type: 2, custom_id: btn.custom_id },
        ...extra,
      });
      return id;
    },
    selectOption: (value: string, extra: any = {}) => {
      const last = fake.sent().findLast((c) => c.body?.components?.some((r: any) => r.components.some((b: any) => b.type === 3)));
      const select = last!.body.components.flatMap((r: any) => r.components).find((b: any) => b.type === 3);
      const ch = last!.path.split("/")[1]!;
      const id = String(++ixSeq);
      fake.dispatch("INTERACTION_CREATE", {
        id,
        type: 3,
        token: `ixt-${id}`,
        channel_id: ch,
        user: USER,
        message: { id: last!.id ?? last!.path.split("/")[3], channel_id: ch },
        data: { component_type: 3, custom_id: select.custom_id, values: [value] },
        ...extra,
      });
      return id;
    },
    submitModal: (modalCustomId: string, values: Record<string, { type: number; value?: unknown; values?: string[] }>, channelId = DM) => {
      const id = String(++ixSeq);
      // 从按钮弹出来的，Discord 会带上按钮所在的那条消息
      const from = fake.sent().findLast((c) => c.body?.components?.length)!;
      const components = Object.entries(values).map(([custom_id, item]) => ({
        type: 18,
        component: { type: item.type, custom_id, ...(item.values !== undefined ? { values: item.values } : { value: item.value }) },
      }));
      fake.dispatch("INTERACTION_CREATE", {
        id,
        type: 5,
        token: `ixt-${id}`,
        channel_id: channelId,
        user: USER,
        message: { id: from.id ?? from.path.split("/")[3], channel_id: channelId },
        data: { custom_id: modalCustomId, components },
      });
      return id;
    },
    slash: (name: string, args?: string, channelId = DM) => {
      const id = String(++ixSeq);
      fake.dispatch("INTERACTION_CREATE", {
        id,
        type: 2,
        token: `ixt-${id}`,
        channel_id: channelId,
        user: USER,
        data: { name, type: 1, ...(args ? { options: [{ name: "args", type: 3, value: args }] } : {}) },
      });
      return id;
    },
    start: async () => {
      server = createServer((req, res) => {
        const parts: Buffer[] = [];
        req.on("data", (p) => parts.push(p));
        req.on("end", async () => {
          const raw = Buffer.concat(parts);
          const url = new URL(req.url!, "http://127.0.0.1");
          if (url.pathname.startsWith("/cdn/")) {
            res.writeHead(200, { "content-type": "image/png" });
            res.end(PNG);
            return;
          }
          const send = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
            res.writeHead(status, { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers });
            res.end(body === undefined ? undefined : JSON.stringify(body));
          };
          const path = url.pathname.replace(/^\/api\/v10\//, "");
          const isWebhookOrIx = /^(interactions|webhooks)\//.test(path);
          if (!isWebhookOrIx) {
            if (req.headers.authorization !== "Bot good-token") return send(401, { message: "401: Unauthorized", code: 0 });
            if (!String(req.headers["user-agent"] ?? "").startsWith("DiscordBot ")) return send(403, { message: "Missing User-Agent", code: 40333 });
          }
          if (req.method !== "GET" && fake.drop > 0) { fake.drop -= 1; req.socket.destroy(); return; }

          const contentType = req.headers["content-type"] ?? "";
          let body: any;
          const files: Record<string, File> = {};
          if (contentType.startsWith("multipart/form-data")) {
            for (const [k, v] of await new Response(raw, { headers: { "content-type": contentType } }).formData()) {
              if (k === "payload_json" && typeof v === "string") body = JSON.parse(v);
              else if (typeof v !== "string") files[k] = v;
            }
          } else if (raw.length) {
            body = JSON.parse(raw.toString());
          }

          const call: HttpCall = { method: req.method!, path, body, files, headers: req.headers };
          const custom = Object.entries(fake.reply).find(([key]) => `${call.method} ${path}`.startsWith(key))?.[1](call);
          if (custom) { calls.push(call); return send(custom.status, custom.body, custom.headers); }
          calls.push(call);

          if (call.method === "GET" && path === "users/@me") return send(200, BOT);
          if (call.method === "GET" && path === "applications/@me") return send(200, fake.app);
          if (call.method === "GET" && path === "gateway/bot") return send(200, { url: fake.url.replace("http", "ws") + "/gw", shards: 1, session_start_limit: { total: 1000, remaining: 999, reset_after: 1000, max_concurrency: 1 } });
          if (call.method === "GET" && /^channels\/[^/]+$/.test(path)) {
            const ch = fake.channels.get(path.split("/")[1]!);
            return ch ? send(200, ch) : send(404, { code: 10003, message: "Unknown Channel" });
          }
          if (call.method === "POST" && /^interactions\/[^/]+\/[^/]+\/callback$/.test(path)) {
            try {
              if (body?.type === 9) checkModal(body.data);
            } catch (error) {
              return send(400, { code: 50035, message: (error as Error).message });
            }
            return send(204);
          }
          if (call.method === "DELETE" && /^webhooks\/[^/]+\/[^/]+\/messages\/@original$/.test(path)) return send(204);
          if (call.method === "POST" && /^webhooks\/[^/]+\/[^/]+$/.test(path)) return send(200, { id: String(++msgSeq) });
          if (call.method === "PUT" && /^applications\/[^/]+\/commands$/.test(path)) return send(200, body);
          if (call.method === "POST" && /^channels\/[^/]+\/typing$/.test(path)) return send(204);
          if (call.method === "PUT" && /^channels\/[^/]+\/messages\/[^/]+\/reactions\/[^/]+\/@me$/.test(path)) return send(204);
          if (call.method === "DELETE" && /^channels\/[^/]+\/messages\/[^/]+$/.test(path)) return send(204);

          if (call.method === "POST" && /^channels\/[^/]+\/threads$/.test(path)) {
            const chId = path.split("/")[1]!;
            const ch = fake.channels.get(chId);
            if (ch?.type === 1) return send(400, { code: 50024, message: "Cannot execute action on this channel type" });
            const tid = String(++threadSeq);
            const created = { id: tid, type: 11, guild_id: GUILD, parent_id: chId, name: body.name, thread_metadata: { archived: false } };
            fake.channels.set(tid, created);
            return send(201, created);
          }
          if (call.method === "PATCH" && /^channels\/[^/]+$/.test(path)) {
            const tid = path.split("/")[1]!;
            const ch = fake.channels.get(tid) ?? { id: tid, type: 11, parent_id: GUILD_CH, thread_metadata: {} };
            if (body.name) ch.name = body.name;
            if (body.archived !== undefined) ch.thread_metadata = { ...ch.thread_metadata, archived: body.archived };
            fake.channels.set(tid, ch);
            return send(200, ch);
          }
          if ((call.method === "POST" || call.method === "PATCH") && /^channels\/[^/]+\/messages(\/[^/]+)?$/.test(path)) {
            try {
              const content = body?.content ?? "";
              if (content.length > 2000) throw new Error(`content too long: ${content.length}`);
              if (!content && !Object.keys(files).length && !body?.components?.length) throw new Error("empty message");
              if (body?.components?.length) checkComponents(body.components);
            } catch (error) {
              return send(400, { code: 50035, message: (error as Error).message });
            }
            const id = call.method === "POST" ? String(++msgSeq) : path.split("/")[3]!;
            call.id = id;
            return send(200, { id, channel_id: path.split("/")[1], content: body?.content ?? "" });
          }
          send(404, { code: 0, message: `unhandled ${call.method} ${path}` });
        });
      });

      const wss = new WebSocketServer({ server, path: "/gw" });
      wss.on("connection", (ws) => {
        connections += 1;
        sockets.add(ws);
        ws.on("close", () => sockets.delete(ws));
        ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: fake.heartbeatInterval } }));
        ws.on("message", (raw) => {
          const packet = JSON.parse(raw.toString());
          gatewaySent.push(packet);
          if (packet.op === 1) {
            ws.send(JSON.stringify({ op: 11 }));
            return;
          }
          if (packet.op === 2) {
            if (fake.closeOnIdentify) {
              ws.close(fake.closeOnIdentify, "forced");
              return;
            }
            if (packet.d?.token !== "good-token") {
              ws.close(4004, "Authentication failed");
              return;
            }
            ws.send(JSON.stringify({
              op: 0, t: "READY", s: ++seq,
              d: {
                v: 10,
                user: BOT,
                session_id: "sess-1",
                resume_gateway_url: fake.url.replace("http", "ws") + "/gw",
                application: { id: fake.app.id, flags: fake.app.flags },
                guilds: [{ id: GUILD, unavailable: true }],
              },
            }));
            return;
          }
          if (packet.op === 6) {
            ws.send(JSON.stringify({ op: 0, t: "RESUMED", s: ++seq, d: {} }));
          }
        });
      });

      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    stop: () => new Promise<void>((done) => {
      for (const ws of sockets) ws.terminate();
      server.closeAllConnections();
      server.close(() => done());
    }),
  };
  return fake;
}

let fake: ReturnType<typeof fakeDiscord>, hob: TestHob | undefined;
beforeEach(async () => { fake = fakeDiscord(); await fake.start(); });
afterEach(async () => {
  await hob?.runtime.channels.stop();
  hob?.close();
  hob = undefined;
  await fake.stop();
});

async function until(check: () => unknown, seconds = 3): Promise<void> {
  for (let tries = 0; !check(); tries += 1) {
    if (tries > seconds * 100) throw new Error(`等不到：${check}\n${JSON.stringify(fake.sent().map((c) => ({ path: c.path, content: c.body?.content }))).slice(0, 1500)}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

async function setup(options: { topics?: boolean; channelId?: string; hob?: MakeHobOptions } = {}): Promise<string> {
  hob = makeHob({}, { memory: "off", ...options.hob, channels: { platforms: [discordPlatform(fake.url)] } });
  const { channels, store } = hob.runtime;
  if (options.topics) store.saveAssistant({ ...store.assistant("hob")!, topics: true });
  await channels.start();
  const values: Record<string, string> = { token: " good-token ", ...(options.channelId ? { channelId: options.channelId } : {}) };
  const { id } = await channels.createLine("discord", values);
  await until(() => channels.live(id)?.status.state === "online");
  fake.say(channels.store.line(id)!.pairing!.code);
  await until(() => channels.store.line(id)!.owner);
  channels.bindLine(id, { kind: "assistant", assistantId: "hob" });
  await until(() => fake.calls.some((c) => c.method === "PUT" && c.path.endsWith("/commands")));
  await channels.idle();
  fake.calls.length = 0;
  return id;
}

it("每张示例卡都放得下，不丢内容，表单走弹窗能填完", async () => {
  expect(await checkContent(discordPlatform().capabilities)).toBeTruthy();
}, 60_000);

it("test 检查令牌、意图、交互地址并拼出最小权限邀请链接（且不泄露令牌）", async () => {
  const platform = discordPlatform(fake.url);
  const bad = await platform.test({ token: "bad-secret-token" });
  expect(bad).toEqual({ ok: false, error: "机器人令牌无效，请在 Discord 开发者后台的 Bot 页面核对或重新生成。" });
  expect(JSON.stringify(bad)).not.toContain("bad-secret-token");

  const ok = await platform.test({ token: "good-token" });
  expect(ok.ok).toBe(true);
  if (ok.ok) {
    expect(ok.botName).toBe("@hob_bot");
    expect(ok.notes?.[0]).toContain("https://discord.com/oauth2/authorize?client_id=777000&permissions=326417632320&scope=bot%20applications.commands");
  }

  fake.app.flags = 0;
  fake.app.interactions_endpoint_url = "https://other.example/ix";
  const warn = await platform.test({ token: "good-token" });
  expect(warn.ok).toBe(true);
  if (warn.ok) {
    expect(warn.notes?.some((n) => n.includes("Message Content Intent"))).toBe(true);
    expect(warn.notes?.some((n) => n.includes("Interactions Endpoint URL"))).toBe(true);
  }

  const badCh = await platform.test({ token: "good-token", channelId: DM });
  expect(badCh).toEqual({ ok: false, error: "话题频道编号必须指向服务器中的文字频道。" });
});

it("私聊收发、Markdown 转义、表格出图随文附带、回复引用、表情与附件下载", async () => {
  const id = await setup();
  hob!.faux.setResponses([
    text("## 结论\n\n**周六**见[天气](https://a.example/w?a=1)，*别*用`<b>`和_下划线_，联系[邮箱](mailto:hi@a.example)。\n\n- 带伞\n- 带水\n\n> 早点出门\n\n```sh\necho 1\n```\n\n|甲|乙|\n|-|-:|\n|一|二|"),
  ]);
  const inId = fake.say("看看附件", {
    attachments: [{ id: "att-1", filename: "shot.png", content_type: "image/png", size: PNG.length, url: `${fake.url}/cdn/shot.png` }],
  });
  await until(() => fake.sent().length >= 1 && hob!.runtime.router.items("hob").items.some((i) => i.kind === "assistant" && !i.streaming));
  await hob!.runtime.channels.idle();
  const [posted] = fake.sent();
  expect(posted!.body.content).toContain("### 结论");
  expect(posted!.body.content).toContain("**周六**");
  expect(posted!.body.content).toContain("\\_下划线\\_");
  expect(posted!.body.content).toContain("hi@a.example");
  expect(posted!.body.content).toContain("```sh\necho 1\n```");
  expect(posted!.body.content).toContain("> 早点出门");
  expect(posted!.body.allowed_mentions).toEqual({ parse: [] });
  expect(posted!.body.flags & (1 << 2)).toBe(1 << 2);
  expect(Object.values(posted!.files).length).toBe(1);
  expect(fake.calls.some((c) => c.path.endsWith("/typing"))).toBe(true);

  const asked = hob!.runtime.router.items("hob").items.find((i) => i.kind === "user");
  expect(asked).toMatchObject({ kind: "user", text: "看看附件", files: [{}] });

  await hob!.runtime.channels.live(id)!.conn.react!(`${DM}/${inId}`, "👍");
  expect(fake.calls.at(-1)).toMatchObject({ method: "PUT", path: `channels/${DM}/messages/${inId}/reactions/%F0%9F%91%8D/@me` });
});

it("服务器频道里只理点名、回复和命令，回复落回原频道或话题串", async () => {
  await setup();
  hob!.faux.setResponses([text("群里答复"), text("串里答复")]);
  fake.say("路过闲聊", { guild_id: GUILD, channel_id: GUILD_CH, channel_type: 0 });
  fake.say("<@9001> 帮我看一下", { guild_id: GUILD, channel_id: GUILD_CH, channel_type: 0, mentions: [BOT] });
  await until(() => fake.sent().some((c) => c.path === `channels/${GUILD_CH}/messages` && c.body.content.includes("群里答复")));

  const threadId = "88001";
  fake.channels.set(threadId, { id: threadId, type: 11, guild_id: GUILD, parent_id: GUILD_CH, name: "讨论" });
  fake.say("继续问", { guild_id: GUILD, channel_id: threadId, channel_type: 11, referenced_message: { id: "5001", author: BOT } });
  await until(() => fake.sent().some((c) => c.path === `channels/${threadId}/messages` && c.body.content.includes("串里答复")));
  expect(hob!.runtime.router.items("hob").items.filter((i) => i.kind === "user").map((i: any) => i.text)).toEqual(["帮我看一下", "继续问"]);
});

it("卡片弹窗、选单、按钮与斜杠命令：3 秒内应答并支持 ephemeral 提示", async () => {
  const lineId = await setup();
  hob!.faux.setResponses([
    text('<card title="预约"><input name="who" label="人数" type="number" required /><choice name="slot" label="时段" options="上午|下午" /><toggle name="vip" label="加急" /><button submit variant="primary">确认预约</button></card>'),
    text("预约已登记"),
  ]);
  fake.say("我要预约");
  await until(() => fake.sent().some((c) => c.body?.components?.length));
  fake.press("确认预约");
  await until(() => fake.callbacks().some((c) => c.body?.type === 9));
  const modalCb = fake.callbacks().find((c) => c.body?.type === 9)!;
  expect(modalCb.body.data.title).toBe("预约");
  expect(modalCb.body.data.components).toHaveLength(3);

  // 填得不对 → ephemeral 提示
  fake.submitModal(modalCb.body.data.custom_id, { who: { type: 4, value: "几个人" }, slot: { type: 3, values: ["上午"] }, vip: { type: 23, value: true } });
  await until(() => fake.followups().length >= 1);
  expect(fake.callbacks().at(-1)!.body).toEqual({ type: 6 });
  expect(fake.followups().at(-1)!.body).toMatchObject({ flags: 64 });
  expect(fake.followups().at(-1)!.body.content).toContain("人数");

  // Hob 重启以后，之前发出去的按钮照样弹窗
  await hob!.runtime.channels.startLine(lineId);
  await until(() => hob!.runtime.channels.live(lineId)?.status.state === "online");

  // 再次点按钮弹出弹窗并填完整提交
  fake.press("确认预约");
  await until(() => fake.callbacks().filter((c) => c.body?.type === 9).length === 2);
  const modal2 = fake.callbacks().filter((c) => c.body?.type === 9)[1]!;
  fake.submitModal(modal2.body.data.custom_id, { who: { type: 4, value: "17" }, slot: { type: 3, values: ["下午"] }, vip: { type: 23, value: true } });
  await until(() => fake.sent().some((c) => c.body?.content?.includes("预约已登记")));
  const edited = fake.sent().findLast((c) => c.method === "PATCH")!;
  expect(edited.body.components).toEqual([]);
  expect(edited.body.content).toContain("17");

  // 斜杠命令：/status
  fake.slash("status");
  await until(() => fake.sent().some((c) => c.body?.content?.includes("Hob")));
  expect(fake.callbacks().some((c) => c.body?.type === 5)).toBe(true);
});

it("转义以后超长的用 Hob 那一份；名字就是网址的链接直接写网址", async () => {
  const id = await setup();
  const conn = hob!.runtime.channels.live(id)!.conn, words = ">".repeat(1200);
  await conn.send({ chat: { chatId: DM }, text: words, blocks: [{ type: "text", spans: [{ text: words }] }] });
  expect(fake.sent().at(-1)!.body.content).toBe(words);
  await conn.send({ chat: { chatId: DM }, text: "", blocks: [{ type: "text", spans: [{ text: "https://a.example/x", href: "https://a.example/x" }, { text: " " }, { text: "说明", href: "https://a.example/y" }] }] });
  expect(fake.sent().at(-1)!.body.content).toBe("https://a.example/x [说明](https://a.example/y)");
});

it("按钮超过 5 行时自动折叠成 String Select 选单并可点击触发", async () => {
  const id = await setup();
  const conn = hob!.runtime.channels.live(id)!.conn;
  const rows = Array.from({ length: 7 }, (_, i) => [{ label: `选项 ${i + 1}`, token: `tok-${i + 1}` }]);
  await conn.send({ chat: { chatId: DM }, text: "选一项", blocks: [{ type: "text", spans: [{ text: "选一项" }] }], buttons: rows });
  const last = fake.sent().at(-1)!;
  expect(last.body.components).toHaveLength(1);
  expect(last.body.components[0].components[0].type).toBe(3);
  expect(last.body.components[0].components[0].options).toHaveLength(7);

  fake.selectOption("tok-3");
  await until(() => fake.callbacks().some((c) => c.body?.type === 6));
});

it("服务器文字频道话题串同步：创建、改名、归档、重开与删除", async () => {
  await setup({ topics: true, channelId: GUILD_CH });
  hob!.faux.setResponses([text("好的，按这个计划")]);
  const tid = "89001";
  fake.channels.set(tid, { id: tid, type: 11, guild_id: GUILD, parent_id: GUILD_CH, name: "周末出游", owner_id: USER.id, thread_metadata: { archived: false } });
  fake.dispatch("THREAD_CREATE", { id: tid, type: 11, guild_id: GUILD, parent_id: GUILD_CH, name: "周末出游", owner_id: USER.id, newly_created: true, thread_metadata: { archived: false } });
  fake.say("订周六车票", { guild_id: GUILD, channel_id: tid, channel_type: 11 });
  await until(() => fake.sent().some((c) => c.path === `channels/${tid}/messages` && c.body.content.includes("按这个计划")));

  const [topic] = hob!.runtime.store.assistantTopics("hob");
  expect(topic?.name).toBe("周末出游");

  hob!.runtime.assistantTopics.rename("hob", topic!.id, "周五出发");
  await until(() => fake.calls.some((c) => c.method === "PATCH" && c.path === `channels/${tid}` && c.body?.name === "周五出发"));

  hob!.runtime.assistantTopics.close("hob", topic!.id);
  await until(() => fake.calls.some((c) => c.method === "PATCH" && c.path === `channels/${tid}` && c.body?.archived === true));

  hob!.runtime.assistantTopics.reopen("hob", topic!.id);
  await until(() => fake.calls.some((c) => c.method === "PATCH" && c.path === `channels/${tid}` && c.body?.archived === false));

  fake.dispatch("THREAD_DELETE", { id: tid, type: 11, guild_id: GUILD, parent_id: GUILD_CH });
  await until(() => hob!.runtime.store.assistantTopic("hob", topic!.id)?.closedAt);
});

it("限流按 retry_after 等待重试；发出后断线不重发", async () => {
  const id = await setup();
  let hit429 = false;
  fake.reply[`POST channels/${DM}/messages`] = () => {
    if (!hit429) { hit429 = true; return { status: 429, body: { message: "You are being rate limited.", retry_after: 0.05, global: false } }; }
    return undefined;
  };
  const conn = hob!.runtime.channels.live(id)!.conn;
  const sent = await conn.send({ chat: { chatId: DM }, text: "限流重试", blocks: [{ type: "text", spans: [{ text: "限流重试" }] }] });
  expect(sent.id).toContain(`${DM}/`);
  expect(fake.sent().filter((c) => c.body?.content === "限流重试")).toHaveLength(2);

  // POST 发出去之后连接断开：不能重发，避免重复消息
  delete fake.reply[`POST channels/${DM}/messages`];
  fake.drop = 1;
  await expect(conn.send({ chat: { chatId: DM }, text: "不重发", blocks: [{ type: "text", spans: [{ text: "不重发" }] }] })).rejects.toThrow(/无法连接到 Discord/);
  expect(fake.sent().filter((c) => c.body?.content === "不重发")).toHaveLength(0);
});

it("边写边显示：用改消息做 draft 并原地换成定稿，撤回时删除草稿消息", async () => {
  const id = await setup({ hob: { tokensPerSecond: 30 } });
  const said = ["先查天气", "再定路线", "最后订住宿"].map((s) => `${s}，${"注意早晚温差。".repeat(12)}`).join("\n\n");
  hob!.faux.setResponses([text(said)]);
  fake.calls.length = 0;
  fake.say("帮我规划");
  await until(() => fake.sent().some((c) => c.body?.content === said), 10);
  const posts = fake.sent().filter((c) => c.method === "POST");
  const edits = fake.sent().filter((c) => c.method === "PATCH");
  expect(posts).toHaveLength(1);
  expect(edits.length).toBeGreaterThanOrEqual(1);
  expect(edits.at(-1)!.body.content).toBe(said);

  // 撤回草稿会删除消息
  const conn = hob!.runtime.channels.live(id)!.conn;
  const created = await conn.draft!("d-del", { chat: { chatId: DM }, text: "思考中", blocks: [{ type: "text", spans: [{ text: "思考中" }] }] });
  expect(created && "id" in created).toBe(true);
  await conn.draft!("d-del", undefined, (created as { id: string }).id);
  expect(fake.calls.some((c) => c.method === "DELETE" && c.path.includes((created as { id: string }).id.split("/")[1]!))).toBe(true);
}, 20_000);

it("Gateway 断线 RESUME、Invalid Session 重建、以及 4004/4014 不可重试错误与停用清理", async () => {
  fake.heartbeatInterval = 40;
  const id = await setup();
  // 等待至少发过一次心跳
  await until(() => fake.gatewaySent.some((p) => p.op === 1));

  // 服务器发 op 7 Reconnect → 客户端用 op 6 RESUME 恢复
  fake.sendGateway({ op: 7 });
  await until(() => fake.gatewaySent.some((p) => p.op === 6));
  expect(hob!.runtime.channels.live(id)?.status.state).toBe("online");

  // 服务器发 op 9 Invalid Session (d=false) → 清空会话重新 IDENTIFY
  const idCount = fake.gatewaySent.filter((p) => p.op === 2).length;
  fake.sendGateway({ op: 9, d: false });
  await until(() => fake.gatewaySent.filter((p) => p.op === 2).length > idCount);
  expect(hob!.runtime.channels.live(id)?.status.state).toBe("online");

  // 停用后不留连接
  await hob!.runtime.channels.stop();
  await until(() => fake.sockets.size === 0);
  hob!.close();
  hob = undefined;

  // 4014 Disallowed intent：不再重试，状态报明确错误
  fake.closeOnIdentify = 4014;
  const connBefore = fake.connections;
  hob = makeHob({}, { memory: "off", channels: { platforms: [discordPlatform(fake.url)] } });
  await hob.runtime.channels.start();
  const { id: line2 } = await hob.runtime.channels.createLine("discord", { token: "good-token" });
  await until(() => hob!.runtime.channels.lineView(line2).status.state === "error");
  expect(hob.runtime.channels.lineView(line2).status.detail).toContain("Message Content Intent");
  await new Promise((r) => setTimeout(r, 1500));
  expect(fake.connections).toBe(connBefore + 1);
}, 25_000);
