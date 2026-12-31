// Slack：对着假的 Web API + Socket Mode 服务器跑。假服务器按官方文档校验 Block Kit、Modal、鉴权与流式接口。
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { SLACK_MANIFEST, SLACK_MANIFEST_URL, slackPlatform } from "../src/channels/slack.ts";
import { checkContent } from "./channel-check.ts";
import { makeHob, text, type MakeHobOptions, type TestHob } from "./helpers.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const BOT_USER = "U_BOT";
const USER = "U_LIN";
const DM = "D1001";
const CHAN = "C2001";

interface Call { method: string; body: any; raw?: Buffer; headers: Record<string, string | string[] | undefined>; ts?: string }

function checkBlocks(blocks: any[]): void {
  if (blocks.length > 50) throw new Error(`too many blocks: ${blocks.length}`);
  let mdChars = 0;
  for (const b of blocks) {
    if (b.type === "markdown") {
      mdChars += String(b.text ?? "").length;
      if (mdChars > 12_000) throw new Error("markdown exceeds 12000 chars");
    }
    if (b.type === "table") {
      if (!Array.isArray(b.rows) || b.rows.length > 100) throw new Error("invalid table rows");
      if (b.rows[0]?.length > 20) throw new Error("too many table columns");
    }
    if (b.type === "actions") {
      if (!Array.isArray(b.elements) || b.elements.length > 25) throw new Error("invalid actions elements");
      for (const el of b.elements) {
        if (el.type === "button" && el.text?.text?.length > 75) throw new Error("button text too long");
      }
    }
  }
}

function checkModalView(view: any): void {
  if (view?.type !== "modal") throw new Error("not a modal");
  if (!view.title?.text || view.title.text.length > 24) throw new Error("modal title too long");
  if (view.submit?.text && view.submit.text.length > 24) throw new Error("modal submit too long");
  if (view.close?.text && view.close.text.length > 24) throw new Error("modal close too long");
  if (view.private_metadata && view.private_metadata.length > 3000) throw new Error("private_metadata too long");
  if (!Array.isArray(view.blocks) || view.blocks.length > 100) throw new Error("invalid modal blocks");
}

function fakeSlack() {
  const calls: Call[] = [];
  const sockets = new Set<WebSocket>();
  const socketOrder: { id: number; ws: WebSocket; closedAt?: number; openedAt: number }[] = [];
  const acks: any[] = [];
  const uploadedFiles = new Map<string, Buffer>();
  let server: Server;
  let tsSeq = 1000;
  let envSeq = 1;
  let sockSeq = 0;

  const fake = {
    calls,
    sockets,
    socketOrder,
    acks,
    uploadedFiles,
    url: "",
    scopes: "app_mentions:read,assistant:write,channels:history,chat:write,commands,files:read,files:write,groups:history,im:history,im:read,im:write,mpim:history,reactions:write,users:read",
    drop: 0,
    reply: {} as Record<string, (call: Call) => { status?: number; body: unknown; headers?: Record<string, string> } | undefined>,
    posted: () => calls.filter((c) => c.method === "chat.postMessage" || c.method === "chat.update"),
    pushEnvelope: (envelope: Record<string, unknown>, target?: WebSocket) => {
      const id = (envelope.envelope_id as string) ?? `env-${envSeq++}`;
      const payload = JSON.stringify({ envelope_id: id, ...envelope });
      const list = target ? [target] : [...sockets];
      for (const ws of list) if (ws.readyState === 1) ws.send(payload);
      return id;
    },
    say: (words: string, eventExtra: any = {}, envelopeExtra: any = {}) => {
      const ts = `1700000000.${String(++tsSeq).padStart(6, "0")}`;
      const eventId = `Ev-${tsSeq}`;
      fake.pushEnvelope({
        type: "events_api",
        payload: {
          event_id: eventId,
          event: { type: "message", channel: DM, channel_type: "im", user: USER, text: words, ts, ...eventExtra },
        },
        ...envelopeExtra,
      });
      return { ts, eventId };
    },
    press: (label: string, extra: any = {}) => {
      const msg = fake.posted().findLast((c) => c.body?.blocks?.some((b: any) => b.type === "actions" && b.elements.some((e: any) => e.text?.text?.includes(label))));
      const btn = msg!.body.blocks.filter((b: any) => b.type === "actions").flatMap((b: any) => b.elements).find((e: any) => e.text?.text?.includes(label));
      const ch = msg!.body.channel;
      const ts = msg!.ts ?? msg!.body.ts;
      return fake.pushEnvelope({
        type: "interactive",
        payload: {
          type: "block_actions",
          user: { id: USER },
          trigger_id: `trig-${++tsSeq}`,
          channel: { id: ch },
          message: { ts, ...(msg!.body.thread_ts ? { thread_ts: msg!.body.thread_ts } : {}) },
          actions: [{ type: "button", action_id: btn.action_id, value: btn.value }],
          ...extra,
        },
      });
    },
    submitModal: (view: any, stateValues: Record<string, Record<string, any>>) =>
      fake.pushEnvelope({
        type: "interactive",
        payload: {
          type: "view_submission",
          user: { id: USER },
          view: { ...view, state: { values: stateValues } },
        },
      }),
    slash: (command: string, args = "", channel_id = DM) =>
      fake.pushEnvelope({
        type: "slash_commands",
        payload: { command, text: args, channel_id, user_id: USER, user_name: "lin", trigger_id: `trig-${++tsSeq}` },
      }),
    start: async () => {
      server = createServer((req, res) => {
        const parts: Buffer[] = [];
        req.on("data", (p) => parts.push(p));
        req.on("end", () => {
          const raw = Buffer.concat(parts);
          const url = new URL(req.url!, "http://127.0.0.1");
          const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
            res.writeHead(status, { "content-type": "application/json", ...headers });
            res.end(JSON.stringify(body));
          };

          if (url.pathname.startsWith("/upload/")) {
            const fileId = url.pathname.slice("/upload/".length);
            uploadedFiles.set(fileId, raw);
            res.writeHead(200);
            res.end("ok");
            return;
          }
          if (url.pathname.startsWith("/files/")) {
            if (req.headers.authorization !== "Bearer xoxb-good") { res.writeHead(401); res.end("unauthorized"); return; }
            res.writeHead(200, { "content-type": "image/png" });
            res.end(PNG);
            return;
          }

          const method = url.pathname.replace(/^\/api\//, "");
          const ct = req.headers["content-type"] ?? "";
          let body: any = {};
          if (ct.includes("application/json") && raw.length) body = JSON.parse(raw.toString());
          else if (ct.includes("application/x-www-form-urlencoded") && raw.length) body = Object.fromEntries(new URLSearchParams(raw.toString()));

          if (method === "apps.connections.open") {
            if (req.headers.authorization !== "Bearer xapp-good") return send(200, { ok: false, error: "invalid_auth" });
            calls.push({ method, body, headers: req.headers });
            return send(200, { ok: true, url: fake.url.replace("http", "ws") + `/sm?t=${++sockSeq}` });
          }

          if (req.headers.authorization !== "Bearer xoxb-good") return send(200, { ok: false, error: "invalid_auth" });
          if (fake.drop > 0 && method !== "auth.test") { fake.drop -= 1; req.socket.destroy(); return; }

          const call: Call = { method, body, headers: req.headers };
          const custom = fake.reply[method]?.(call);
          if (custom) { calls.push(call); return send(custom.status ?? 200, custom.body, custom.headers); }
          calls.push(call);

          if (method === "auth.test") return send(200, { ok: true, user: "hob_slack", user_id: BOT_USER, team_id: "T100" }, { "x-oauth-scopes": fake.scopes });
          if (method === "users.info") return send(200, { ok: true, user: { id: body.user, real_name: "小林", profile: { display_name: "小林" } } });
          if (method === "views.open") {
            try { checkModalView(body.view); } catch (error) { return send(200, { ok: false, error: (error as Error).message }); }
            return send(200, { ok: true, view: body.view });
          }
          if (method === "files.getUploadURLExternal") {
            const fileId = `F${++tsSeq}`;
            return send(200, { ok: true, upload_url: `${fake.url}/upload/${fileId}`, file_id: fileId });
          }
          if (method === "files.completeUploadExternal") {
            if (body.blocks) { try { checkBlocks(body.blocks); } catch (error) { return send(200, { ok: false, error: (error as Error).message }); } }
            const ts = `1700000000.${String(++tsSeq).padStart(6, "0")}`;
            call.ts = ts;
            return send(200, { ok: true, files: [{ id: body.files[0].id, shares: { private: { [body.channel_id]: [{ ts }] } } }] });
          }
          if (method === "chat.postMessage" || method === "chat.update") {
            if (body.blocks) { try { checkBlocks(body.blocks); } catch (error) { return send(200, { ok: false, error: (error as Error).message }); } }
            const ts = method === "chat.postMessage" ? `1700000000.${String(++tsSeq).padStart(6, "0")}` : body.ts;
            call.ts = ts;
            return send(200, { ok: true, channel: body.channel, ts });
          }
          if (method === "chat.startStream") {
            if (!body.thread_ts) return send(200, { ok: false, error: "invalid_thread_ts" });
            const ts = `1700000000.${String(++tsSeq).padStart(6, "0")}`;
            call.ts = ts;
            return send(200, { ok: true, channel: body.channel, ts });
          }
          if (["chat.appendStream", "chat.stopStream", "chat.delete", "chat.postEphemeral", "reactions.add", "agents.sessions.setStatus", "agents.sessions.rename"].includes(method)) {
            return send(200, { ok: true });
          }
          send(200, { ok: false, error: `unknown_method:${method}` });
        });
      });

      const wss = new WebSocketServer({ server, path: "/sm" });
      wss.on("connection", (ws) => {
        const entry = { id: socketOrder.length + 1, ws, openedAt: Date.now() };
        socketOrder.push(entry);
        sockets.add(ws);
        ws.on("close", () => { sockets.delete(ws); entry.closedAt = Date.now(); });
        ws.on("message", (raw) => { acks.push(JSON.parse(raw.toString())); });
        ws.send(JSON.stringify({ type: "hello", connection_info: { app_id: "A100" }, num_connections: sockets.size }));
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

let fake: ReturnType<typeof fakeSlack>, hob: TestHob | undefined;
beforeEach(async () => { fake = fakeSlack(); await fake.start(); });
afterEach(async () => {
  await hob?.runtime.channels.stop();
  hob?.close();
  hob = undefined;
  await fake.stop();
});

async function until(check: () => unknown, seconds = 3): Promise<void> {
  for (let tries = 0; !check(); tries += 1) {
    if (tries > seconds * 100) throw new Error(`等不到：${check}\n${JSON.stringify(fake.calls.map((c) => c.method)).slice(0, 1500)}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

async function setup(options: { topics?: boolean; hob?: MakeHobOptions } = {}): Promise<string> {
  hob = makeHob({}, { memory: "off", ...options.hob, channels: { platforms: [slackPlatform(fake.url)] } });
  const { channels, store } = hob.runtime;
  if (options.topics) store.saveAssistant({ ...store.assistant("hob")!, topics: true });
  await channels.start();
  const { id } = await channels.createLine("slack", { botToken: " xoxb-good ", appToken: " xapp-good " });
  await until(() => channels.live(id)?.status.state === "online");
  fake.say(channels.store.line(id)!.pairing!.code);
  await until(() => channels.store.line(id)!.owner);
  channels.bindLine(id, { kind: "assistant", assistantId: "hob" });
  await channels.idle();
  fake.calls.length = 0;
  return id;
}

it("每张示例卡都放得下，不丢内容，表单走弹窗能填完", async () => {
  expect(await checkContent(slackPlatform().capabilities)).toBeTruthy();
}, 60_000);

it("App Manifest 清单字段完整、包含全部 Hob 命令且一键链接有效", () => {
  expect(SLACK_MANIFEST._metadata).toEqual({ major_version: 2, minor_version: 1 });
  expect(SLACK_MANIFEST.settings.socket_mode_enabled).toBe(true);
  expect(SLACK_MANIFEST.features.agent_view.agent_description).toBeTruthy();
  const cmds = SLACK_MANIFEST.features.slash_commands.map((c) => c.command);
  expect(cmds).toEqual(["/hob-help", "/hob-status", "/hob-model", "/hob-think", "/hob-tasks", "/hob-usage", "/hob-stop", "/hob-new", "/hob-topics", "/hob-title", "/hob-close"]);
  const parsed = new URL(SLACK_MANIFEST_URL);
  expect(parsed.origin + parsed.pathname).toBe("https://api.slack.com/apps");
  expect(JSON.parse(parsed.searchParams.get("manifest_json")!)).toEqual(SLACK_MANIFEST);
});

it("test 检查令牌格式、鉴权、缺权限提示，不泄露令牌", async () => {
  const platform = slackPlatform(fake.url);
  expect(await platform.test({ botToken: "wrong", appToken: "xapp-good" })).toEqual({ ok: false, error: "Bot Token 格式不正确，应以 xoxb- 开头。" });
  expect(await platform.test({ botToken: "xoxb-good", appToken: "wrong" })).toEqual({ ok: false, error: "App-Level Token 格式不正确，应以 xapp- 开头。" });

  const bad = await platform.test({ botToken: "xoxb-bad-secret", appToken: "xapp-good" });
  expect(bad.ok).toBe(false);
  expect(JSON.stringify(bad)).not.toContain("xoxb-bad-secret");

  fake.scopes = "chat:write,im:history";
  const missing = await platform.test({ botToken: "xoxb-good", appToken: "xapp-good" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) {
    expect(missing.error).toContain("app_mentions:read");
    expect(missing.error).toContain("files:write");
  }

  fake.scopes = "chat:write,im:history,app_mentions:read,files:read,files:write,reactions:write";
  const ok = await platform.test({ botToken: "xoxb-good", appToken: "xapp-good" });
  expect(ok.ok).toBe(true);
  if (ok.ok) {
    expect(ok.botName).toBe("@hob_slack");
    expect(ok.notes?.[0]).toContain("channels:history");
  }
});

it("私聊、频道点名、重试去重、Block Kit 表格与 markdown 块、两步上传、附件下载与表情短名", async () => {
  const id = await setup();
  hob!.faux.setResponses([
    text("## 总结\n\n**周六**出发\n\n---\n\n|项目|金额|\n|-|-:|\n|车票|[120](https://a.example/t)|\n\n<card title=\"趋势\"><trend labels=\"一|二|三\" values=\"1|3|2\" /></card>"),
    text("频道收到"),
  ]);
  const { ts, eventId } = fake.say("看这份图", {
    files: [{ id: "F_IN", name: "photo.png", mimetype: "image/png", size: PNG.length, url_private_download: `${fake.url}/files/photo.png` }],
  });
  // 模拟 Slack 重发同一事件（retry_attempt / retry_num）
  fake.pushEnvelope({
    type: "events_api",
    retry_attempt: 1,
    payload: { retry_num: 1, event_id: eventId, event: { type: "message", channel: DM, channel_type: "im", user: USER, text: "看这份图", ts } },
  });

  await until(() => fake.calls.some((c) => c.method === "files.completeUploadExternal"));
  await hob!.runtime.channels.idle();
  expect(fake.acks.length).toBeGreaterThanOrEqual(2);
  const posted = fake.posted()[0]!;
  expect(posted.body.blocks.some((b: any) => b.type === "markdown")).toBe(true);
  expect(posted.body.blocks.some((b: any) => b.type === "divider")).toBe(true);
  const table = posted.body.blocks.find((b: any) => b.type === "table");
  expect(table).toBeTruthy();
  expect(table.column_settings[1]).toMatchObject({ align: "right" });
  expect(fake.uploadedFiles.size).toBe(1);

  // 只收到一条用户消息（重试已去重）
  expect(hob!.runtime.router.items("hob").items.filter((i) => i.kind === "user")).toHaveLength(1);

  // 频道未点名忽略；同时收到 message + app_mention 去重只答一次
  fake.say("随便聊聊", { channel: CHAN, channel_type: "channel" });
  const chTs = "1700000999.000100";
  fake.pushEnvelope({ type: "events_api", payload: { event_id: "Ev-m1", event: { type: "message", channel: CHAN, channel_type: "channel", user: USER, text: `<@${BOT_USER}> 查一下`, ts: chTs } } });
  fake.pushEnvelope({ type: "events_api", payload: { event_id: "Ev-m2", event: { type: "app_mention", channel: CHAN, user: USER, text: `<@${BOT_USER}> 查一下`, ts: chTs } } });
  await until(() => fake.posted().some((c) => c.body.channel === CHAN));
  await hob!.runtime.channels.idle();
  expect(fake.posted().filter((c) => c.body.channel === CHAN)).toHaveLength(1);

  // 表情短名映射 & 未知表情抛错
  const conn = hob!.runtime.channels.live(id)!.conn;
  await conn.react!(`${DM}/${ts}`, "👍");
  expect(fake.calls.at(-1)).toMatchObject({ method: "reactions.add", body: { channel: DM, timestamp: ts, name: "+1" } });
  await expect(conn.react!(`${DM}/${ts}`, "🦄")).rejects.toThrow();
});

it("卡片按钮、确认框、弹窗（views.open）与斜杠命令", async () => {
  const lineId = await setup();
  hob!.faux.setResponses([
    text('<card title="行程"><input name="who" label="人数" type="number" required /><choice name="way" label="方式" options="高铁|自驾" /><date name="day" label="日期" /><time name="at" label="时间" /><toggle name="ins" label="买保险" /><button submit variant="primary">确认提交</button></card>'),
    text("行程已确认"),
  ]);
  fake.say("安排行程");
  await until(() => fake.posted().some((c) => c.body.blocks.some((b: any) => b.type === "actions")));

  fake.press("确认提交");
  await until(() => fake.calls.some((c) => c.method === "views.open"));
  const opened = fake.calls.find((c) => c.method === "views.open")!.body.view;
  expect(opened.blocks).toHaveLength(5);

  // Hob 重启以后，之前发出去的按钮照样弹窗
  await hob!.runtime.channels.startLine(lineId);
  await until(() => hob!.runtime.channels.live(lineId)?.status.state === "online");
  fake.press("确认提交");
  await until(() => fake.calls.filter((c) => c.method === "views.open").length === 2);
  expect(fake.calls.findLast((c) => c.method === "views.open")!.body.view).toEqual(opened);

  // 填得不对 → chat.postEphemeral 提示
  fake.submitModal(opened, {
    f_who: { who: { type: "plain_text_input", value: "几个人" } },
    f_way: { way: { type: "static_select", selected_option: { value: "高铁" } } },
    f_day: { day: { type: "datepicker", selected_date: "2026-05-01" } },
    f_at: { at: { type: "timepicker", selected_time: "09:30" } },
    f_ins: { ins: { type: "checkboxes", selected_options: [{ value: "true" }] } },
  });
  await until(() => fake.calls.some((c) => c.method === "chat.postEphemeral"));
  expect(fake.calls.find((c) => c.method === "chat.postEphemeral")!.body.text).toContain("人数");

  // 填完整提交 → chat.update 更新原消息
  fake.submitModal(opened, {
    f_who: { who: { type: "plain_text_input", value: "17" } },
    f_way: { way: { type: "static_select", selected_option: { value: "高铁" } } },
    f_day: { day: { type: "datepicker", selected_date: "2026-05-01" } },
    f_at: { at: { type: "timepicker", selected_time: "09:30" } },
    f_ins: { ins: { type: "checkboxes", selected_options: [{ value: "true" }] } },
  });
  await until(() => fake.posted().some((c) => c.method === "chat.postMessage" && c.body.text.includes("行程已确认")));
  const updated = fake.posted().findLast((c) => c.method === "chat.update")!;
  expect(updated.body.text).toContain("17");

  // 斜杠命令 /hob-status 映射到 /status
  fake.slash("/hob-help");
  await until(() => fake.posted().some((c) => c.body.text.includes("/hob-status")));
  expect(fake.posted().at(-1)!.body.text).not.toMatch(/\/(status|model|stop)\b/);
  fake.slash("/hob-status");
  await until(() => fake.posted().some((c) => c.body.text.includes("Hob")));
});

it("还原 Slack 改写过的文字；不在 Slack 上的文件不收，令牌不给别的网站", async () => {
  const id = await setup();
  hob!.faux.setResponses([text("看到了")]);
  fake.say("a &lt; b &amp;&amp; c，见 <https://a.example/x>、<https://a.example/y|说明>、<mailto:lin@a.example|lin@a.example>，问 <@U9|小周> 和 <#C9|周末>", {
    files: [{ id: "F_OUT", name: "外部.pdf", is_external: true, url_private: "https://files.elsewhere.example/a.pdf" }],
  });
  await until(() => fake.posted().some((c) => c.body.text.includes("看到了")));
  const [said] = hob!.runtime.router.items("hob").items.filter((i) => i.kind === "user") as any[];
  expect(said.text).toBe("a < b && c，见 https://a.example/x、说明 (https://a.example/y)、lin@a.example，问 @小周 和 #周末");
  expect(said.attachments ?? []).toHaveLength(0);
  for (const ref of ["https://files.elsewhere.example/a.pdf", "http://files.slack.com/a.pdf", "https://files.slack.com.elsewhere.example/a.pdf"])
    await expect(hob!.runtime.channels.live(id)!.conn.download!(ref)).rejects.toThrow("不在 Slack 上");
});

it("话题串与流式输出：串内用 chat.startStream/appendStream/stopStream，顶层私聊回退 update", async () => {
  const id = await setup({ topics: true });
  hob!.faux.setResponses([text("话题串已回复")]);
  const rootTs = "1700001000.000001";
  fake.pushEnvelope({ type: "events_api", payload: { event_id: "Ev-at", event: { type: "assistant_thread_started", assistant_thread: { channel_id: DM, thread_ts: rootTs, user_id: USER } } } });
  fake.say("聊一下预算", { thread_ts: rootTs });
  await until(() => fake.posted().some((c) => c.body.thread_ts === rootTs && c.body.text.includes("话题串已回复")));

  const [topic] = hob!.runtime.store.assistantTopics("hob");
  expect(topic).toBeTruthy();
  hob!.runtime.assistantTopics.rename("hob", topic!.id, "年度预算");
  await until(() => fake.calls.some((c) => c.method === "agents.sessions.rename" && c.body.title === "年度预算"));

  // 直接验证流式 draft 路径：串内走 startStream → appendStream → stopStream
  const conn = hob!.runtime.channels.live(id)!.conn;
  const started = await conn.draft!("d-stream", { chat: { chatId: DM, threadId: rootTs }, text: "第一段", blocks: [{ type: "text", spans: [{ text: "第一段" }] }] });
  expect(started && "id" in started).toBe(true);
  await conn.draft!("d-stream", { chat: { chatId: DM, threadId: rootTs }, text: "第一段第二段", blocks: [{ type: "text", spans: [{ text: "第一段第二段" }] }] }, (started as { id: string }).id);
  const done = await conn.send({ chat: { chatId: DM, threadId: rootTs }, draft: "d-stream", text: "第一段第二段第三段", blocks: [{ type: "text", spans: [{ text: "第一段第二段第三段" }] }] });
  expect(done.id).toBe((started as { id: string }).id);
  expect(fake.calls.some((c) => c.method === "chat.startStream")).toBe(true);
  expect(fake.calls.some((c) => c.method === "chat.appendStream" && c.body.markdown_text === "第二段")).toBe(true);
  expect(fake.calls.some((c) => c.method === "chat.stopStream" && c.body.markdown_text === "第三段")).toBe(true);

  // 顶层私聊 draft 走 postMessage + update + delete
  const dmDraft = await conn.draft!("d-dm", { chat: { chatId: DM }, text: "草稿一", blocks: [{ type: "text", spans: [{ text: "草稿一" }] }] });
  await conn.draft!("d-dm", { chat: { chatId: DM }, text: "草稿二", blocks: [{ type: "text", spans: [{ text: "草稿二" }] }] }, (dmDraft as { id: string }).id);
  await conn.draft!("d-dm", undefined, (dmDraft as { id: string }).id);
  expect(fake.calls.some((c) => c.method === "chat.delete")).toBe(true);
});

it("限流按 Retry-After 等待；发出后断线不重发；disconnect 无缝切新连接后再关旧连接；link_disabled 不重试", async () => {
  const id = await setup();
  let limited = false;
  fake.reply["chat.postMessage"] = () => {
    if (!limited) { limited = true; return { status: 429, body: { ok: false, error: "ratelimited" }, headers: { "retry-after": "0.05" } }; }
    return undefined;
  };
  const conn = hob!.runtime.channels.live(id)!.conn;
  await conn.send({ chat: { chatId: DM }, text: "限流消息", blocks: [{ type: "text", spans: [{ text: "限流消息" }] }] });
  expect(fake.calls.filter((c) => c.method === "chat.postMessage")).toHaveLength(2);

  // 发出后断线不重发
  delete fake.reply["chat.postMessage"];
  fake.drop = 1;
  await expect(conn.send({ chat: { chatId: DM }, text: "断线不重发", blocks: [{ type: "text", spans: [{ text: "断线不重发" }] }] })).rejects.toThrow(/无法连接到 Slack/);
  expect(fake.calls.filter((c) => c.body?.text === "断线不重发")).toHaveLength(0);

  // disconnect (refresh_requested)：新连接打开后才关闭旧连接
  expect(fake.socketOrder).toHaveLength(1);
  const firstSocket = fake.socketOrder[0]!;
  fake.pushEnvelope({ type: "disconnect", reason: "refresh_requested" }, firstSocket.ws);
  await until(() => fake.socketOrder.length === 2 && firstSocket.closedAt !== undefined);
  const secondSocket = fake.socketOrder[1]!;
  expect(secondSocket.openedAt).toBeLessThanOrEqual(firstSocket.closedAt!);
  expect(hob!.runtime.channels.live(id)?.status.state).toBe("online");

  // disconnect (link_disabled)：直接报错且不再重试
  const countBefore = fake.socketOrder.length;
  fake.pushEnvelope({ type: "disconnect", reason: "link_disabled" }, secondSocket.ws);
  await until(() => hob!.runtime.channels.lineView(id).status.state === "error");
  expect(hob!.runtime.channels.lineView(id).status.detail).toContain("Socket Mode");
  await new Promise((r) => setTimeout(r, 1200));
  expect(fake.socketOrder.length).toBe(countBefore);

  // 停用不留连接
  await hob!.runtime.channels.stop();
  await until(() => fake.sockets.size === 0);
}, 20_000);
