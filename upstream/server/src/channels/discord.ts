// Discord。走官方 HTTP API v10 和 Gateway v10 WebSocket，不依赖第三方 SDK，也走 Hob 的代理和限流。
// 协议以官方文档为准（v10）：
// - Gateway 与事件：https://discord.com/developers/docs/events/gateway 、gateway-events
// - 操作码与关闭码：https://discord.com/developers/docs/topics/opcodes-and-status-codes
// - 消息与附件：https://discord.com/developers/docs/resources/message 、reference
// - 频道与话题串：https://discord.com/developers/docs/resources/channel
// - 交互、按钮、选单、弹窗与命令：https://discord.com/developers/docs/interactions/receiving-and-responding 、application-commands 、components/reference
// - 权限与限流：https://discord.com/developers/docs/topics/permissions 、topics/rate-limits
import { setTimeout as sleep } from "node:timers/promises";
import { CUSTOM_OPTION_VALUE } from "simple-intelligent-ui";
import type { CardFieldNode } from "simple-intelligent-ui/render";
import { t } from "../../../shared/i18n.ts";
import { bullet, indent } from "./blocks.ts";
import { bodyOf, PlatformError, request, stayConnected, unreachable } from "./net.ts";
import type { ChannelBlock, ChannelButton, ChannelFile, ChannelInbound, ChannelMessage, ChannelPlatform, ChannelSpan, ChatRef } from "./types.ts";

const USER_AGENT = "DiscordBot (https://hob-bot.com, 1)";
const MAX_TEXT = 2000;
/** 官方上传文档默认单文件上限 20 MiB（未加速服务器实际可能更低） */
const MAX_FILE = 20 * 1024 * 1024;
const MAX_ATTACHMENTS = 10;
/** 边写边显示：单次请求超时与单频道改消息最小间隔（Discord 改消息限流约每 5 秒 5 次） */
const DRAFT_MS = 10_000;
const DRAFT_INTERVAL_MS = 1200;

/** 邀请链接仅请求 Hob 实际用到的权限：ADD_REACTIONS | VIEW_CHANNEL | SEND_MESSAGES | EMBED_LINKS | ATTACH_FILES | READ_MESSAGE_HISTORY | MANAGE_THREADS | CREATE_PUBLIC_THREADS | SEND_MESSAGES_IN_THREADS */
const INVITE_PERMISSIONS = String(
  (1n << 6n) | (1n << 10n) | (1n << 11n) | (1n << 14n) | (1n << 15n) | (1n << 16n) | (1n << 34n) | (1n << 35n) | (1n << 38n),
);

const FLAG_SUPPRESS_EMBEDS = 1 << 2;
const FLAG_EPHEMERAL = 1 << 6;
const FLAG_SUPPRESS_NOTIFICATIONS = 1 << 12;

const INTENT_GUILDS = 1 << 0;
const INTENT_GUILD_MESSAGES = 1 << 9;
const INTENT_DIRECT_MESSAGES = 1 << 12;
const INTENT_MESSAGE_CONTENT = 1 << 15;

const APP_FLAG_MESSAGE_CONTENT = 1n << 18n;
const APP_FLAG_MESSAGE_CONTENT_LIMITED = 1n << 19n;

/** 官方文档标记不可重试的 Gateway close code */
const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
/** 需要清空旧会话、重新 IDENTIFY 的 close code */
const RESET_SESSION_CODES = new Set([4007, 4009]);
const THREAD_CHANNEL_TYPES = new Set([10, 11, 12]);
const GUILD_TEXT_TYPES = new Set([0, 5]);
const ARGS_COMMANDS = new Set(["model", "think", "new", "title", "close"]);

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const inviteUrl = (appId: string) => `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(appId)}&permissions=${INVITE_PERMISSIONS}&scope=bot%20applications.commands`;
const hasMessageContentFlag = (app: { flags?: number; flags_new?: string }): boolean | undefined => {
  if (app.flags_new === undefined && app.flags === undefined) return undefined;
  const bits = BigInt(app.flags_new ?? app.flags ?? 0);
  return (bits & (APP_FLAG_MESSAGE_CONTENT | APP_FLAG_MESSAGE_CONTENT_LIMITED)) !== 0n;
};

class FatalGatewayError extends PlatformError {
  constructor(code: number, reason: string, message: string) {
    super(code, reason, message);
  }
}

function explain(code: number, reason: string): string {
  if (code === 401 || code === 4004 || code === 40001 || code === 50014) {
    return t("机器人令牌无效，请在 Discord 开发者后台的 Bot 页面核对或重新生成。");
  }
  if (code === 4014) {
    return t("未开启 Message Content Intent。请在 Discord 开发者后台的 Bot 页面开启该开关后重新连接。");
  }
  if (code === 4013) return t("Discord 网关 Intent 配置无效。");
  if (code === 4010 || code === 4011 || code === 4012) return t("Discord 网关连接被拒绝（{code}）。", { code: String(code) });
  if (code === 50001) return t("机器人缺少访问该频道的权限。");
  if (code === 50013) return t("机器人缺少执行该操作的权限，请检查服务器角色和频道权限。");
  if (code === 50007 || code === 50278) {
    return t("无法发送私信，请确认与机器人至少在一个共同服务器中，且服务器隐私设置允许接收成员私信。");
  }
  if (code === 50024 || code === 50003) return t("当前频道不支持该操作。");
  if (code === 40005 || code === 50045) return t("文件超过 Discord 的上传大小限制。");
  return t("Discord 返回 {code}：{reason}", { code: String(code), reason });
}

interface CallOptions {
  body?: object;
  files?: ChannelFile[];
  signal?: AbortSignal;
  timeout?: number;
  repeat?: boolean;
  /** 交互回调与 followup webhook 不需要 Bot Authorization 头 */
  noAuth?: boolean;
}

/** 限流桶键：同一频道、同一动作共用一个冷却时间，避免反复撞 429 */
const bucketKey = (method: string, path: string): string => {
  const normalized = path.replace(/\/messages\/[^/]+/g, "/messages/:id").replace(/\/reactions\/[^/]+/g, "/reactions/:emoji");
  return `${method} ${normalized}`;
};

function client(root: string, token: string) {
  const buckets = new Map<string, number>();
  const rememberBucket = (key: string, resetAt: number) => {
    if (buckets.size >= 200) buckets.delete(buckets.keys().next().value!);
    buckets.set(key, resetAt);
  };

  return async <T = unknown>(method: string, path: string, { body, files, signal, timeout, repeat, noAuth }: CallOptions = {}): Promise<T> => {
    const key = bucketKey(method, path);
    const idempotent = repeat ?? method !== "POST";
    const url = `${root}/api/v10/${path.replace(/^\//, "")}`;

    for (let tries = 0; ; tries += 1) {
      const waitUntil = buckets.get(key) ?? 0;
      const pause = waitUntil - Date.now();
      if (pause > 0 && pause <= 30_000) await sleep(pause, undefined, { signal });

      const headers: Record<string, string> = { "user-agent": USER_AGENT };
      if (!noAuth) headers.authorization = `Bot ${token}`;
      let payload: BodyInit | undefined;
      if (files?.length) {
        const form = new FormData();
        if (body) form.append("payload_json", JSON.stringify(body));
        files.forEach((file, index) => form.append(`files[${index}]`, new Blob([file.data as Uint8Array<ArrayBuffer>], { type: file.mime }), file.name));
        payload = form;
      } else if (body !== undefined) {
        headers["content-type"] = "application/json";
        payload = JSON.stringify(body);
      }

      const response = await request("Discord", url, {
        method, headers, signal, repeat: idempotent,
        timeout: timeout ?? (files?.length ? 600_000 : 60_000),
        ...(payload !== undefined ? { body: payload } : {}),
      });

      const remaining = response.headers.get("x-ratelimit-remaining");
      const resetAfter = Number(response.headers.get("x-ratelimit-reset-after") ?? "");
      if (remaining === "0" && Number.isFinite(resetAfter) && resetAfter > 0) {
        rememberBucket(key, Date.now() + Math.ceil(resetAfter * 1000));
      }

      if (response.status === 204) return undefined as T;
      const data = await response.json().catch(() => ({ message: response.statusText })) as Record<string, unknown>;
      if (response.ok) return data as T;

      if (response.status === 429) {
        const retryAfter = Number(data.retry_after ?? response.headers.get("retry-after") ?? resetAfter);
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 1;
        rememberBucket(key, Date.now() + Math.ceil(wait * 1000));
        if (wait <= 30 && tries < 3) {
          await sleep(Math.ceil(wait * 1000), undefined, { signal });
          continue;
        }
      }
      const code = typeof data.code === "number" && data.code > 0 ? data.code : response.status;
      const reason = typeof data.message === "string" && data.message ? data.message : response.statusText;
      throw new PlatformError(code, reason, explain(code, reason));
    }
  };
}
type Call = ReturnType<typeof client>;

// ---------- 发：Markdown、按钮、选单、弹窗 ----------

const escapeMd = (text: string) => text.replace(/[\\*_`~|[\]<>]/g, "\\$&");
const escapeLineStart = (text: string) => text.replace(/^(\s*)([#>+-]|\d+[.)])(?=\s)/gm, (_, space: string, mark: string) => `${space}${mark.slice(0, -1)}\\${mark.slice(-1)}`);

function renderSpans(spans: readonly ChannelSpan[]): string {
  return spans.map((span) => {
    if (!span.text.trim()) return span.text;
    const body = span.text.trim();
    const start = span.text.indexOf(body);
    const before = span.text.slice(0, start), after = span.text.slice(start + body.length);
    let out: string;
    if (span.code) {
      const ticks = "`".repeat(Math.max(1, ...[...body.matchAll(/`+/g)].map((m) => m[0].length + 1)));
      const pad = body.startsWith("`") || body.endsWith("`") ? " " : "";
      out = `${ticks}${pad}${body}${pad}${ticks}`;
    } else {
      out = escapeMd(body);
      if (span.strike) out = `~~${out}~~`;
      if (span.italic) out = `*${out}*`;
      if (span.bold) out = `**${out}**`;
    }
    if (span.href) {
      const [, addr] = /^(?:mailto|tel):(.*)/i.exec(span.href) ?? [];
      if (addr) out = body.includes(addr) ? out : `${out} (${escapeMd(addr)})`;
      // 名字本身就是网址的，Discord 不认 [网址](网址) 这种写法
      else out = body === span.href ? span.href : `[${out}](${span.href.replace(/\)/g, "%29")})`;
    }
    return `${before}${out}${after}`;
  }).join("").trim();
}

function renderBlocks(blocks: readonly ChannelBlock[], files: ChannelFile[], between = "\n\n"): string {
  return blocks.map((block): string => {
    switch (block.type) {
      case "text": {
        const text = renderSpans(block.spans);
        if (!text) return "";
        return block.role === "heading" ? `### ${text}` : escapeLineStart(text);
      }
      case "list":
        return block.items.map((item, index) => {
          const mark = block.start === undefined ? (bullet(item) ? "- " : "") : `${block.start + index}. `;
          return indent(renderBlocks(item.blocks, files, "\n"), mark);
        }).join("\n");
      case "code": {
        const fence = "`".repeat(Math.max(3, ...[...block.text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
        return `${fence}${block.language ?? ""}\n${block.text}\n${fence}`;
      }
      case "quote":
        return renderBlocks(block.blocks, files, "\n").replace(/^/gm, "> ");
      case "image":
        if (files.length < MAX_ATTACHMENTS) { files.push(block.file); return ""; }
        return t("[图片：{name}]", { name: block.alt || block.file.name });
      default:
        throw new Error(`Discord 不画 ${block.type}`);
    }
  }).filter(Boolean).join(between);
}

const toDiscordButton = (button: ChannelButton) => button.url
  ? { type: 2, style: 5, label: clip(button.label, 80), url: button.url.slice(0, 512) }
  : { type: 2, style: button.style === "primary" ? 1 : button.style === "danger" ? 4 : 2, label: clip(button.label, 80), custom_id: button.token! };

/**
 * 将按钮排版成 Discord Action Row（最多 5 行，每行最多 5 个按钮）。
 * 超过 5 行时，把纯选择按钮折成一个 String Select（单行最多 25 项），否则按每行 5 个重新打包。
 */
function renderComponents(rows: ChannelButton[][] | undefined): object[] {
  const nonEmpty = (rows ?? []).filter((row) => row.length > 0);
  if (!nonEmpty.length) return [];
  if (nonEmpty.length <= 5 && nonEmpty.every((row) => row.length <= 5)) {
    return nonEmpty.map((row) => ({ type: 1, components: row.map(toDiscordButton) }));
  }
  const all = nonEmpty.flat();
  const plainChoices = all.filter((item) => item.token && !item.url && !item.form && !item.style && !item.confirm);
  const others = all.filter((item) => !plainChoices.includes(item));
  const out: object[] = [];
  if (plainChoices.length > 5 && plainChoices.length <= 25 && Math.ceil(others.length / 5) <= 4) {
    out.push({
      type: 1,
      components: [{
        type: 3,
        custom_id: "__select__",
        placeholder: t("请选择"),
        min_values: 1,
        max_values: 1,
        options: plainChoices.map((item) => ({ label: clip(item.label, 100), value: item.token!.slice(0, 100) })),
      }],
    });
    for (let i = 0; i < others.length; i += 5) out.push({ type: 1, components: others.slice(i, i + 5).map(toDiscordButton) });
    return out.slice(0, 5);
  }
  for (let i = 0; i < all.length && out.length < 5; i += 5) out.push({ type: 1, components: all.slice(i, i + 5).map(toDiscordButton) });
  return out;
}

/** 构造 Discord Modal（type 9），使用官方文档推荐的 Label (type 18) 包裹输入组件，最多 5 项。 */
function buildModal(customId: string, title: string, fields: readonly CardFieldNode[]): object {
  const components: object[] = [];
  for (const field of fields) {
    if (components.length >= 5) break;
    const label = clip(`${field.label}${field.unit ? ` (${field.unit})` : ""}`, 45);
    const description = field.hint ? clip(field.hint, 100) : undefined;
    const wrap = (component: object) => ({ type: 18, label, ...(description ? { description } : {}), component });
    const said = field.value === undefined || field.value === null ? "" : String(field.value);

    if (field.kind === "choice" || field.kind === "choices") {
      const options = [...(field.options ?? []), ...(field.allowCustom ? [{ label: t("自己写"), value: CUSTOM_OPTION_VALUE }] : [])].slice(0, 25);
      const selected = new Set(Array.isArray(field.value) ? field.value.map(String) : said ? [said] : []);
      const required = Boolean(field.required && !field.allowCustom);
      components.push(wrap({
        type: 3,
        custom_id: field.name,
        placeholder: clip(field.placeholder || (field.kind === "choices" ? t("可多选") : t("请选择")), 150),
        required,
        min_values: required ? 1 : 0,
        max_values: field.kind === "choices" ? Math.max(1, options.length) : 1,
        options: options.map((option) => ({ label: clip(option.label, 100), value: option.value.slice(0, 100), ...(selected.has(option.value) ? { default: true } : {}) })),
      }));
      if (field.allowCustom && components.length < 5) {
        components.push({
          type: 18,
          label: clip(`${field.label} - ${t("自己写")}`, 45),
          component: { type: 4, custom_id: `${field.name}__custom`, style: 1, required: false, placeholder: clip(t("选择「自己写」时，请在此输入"), 100), max_length: 1000 },
        });
      }
    } else if (field.kind === "toggle") {
      components.push(wrap({ type: 23, custom_id: field.name, default: field.value === true }));
    } else {
      const hintPlaceholder = field.kind === "date" ? "YYYY-MM-DD" : field.kind === "time" ? "HH:mm" : field.kind === "datetime" ? "YYYY-MM-DD HH:mm" : t("请输入");
      const textInput: Record<string, unknown> = {
        type: 4,
        custom_id: field.name,
        style: field.multiline ? 2 : 1,
        required: Boolean(field.required),
        placeholder: clip(field.placeholder || hintPlaceholder, 100),
      };
      if (said) textInput.value = said.slice(0, 4000);
      if (field.minLength !== undefined) textInput.min_length = Math.max(0, Math.min(4000, field.minLength));
      if (field.maxLength !== undefined) textInput.max_length = Math.max(1, Math.min(4000, field.maxLength));
      components.push(wrap(textInput));
    }
  }
  return { custom_id: customId, title: clip(title || t("填写"), 45), components };
}

/** 从 MODAL_SUBMIT 的 data.components 中提取字段值（兼容 Label type 18 与旧版 Action Row type 1）。 */
function readModalValues(components: any[], fields: readonly CardFieldNode[]): Record<string, unknown> {
  const kindByName = new Map(fields.map((field) => [field.name, field.kind]));
  const values: Record<string, unknown> = {};
  const visit = (comp: any) => {
    if (!comp || typeof comp !== "object") return;
    if (comp.type === 18 && comp.component) return visit(comp.component);
    if (comp.type === 1 && Array.isArray(comp.components)) { for (const child of comp.components) visit(child); return; }
    const id = comp.custom_id as string | undefined;
    if (!id) return;
    if (comp.type === 4) {
      if (id.endsWith("__custom") && !comp.value) return;
      values[id] = comp.value ?? "";
    } else if (comp.type === 3) {
      const picked = Array.isArray(comp.values) ? comp.values.map(String) : [];
      values[id] = kindByName.get(id) === "choices" ? picked : (picked[0] ?? "");
    } else if (comp.type === 23) {
      values[id] = Boolean(comp.value);
    }
  };
  for (const item of components ?? []) visit(item);
  return values;
}

// ---------- 收 ----------

const messageId = (channelId: string, id: string) => `${channelId}/${id}`;
const splitId = (id: string): [string, string] => {
  const at = id.indexOf("/");
  return at < 0 ? ["", id] : [id.slice(0, at), id.slice(at + 1)];
};

const cappedSet = <K, V>(map: Map<K, V>, key: K, value: V, limit = 500) => {
  if (map.size >= limit) map.delete(map.keys().next().value!);
  map.set(key, value);
};

// ---------- 平台 ----------

interface DiscordUser { id: string; username: string; global_name?: string | null; bot?: boolean }
interface DiscordApp { id: string; name?: string; flags?: number; flags_new?: string; interactions_endpoint_url?: string | null }
interface DiscordChannel { id: string; type: number; name?: string | null; parent_id?: string | null; owner_id?: string | null; thread_metadata?: { archived?: boolean; locked?: boolean } }

/** root 只给测试换成假服务器。 */
export function discordPlatform(root = "https://discord.com"): ChannelPlatform {
  return {
    id: "discord",
    name: "Discord",
    get config() {
      return [
        { key: "token", title: t("机器人令牌"), description: t("在 Discord 开发者后台 Bot 页面重置并复制的令牌"), sensitive: true, required: true },
        { key: "channelId", title: t("话题频道编号"), description: t("可选。填写服务器文字频道编号后，启用话题的对话会在该频道中使用话题串（Thread）；留空则使用私聊。") },
      ];
    },
    get setup() {
      return [
        t("打开 [Discord 开发者后台](https://discord.com/developers/applications)，点击 **New Application** 创建应用并填写名称。"),
        t("进入左侧 **Bot** 页面，点击 **Reset Token** 获取机器人令牌，复制到下方。"),
        t("在同一页面找到 **Privileged Gateway Intents**，开启 **Message Content Intent** 并保存（在服务器频道中使用时需要开启；仅私聊时可不开）。"),
        t("保存后打开测试结果或线路页中的邀请链接，将机器人添加到所在服务器（Discord 要求至少存在一个共同服务器，才能向机器人发送私信）。"),
        t("在 Discord 中私聊该机器人，发送 Hob 显示的配对码。"),
      ].map((step, index) => `${index + 1}. ${step}`).join("\n");
    },
    capabilities: {
      maxText: MAX_TEXT, format: "markdown", blocks: ["list", "code", "quote"],
      images: true, mixed: true, files: true, maxFile: MAX_FILE,
      buttons: { perRow: 5, max: 25 },
      fields: { kinds: ["text", "number", "choice", "choices", "toggle", "date", "time", "datetime"], max: 5, dialog: true, options: 25, prefill: 4000 },
      edit: true, threads: true, silent: true, commandsMenu: true,
    },
    test: async ({ token = "", channelId = "" }) => {
      try {
        const call = client(root, token.trim());
        const [user, app] = await Promise.all([
          call<DiscordUser>("GET", "users/@me"),
          call<DiscordApp>("GET", "applications/@me"),
        ]);
        const notes: string[] = [];
        const mc = hasMessageContentFlag(app);
        if (mc === false) {
          notes.push(t("未开启 Message Content Intent。私聊可正常使用；若需在服务器频道中使用，请在 Discord 开发者后台的 Bot 页面开启该开关。"));
        }
        if (app.interactions_endpoint_url) {
          notes.push(t("该应用已配置 Interactions Endpoint URL，按钮、弹窗和斜杠命令不会送达 Hob。请清空该地址以使用网关接收交互。"));
        }
        const trimmedChannel = channelId.trim();
        if (trimmedChannel) {
          const channel = await call<DiscordChannel>("GET", `channels/${encodeURIComponent(trimmedChannel)}`);
          if (!GUILD_TEXT_TYPES.has(channel.type)) {
            return { ok: false, error: t("话题频道编号必须指向服务器中的文字频道。") };
          }
        }
        notes.push(t("邀请链接（仅含所需权限，添加至服务器后即可向机器人发送私信）：{url}", { url: inviteUrl(app.id) }));
        return { ok: true, botName: `@${user.username}`, notes };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
    connect(line) {
      const token = (line.secrets.token ?? "").trim();
      const homeChannelId = (line.config.channelId ?? "").trim() || undefined;
      const call = client(root, token);
      const closing = new AbortController();
      const fatal = new AbortController();
      const runSignal = AbortSignal.any([closing.signal, fatal.signal]);

      let me: DiscordUser | undefined;
      let appId = "";
      let messageContentEnabled = true;
      let receiving: Promise<void> | undefined;
      let socket: WebSocket | undefined;
      let sessionId: string | undefined;
      let resumeUrl: string | undefined;
      let seq: number | null = null;
      let dmTopicNote = false;

      /** threadId -> { parentId, name, archived } */
      const threads = new Map<string, { parentId: string; name?: string; archived?: boolean }>();
      /** callbackId -> { interactionToken, expiresAt } */
      const callbacks = new Map<string, { interactionToken: string; expiresAt: number }>();
      /** draftId -> { id, text } */
      const drafts = new Map<string, { id: string; text: string }>();
      /** channelId -> last edit timestamp（控制改消息速率在 5 次 / 5 秒以内） */
      const lastEditAt = new Map<string, number>();

      const online = () => {
        const notes: string[] = [];
        if (!messageContentEnabled) {
          notes.push(t("未开启 Message Content Intent。私聊可正常使用；若需在服务器频道中使用，请在 Discord 开发者后台的 Bot 页面开启该开关。"));
        }
        if (dmTopicNote) {
          notes.push(t("Discord 私聊不支持话题串，当前仍使用私聊收发。如需使用服务器频道的话题串，请在线路配置中填写「话题频道编号」。"));
        }
        line.status({
          state: "online",
          ...(me ? { botName: `@${me.username}` } : {}),
          ...(notes.length ? { notes } : {}),
          capabilities: { threads: Boolean(homeChannelId) },
        });
      };

      const failFatal = (error: Error) => {
        line.status({ state: "error", detail: error.message });
        fatal.abort();
      };

      const resolveChat = async (channelId: string, channelType?: number): Promise<ChatRef> => {
        const cached = threads.get(channelId);
        if (cached) return { chatId: cached.parentId, threadId: channelId };
        if (channelType !== undefined && THREAD_CHANNEL_TYPES.has(channelType)) {
          const info = await call<DiscordChannel>("GET", `channels/${channelId}`, { signal: runSignal }).catch(() => undefined);
          if (info?.parent_id) {
            cappedSet(threads, channelId, { parentId: info.parent_id, name: info.name ?? undefined, archived: info.thread_metadata?.archived });
            return { chatId: info.parent_id, threadId: channelId };
          }
        }
        return { chatId: channelId };
      };

      const handleDispatch = async (eventType: string, data: any) => {
        if (eventType === "GUILD_CREATE" || eventType === "THREAD_LIST_SYNC") {
          for (const thread of data.threads ?? []) {
            if (thread?.id && thread.parent_id) {
              cappedSet(threads, thread.id, { parentId: thread.parent_id, name: thread.name ?? undefined, archived: thread.thread_metadata?.archived });
            }
          }
          return;
        }
        if (eventType === "THREAD_CREATE") {
          if (!data?.id || !data.parent_id) return;
          cappedSet(threads, data.id, { parentId: data.parent_id, name: data.name ?? undefined, archived: data.thread_metadata?.archived });
          if (data.newly_created) {
            line.inbound({
              kind: "thread",
              chat: { chatId: data.parent_id, threadId: data.id },
              action: "created",
              ...(data.name ? { title: data.name } : {}),
              ...(data.owner_id ? { from: { userId: data.owner_id } } : {}),
            });
          }
          return;
        }
        if (eventType === "THREAD_UPDATE") {
          if (!data?.id || !data.parent_id) return;
          const prev = threads.get(data.id);
          const nextName = data.name ?? undefined;
          const nextArchived = Boolean(data.thread_metadata?.archived);
          cappedSet(threads, data.id, { parentId: data.parent_id, name: nextName, archived: nextArchived });
          if (!prev) return;
          const chat: ChatRef = { chatId: data.parent_id, threadId: data.id };
          if (nextName && nextName !== prev.name) line.inbound({ kind: "thread", chat, action: "renamed", title: nextName });
          if (nextArchived && !prev.archived) line.inbound({ kind: "thread", chat, action: "closed" });
          else if (!nextArchived && prev.archived) line.inbound({ kind: "thread", chat, action: "reopened" });
          return;
        }
        if (eventType === "THREAD_DELETE") {
          if (!data?.id || !data.parent_id) return;
          threads.delete(data.id);
          line.inbound({ kind: "thread", chat: { chatId: data.parent_id, threadId: data.id }, action: "deleted" });
          return;
        }
        if (eventType === "MESSAGE_CREATE") {
          if (!data?.author || data.author.bot || data.author.id === me?.id) return;
          const isPrivate = !data.guild_id || data.channel_type === 1;
          const chat = await resolveChat(data.channel_id, data.channel_type);
          let text = typeof data.content === "string" ? data.content : "";
          const mentionRe = me ? new RegExp(`<@!?${me.id}>`, "g") : undefined;
          if (!isPrivate) {
            const inHome = homeChannelId && chat.chatId === homeChannelId;
            const mentioned = Boolean(me && (data.mentions?.some((u: any) => u.id === me!.id) || mentionRe?.test(text)));
            const repliedToMe = Boolean(me && data.referenced_message?.author?.id === me.id);
            const isCommand = text.trim().startsWith("/");
            if (!inHome && !mentioned && !repliedToMe && !isCommand) return;
            if (mentionRe) text = text.replace(mentionRe, "").trim();
          }
          const files = (data.attachments ?? []).map((att: any) => ({
            ref: String(att.url),
            name: String(att.filename || "file"),
            ...(att.content_type ? { mime: String(att.content_type) } : {}),
            ...(typeof att.size === "number" ? { size: att.size } : {}),
          }));
          if (!text.trim() && !files.length) return;
          const replyRef = data.type !== 21 && data.message_reference?.message_id ? messageId(data.channel_id, data.message_reference.message_id) : undefined;
          line.inbound({
            kind: "message",
            chat,
            private: isPrivate,
            from: { userId: String(data.author.id), name: String(data.author.global_name || data.author.username || "") },
            messageId: messageId(data.channel_id, data.id),
            text,
            ...(files.length ? { files } : {}),
            ...(replyRef ? { replyTo: replyRef } : {}),
          });
          return;
        }
        if (eventType === "INTERACTION_CREATE") {
          await handleInteraction(data);
        }
      };

      const ackInteraction = (id: string, interactionToken: string, payload: object) =>
        call("POST", `interactions/${id}/${interactionToken}/callback`, { body: payload, noAuth: true, signal: runSignal, timeout: 10_000 });

      const handleInteraction = async (ix: any) => {
        const user: DiscordUser | undefined = ix.member?.user ?? ix.user;
        if (!user || user.bot) return;
        const from = { userId: String(user.id), name: String(user.global_name || user.username || "") };
        const isPrivate = !ix.guild_id;
        const chat = await resolveChat(ix.channel_id, ix.channel?.type);
        const ixId = String(ix.id), ixToken = String(ix.token);

        if (ix.type === 2) {
          // APPLICATION_COMMAND（斜杠命令）：3 秒内先 deferred，再清理占位并交 Hob 统一处理
          const name = String(ix.data?.name ?? "");
          const args = (ix.data?.options ?? []).map((opt: any) => String(opt.value ?? "")).filter(Boolean).join(" ").trim();
          await ackInteraction(ixId, ixToken, { type: 5, data: { flags: FLAG_EPHEMERAL } });
          void call("DELETE", `webhooks/${appId}/${ixToken}/messages/@original`, { noAuth: true, signal: runSignal }).catch(() => undefined);
          line.inbound({
            kind: "message",
            chat,
            private: isPrivate,
            from,
            messageId: `ix-${ixId}`,
            text: `/${name}${args ? ` ${args}` : ""}`,
          });
          return;
        }

        if (ix.type === 3) {
          // MESSAGE_COMPONENT（按钮或选单）
          const msgId = ix.message ? messageId(ix.channel_id, ix.message.id) : "";
          const actionToken = ix.data?.component_type === 3 ? String(ix.data.values?.[0] ?? "") : String(ix.data?.custom_id ?? "");
          if (!actionToken) return;
          const form = line.form(msgId, actionToken);
          if (form) {
            // 带弹窗表单的按钮：必须直接以 type 9 (MODAL) 作为初始响应，不能先 deferred
            await ackInteraction(ixId, ixToken, { type: 9, data: buildModal(actionToken, form.title, form.fields) });
            return;
          }
          await ackInteraction(ixId, ixToken, { type: 6 });
          cappedSet(callbacks, ixId, { interactionToken: ixToken, expiresAt: Date.now() + 14 * 60_000 });
          line.inbound({ kind: "action", chat, from, messageId: msgId, token: actionToken, callbackId: ixId });
          return;
        }

        if (ix.type === 5) {
          // MODAL_SUBMIT
          const msgId = ix.message ? messageId(ix.channel_id, ix.message.id) : "", actionToken = String(ix.data?.custom_id ?? "");
          await ackInteraction(ixId, ixToken, { type: 6 });
          cappedSet(callbacks, ixId, { interactionToken: ixToken, expiresAt: Date.now() + 14 * 60_000 });
          const values = readModalValues(ix.data?.components ?? [], line.form(msgId, actionToken)?.fields ?? []);
          line.inbound({ kind: "action", chat, from, messageId: msgId, token: actionToken, values, callbackId: ixId });
        }
      };

      const gatewayQuery = (baseUrl: string) => {
        const url = new URL(baseUrl);
        url.searchParams.set("v", "10");
        url.searchParams.set("encoding", "json");
        return url.href;
      };

      const receive = async (alive: () => void) => {
        if (!token) throw new FatalGatewayError(4004, "missing token", explain(4004, "missing token"));
        let gatewayBase = resumeUrl;
        if (!me || !appId || !gatewayBase) {
          const [app, gw] = await Promise.all([
            call<DiscordApp>("GET", "applications/@me", { signal: runSignal }),
            call<{ url: string }>("GET", "gateway/bot", { signal: runSignal }),
          ]);
          appId = app.id;
          const mc = hasMessageContentFlag(app);
          messageContentEnabled = mc !== false;
          gatewayBase = gw.url;
        }
        const intents = INTENT_GUILDS | INTENT_GUILD_MESSAGES | INTENT_DIRECT_MESSAGES | (messageContentEnabled ? INTENT_MESSAGE_CONTENT : 0);
        const wsUrl = gatewayQuery(gatewayBase);
        const ws = new WebSocket(wsUrl);
        socket = ws;

        let firstBeat: NodeJS.Timeout | undefined;
        let beat: NodeJS.Timeout | undefined;
        let acked = true;
        const clearTimers = () => {
          if (firstBeat) { clearTimeout(firstBeat); firstBeat = undefined; }
          if (beat) { clearInterval(beat); beat = undefined; }
        };
        const sendJson = (payload: object) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
        };
        const sendBeat = () => {
          if (!acked) { ws.close(4000, "heartbeat timeout"); return; }
          acked = false;
          sendJson({ op: 1, d: seq });
        };

        await new Promise<void>((done, fail) => {
          let settled = false;
          const finish = (error?: Error) => {
            if (settled) return;
            settled = true;
            clearTimers();
            runSignal.removeEventListener("abort", onAbort);
            if (socket === ws) socket = undefined;
            if (error) fail(error); else done();
          };
          const onAbort = () => { try { ws.close(1000); } catch { /* ignore */ } finish(); };
          runSignal.addEventListener("abort", onAbort, { once: true });

          ws.onmessage = ({ data }) => {
            let packet: { op: number; t?: string | null; s?: number | null; d?: any };
            try { packet = JSON.parse(typeof data === "string" ? data : Buffer.from(data as ArrayBuffer).toString()); } catch { return; }
            if (typeof packet.s === "number") seq = packet.s;

            if (packet.op === 10) {
              const interval = Number(packet.d?.heartbeat_interval) || 41_250;
              acked = true;
              clearTimers();
              firstBeat = setTimeout(() => {
                sendBeat();
                beat = setInterval(sendBeat, interval);
                beat.unref();
              }, Math.max(10, Math.floor(interval * Math.random())));
              firstBeat.unref();
              if (sessionId && resumeUrl && seq !== null) {
                sendJson({ op: 6, d: { token, session_id: sessionId, seq } });
              } else {
                sendJson({ op: 2, d: { token, intents, properties: { os: process.platform, browser: "hob", device: "hob" } } });
              }
              return;
            }
            if (packet.op === 1) { sendJson({ op: 1, d: seq }); return; }
            if (packet.op === 11) { acked = true; return; }
            if (packet.op === 7) { ws.close(4000, "reconnect"); return; }
            if (packet.op === 9) {
              if (!packet.d) { sessionId = undefined; resumeUrl = undefined; seq = null; }
              ws.close(packet.d ? 4000 : 1000, "invalid session");
              return;
            }
            if (packet.op === 0 && packet.t) {
              if (packet.t === "READY") {
                me = packet.d.user;
                if (packet.d.application?.id) appId = packet.d.application.id;
                sessionId = packet.d.session_id;
                resumeUrl = packet.d.resume_gateway_url || gatewayBase;
                alive();
                return;
              }
              if (packet.t === "RESUMED") { alive(); return; }
              void handleDispatch(packet.t, packet.d).catch((error) => console.error(`Discord 事件处理失败（${packet.t}）：`, error instanceof Error ? error.message : String(error)));
            }
          };

          ws.onerror = (event) => finish(new Error(unreachable("Discord", (event as ErrorEvent).message || "WebSocket")));
          ws.onclose = ({ code, reason }) => {
            if (runSignal.aborted) return finish();
            if (FATAL_CLOSE_CODES.has(code)) {
              sessionId = undefined; resumeUrl = undefined; seq = null;
              return finish(new FatalGatewayError(code, reason || String(code), explain(code, reason || String(code))));
            }
            if (RESET_SESSION_CODES.has(code)) { sessionId = undefined; resumeUrl = undefined; seq = null; }
            finish();
          };
        });
      };

      const buildPayload = (message: ChannelMessage, forEdit = false) => {
        const files: ChannelFile[] = [];
        const text = renderBlocks(message.blocks, files);
        if (message.file && files.length < MAX_ATTACHMENTS) files.push(message.file);
        // Hob 按它自己的 Markdown 量长度，这里的转义略多：超了就用 Hob 那一份，它一定放得下
        const content = text.length > MAX_TEXT ? message.text : text;
        const components = renderComponents(message.buttons);
        const flags = FLAG_SUPPRESS_EMBEDS | (message.silent && !forEdit ? FLAG_SUPPRESS_NOTIFICATIONS : 0);
        const body: Record<string, unknown> = {
          content,
          allowed_mentions: { parse: [] },
          flags,
          ...(forEdit || components.length ? { components } : {}),
          ...(files.length ? { attachments: files.map((file, id) => ({ id, filename: file.name })) } : forEdit ? { attachments: [] } : {}),
          ...(!forEdit && message.replyTo ? { message_reference: { message_id: splitId(message.replyTo)[1], fail_if_not_exists: false } } : {}),
        };
        return { body, files, content };
      };

      const channelOf = (chat: ChatRef) => chat.threadId ?? chat.chatId;

      return {
        start: async () => {
          receiving = stayConnected(runSignal, receive, (error) => {
            if (error instanceof FatalGatewayError || (error instanceof PlatformError && (error.code === 401 || error.code === 40001 || error.code === 50014))) {
              failFatal(error);
              return;
            }
            if (error) line.status({ state: "error", detail: error.message });
            else online();
          });
        },
        stop: async () => {
          closing.abort();
          try { socket?.close(1000); } catch { /* ignore */ }
          await receiving;
          drafts.clear();
          callbacks.clear();
          lastEditAt.clear();
        },
        send: async (message) => {
          const channelId = channelOf(message.chat);
          const { body, files } = buildPayload(message, false);
          if (message.draft) {
            const open = drafts.get(message.draft);
            if (open) {
              drafts.delete(message.draft);
              const [draftChannel, draftMsgId] = splitId(open.id);
              if (draftChannel === channelId) {
                try {
                  const edited = buildPayload(message, true);
                  await call("PATCH", `channels/${draftChannel}/messages/${draftMsgId}`, { body: edited.body, files: edited.files });
                  lastEditAt.set(draftChannel, Date.now());
                  return { id: open.id };
                } catch (error) {
                  if (!(error instanceof PlatformError)) throw error;
                }
              }
            }
          }
          const sent = await call<{ id: string }>("POST", `channels/${channelId}/messages`, { body, files });
          const fullId = messageId(channelId, sent.id);
          return { id: fullId };
        },
        edit: async (id, message) => {
          const [channelId, msgId] = splitId(id);
          const { body, files } = buildPayload(message, true);
          await call("PATCH", `channels/${channelId}/messages/${msgId}`, { body, files });
          lastEditAt.set(channelId, Date.now());
        },
        draft: async (id, message, shown) => {
          const open = drafts.get(id);
          const existing = shown ?? open?.id;
          if (!message) {
            drafts.delete(id);
            if (existing) {
              const [channelId, msgId] = splitId(existing);
              await call("DELETE", `channels/${channelId}/messages/${msgId}`, { timeout: DRAFT_MS }).catch((error) => {
                if (!(error instanceof PlatformError) || (error.code !== 10008 && error.code !== 404)) throw error;
              });
            }
            return undefined;
          }
          const channelId = channelOf(message.chat);
          const { body, files, content } = buildPayload(message, Boolean(existing));
          if (!content && !files.length) return undefined;
          const draftSignal = AbortSignal.any([closing.signal, AbortSignal.timeout(DRAFT_MS)]);
          if (!existing) {
            const sent = await call<{ id: string }>("POST", `channels/${channelId}/messages`, { body, files, signal: draftSignal, timeout: DRAFT_MS });
            const fullId = messageId(channelId, sent.id);
            drafts.set(id, { id: fullId, text: content });
            lastEditAt.set(channelId, Date.now());
            return { id: fullId };
          }
          if (open?.text === content) return undefined;
          const now = Date.now();
          if (now - (lastEditAt.get(channelId) ?? 0) < DRAFT_INTERVAL_MS) return undefined;
          const [draftChannel, msgId] = splitId(existing);
          await call("PATCH", `channels/${draftChannel}/messages/${msgId}`, { body, files, signal: draftSignal, timeout: DRAFT_MS });
          drafts.set(id, { id: existing, text: content });
          lastEditAt.set(draftChannel, Date.now());
          return undefined;
        },
        notice: async (callbackId, text) => {
          const entry = callbacks.get(callbackId);
          callbacks.delete(callbackId);
          if (!text) return;
          if (!entry || Date.now() > entry.expiresAt) throw new Error(t("Discord 交互回应已过期。"));
          await call("POST", `webhooks/${appId}/${entry.interactionToken}`, {
            body: { content: clip(text, MAX_TEXT), flags: FLAG_EPHEMERAL },
            noAuth: true,
          });
        },
        download: async (ref) => {
          const response = await request("Discord", ref, { headers: { "user-agent": USER_AGENT }, repeat: true, timeout: 600_000 });
          if (!response.ok) throw new Error(explain(response.status, response.statusText));
          return bodyOf(response);
        },
        typing: async (chat) => {
          await call("POST", `channels/${channelOf(chat)}/typing`, { repeat: true });
        },
        react: async (id, emoji) => {
          const [channelId, msgId] = splitId(id);
          await call("PUT", `channels/${channelId}/messages/${msgId}/reactions/${encodeURIComponent(emoji)}/@me`);
        },
        ensureChat: async ({ topics, owner }) => {
          if (!topics) return owner.chatId;
          if (homeChannelId) return homeChannelId;
          if (!dmTopicNote) { dmTopicNote = true; online(); }
          return owner.chatId;
        },
        createThread: async (chatId, title) => {
          const created = await call<DiscordChannel>("POST", `channels/${chatId}/threads`, { body: { name: clip(title, 100), type: 11 } });
          cappedSet(threads, created.id, { parentId: chatId, name: created.name ?? title, archived: false });
          return created.id;
        },
        renameThread: async (chat, title) => {
          if (!chat.threadId) return;
          const next = clip(title, 100);
          await call("PATCH", `channels/${chat.threadId}`, { body: { name: next } });
          const cur = threads.get(chat.threadId);
          if (cur) cur.name = next;
        },
        closeThread: async (chat) => {
          if (!chat.threadId) return;
          await call("PATCH", `channels/${chat.threadId}`, { body: { archived: true } });
          const cur = threads.get(chat.threadId);
          if (cur) cur.archived = true;
        },
        reopenThread: async (chat) => {
          if (!chat.threadId) return;
          await call("PATCH", `channels/${chat.threadId}`, { body: { archived: false } });
          const cur = threads.get(chat.threadId);
          if (cur) cur.archived = false;
        },
        setCommands: async (_chatId, commands) => {
          if (!appId) return;
          await call("PUT", `applications/${appId}/commands`, {
            body: commands.map(({ name, description }) => ({
              name: name.toLowerCase().slice(0, 32),
              description: clip(description || name, 100),
              type: 1,
              contexts: [0, 1, 2],
              ...(ARGS_COMMANDS.has(name) ? { options: [{ type: 3, name: "args", description: clip(description || name, 100), required: false }] } : {}),
            })),
          });
        },
      };
    },
  };
}
