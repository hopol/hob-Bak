// Slack。走官方 Web API 与 Socket Mode（apps.connections.open），无需公网地址，不依赖第三方 SDK，也走 Hob 的代理和限流。
// 协议以官方文档为准（2026）：
// - Socket Mode：https://docs.slack.dev/apis/events-api/using-socket-mode 、reference/methods/apps.connections.open
// - App Manifest：https://docs.slack.dev/reference/app-manifest 、app-manifests（新应用使用 features.agent_view）
// - Block Kit：https://docs.slack.dev/reference/block-kit/blocks/markdown-block 、table-block 、actions-block 、input-block
// - 流式输出与助手会话：https://docs.slack.dev/reference/methods/chat.startStream 、chat.appendStream 、chat.stopStream 、agents.sessions.setStatus 、agents.sessions.rename
// - 消息、弹窗、文件与表情：https://docs.slack.dev/reference/methods/chat.postMessage 、chat.update 、chat.delete 、chat.postEphemeral 、views.open 、files.getUploadURLExternal 、files.completeUploadExternal 、reactions.add
// - 限流：https://docs.slack.dev/apis/web-api/rate-limits
import { setTimeout as sleep } from "node:timers/promises";
import { CUSTOM_OPTION_VALUE } from "simple-intelligent-ui";
import type { CardFieldNode } from "simple-intelligent-ui/render";
import { t } from "../../../shared/i18n.ts";
import { blocksText, plain } from "./blocks.ts";
import { bodyOf, PlatformError, request, stayConnected, unreachable } from "./net.ts";
import type { ChannelBlock, ChannelButton, ChannelFile, ChannelInbound, ChannelMessage, ChannelPlatform, ChannelSpan, ChatRef } from "./types.ts";

/** Slack markdown block 累计上限 12,000 字，table block 上限 10,000 字 */
const MAX_TEXT = 10_000;
const MAX_BLOCKS = 45;
const MAX_FILE = 100_000_000;
const DRAFT_MS = 10_000;
/** 多久换一条新连接 */
const RENEW_MS = 10 * 60_000;

/** 测试凭据时必须具备的 Bot 权限 */
const REQUIRED_SCOPES = ["chat:write", "im:history", "app_mentions:read", "files:read", "files:write", "reactions:write"];
const RECOMMENDED_SCOPES = ["channels:history", "groups:history", "commands"];

/** 常用 emoji → Slack 短名；不在表中的抛错，由 Hob 回退为发送表情文字 */
const REACTIONS: Record<string, string> = {
  "👍": "+1", "👎": "-1", "❤": "heart", "👏": "clap", "🙏": "pray", "💪": "muscle", "👌": "ok_hand",
  "✅": "white_check_mark", "❌": "x", "🎉": "tada", "🔥": "fire", "😂": "joy", "😄": "smile",
  "😊": "blush", "👀": "eyes", "💯": "100", "🤔": "thinking_face", "😢": "cry", "😮": "open_mouth",
  "🌹": "rose", "🏆": "trophy", "⭐": "star", "🚀": "rocket", "💡": "bulb", "🙌": "raised_hands",
};

/** 不可重试的 Slack 认证/配置错误 */
const FATAL_ERRORS = new Set(["invalid_auth", "not_authed", "token_revoked", "account_inactive", "not_allowed_token_type", "missing_scope"]);

/** 官方 App Manifest（v2.1，Socket Mode + Agent View + Hob 全部命令） */
export const SLACK_MANIFEST = {
  _metadata: { major_version: 2, minor_version: 1 },
  display_information: {
    name: "Hob",
    description: "Connect your Hob assistant to Slack",
  },
  features: {
    app_home: {
      home_tab_enabled: false,
      messages_tab_enabled: true,
      messages_tab_read_only_enabled: false,
    },
    agent_view: {
      agent_description: "Personal assistant connected to Hob",
    },
    bot_user: {
      display_name: "Hob",
      always_online: true,
    },
    slash_commands: [
      { command: "/hob-help", description: "Show available Hob commands", should_escape: false },
      { command: "/hob-status", description: "Show current conversation status", should_escape: false },
      { command: "/hob-model", description: "View or switch the model", usage_hint: "[model] [thinking]", should_escape: false },
      { command: "/hob-think", description: "View or switch thinking level", usage_hint: "[level]", should_escape: false },
      { command: "/hob-tasks", description: "View or stop running tasks", should_escape: false },
      { command: "/hob-usage", description: "Show usage for today and the last 7 days", should_escape: false },
      { command: "/hob-stop", description: "Stop the current reply", should_escape: false },
      { command: "/hob-new", description: "Start a new topic", usage_hint: "[title]", should_escape: false },
      { command: "/hob-topics", description: "Switch active topic", should_escape: false },
      { command: "/hob-title", description: "Rename current topic", usage_hint: "title", should_escape: false },
      { command: "/hob-close", description: "Close current topic", should_escape: false },
    ],
  },
  oauth_config: {
    scopes: {
      bot: [
        "app_mentions:read",
        "assistant:write",
        "channels:history",
        "chat:write",
        "commands",
        "files:read",
        "files:write",
        "groups:history",
        "im:history",
        "im:read",
        "im:write",
        "mpim:history",
        "reactions:write",
        "users:read",
      ],
    },
  },
  settings: {
    event_subscriptions: {
      bot_events: [
        "app_mention",
        "assistant_thread_started",
        "message.channels",
        "message.groups",
        "message.im",
        "message.mpim",
      ],
    },
    interactivity: { is_enabled: true },
    org_deploy_enabled: false,
    socket_mode_enabled: true,
    token_rotation_enabled: false,
  },
} as const;

export const SLACK_MANIFEST_URL = `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(SLACK_MANIFEST))}`;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const plainText = (text: string, max = 2000) => ({ type: "plain_text", text: clip(text || " ", max), emoji: true });

class FatalSlackError extends PlatformError {
  constructor(reason: string, message: string) {
    super(401, reason, message);
  }
}

function explain(error: string, needed?: string): string {
  if (error === "invalid_auth" || error === "not_authed" || error === "token_revoked" || error === "account_inactive") {
    return t("Slack 令牌无效或已撤销，请在 Slack 应用后台核对 Bot Token 和 App-Level Token。");
  }
  if (error === "not_allowed_token_type") {
    return t("Slack 令牌类型不匹配，请确认 Bot Token 以 xoxb- 开头、App-Level Token 以 xapp- 开头。");
  }
  if (error === "missing_scope") {
    return needed
      ? t("Slack 应用缺少权限（{scope}），请在应用后台补充权限并重新安装到工作区。", { scope: needed })
      : t("Slack 应用缺少所需权限，请在应用后台补充权限并重新安装到工作区。");
  }
  if (error === "link_disabled") {
    return t("Slack 应用的 Socket Mode 已关闭，请在应用后台开启 Socket Mode 后重新连接。");
  }
  if (error === "channel_not_found" || error === "not_in_channel") {
    return t("机器人无法访问该频道，请先将机器人邀请进入该频道。");
  }
  if (error === "is_archived") return t("该频道已归档，无法发送消息。");
  if (error === "expired_trigger_id") return t("Slack 弹窗触发已过期，请重新点击按钮。");
  return t("Slack 返回错误：{reason}", { reason: error });
}

interface CallOptions {
  token?: string;
  body?: Record<string, unknown>;
  form?: Record<string, string>;
  signal?: AbortSignal;
  timeout?: number;
  repeat?: boolean;
}

const NON_REPEAT = new Set(["chat.postMessage", "chat.startStream", "chat.postEphemeral", "files.completeUploadExternal"]);

function client(root: string, defaultToken: string) {
  return async <T = any>(method: string, { token = defaultToken, body, form, signal, timeout = 60_000, repeat }: CallOptions = {}): Promise<{ data: T; headers: Headers }> => {
    const idempotent = repeat ?? !NON_REPEAT.has(method);
    const url = `${root}/api/${method}`;
    for (let tries = 0; ; tries += 1) {
      const headers: Record<string, string> = { authorization: `Bearer ${token}` };
      let payload: BodyInit | undefined;
      if (form) {
        headers["content-type"] = "application/x-www-form-urlencoded";
        payload = new URLSearchParams(form).toString();
      } else if (body !== undefined) {
        headers["content-type"] = "application/json; charset=utf-8";
        payload = JSON.stringify(body);
      }
      const response = await request("Slack", url, { method: "POST", headers, signal, timeout, repeat: idempotent, ...(payload !== undefined ? { body: payload } : {}) });
      if (response.status === 429) {
        const wait = Number(response.headers.get("retry-after") ?? "1") || 1;
        if (wait <= 30 && tries < 3) {
          await sleep(Math.ceil(wait * 1000), undefined, { signal });
          continue;
        }
        throw new PlatformError(429, "ratelimited", explain("ratelimited"));
      }
      const data = await response.json().catch(() => ({ ok: false, error: response.statusText || `http_${response.status}` })) as Record<string, unknown>;
      if (data.ok) return { data: data as T, headers: response.headers };
      const err = String(data.error ?? `http_${response.status}`);
      if (err === "ratelimited") {
        const wait = Number(response.headers.get("retry-after") ?? "1") || 1;
        if (wait <= 30 && tries < 3) {
          await sleep(Math.ceil(wait * 1000), undefined, { signal });
          continue;
        }
      }
      const needed = typeof data.needed === "string" ? data.needed : undefined;
      const msg = explain(err, needed);
      if (FATAL_ERRORS.has(err)) throw new FatalSlackError(err, msg);
      throw new PlatformError(response.status || 400, err, msg);
    }
  };
}
type Call = ReturnType<typeof client>;

// ---------- 发：Block Kit（markdown / table / divider / actions / modal） ----------

function spansToRichText(spans: readonly ChannelSpan[]): object[] {
  const out: object[] = [];
  for (const span of spans) {
    if (!span.text) continue;
    const style: Record<string, boolean> = {};
    if (span.bold) style.bold = true;
    if (span.italic) style.italic = true;
    if (span.strike) style.strike = true;
    if (span.code) style.code = true;
    const hasStyle = Object.keys(style).length > 0;
    if (span.href && /^https?:\/\//i.test(span.href)) {
      out.push({ type: "link", url: span.href, text: span.text, ...(hasStyle ? { style } : {}) });
    } else {
      out.push({ type: "text", text: span.text, ...(hasStyle ? { style } : {}) });
    }
  }
  return out.length ? out : [{ type: "text", text: "—" }];
}

function tableToBlock(block: Extract<ChannelBlock, { type: "table" }>): object | undefined {
  if (!block.columns.length || block.columns.length > 20 || block.rows.length + 1 > 100) return undefined;
  let chars = 0;
  const header = block.columns.map((col) => {
    const label = col.title || " ";
    chars += label.length;
    return { type: "raw_text", text: label };
  });
  const rows = block.rows.map((cells) =>
    block.columns.map((_, index) => {
      const spans = cells[index] ?? [];
      const text = plain(spans) || "—";
      chars += text.length;
      const styled = spans.some((s) => s.bold || s.italic || s.strike || s.code || s.href);
      if (!styled) return { type: "raw_text", text };
      return { type: "rich_text", elements: [{ type: "rich_text_section", elements: spansToRichText(spans) }] };
    }),
  );
  if (chars > 10_000) return undefined;
  return {
    type: "table",
    column_settings: block.columns.map((col) => ({ ...(col.align === "right" ? { align: "right" } : {}), is_wrapped: true })),
    rows: [header, ...rows],
  };
}

function buttonToElement(button: ChannelButton, index: number): object {
  const el: Record<string, unknown> = {
    type: "button",
    text: plainText(button.label, 75),
    action_id: button.url ? `u_${index}` : `b_${index}`,
    ...(button.url ? { url: button.url.slice(0, 3000) } : { value: button.token!.slice(0, 2000) }),
    ...(button.style ? { style: button.style } : {}),
  };
  if (button.confirm) {
    el.confirm = {
      title: plainText(button.confirm.title || button.label, 100),
      text: plainText(button.confirm.text || button.label, 300),
      confirm: plainText(t("确认"), 30),
      deny: plainText(t("取消"), 30),
      ...(button.style ? { style: button.style } : {}),
    };
  }
  return el;
}

function renderSlackBlocks(blocks: readonly ChannelBlock[], buttons: ChannelButton[][] | undefined): { blocks: object[]; markdownOnly: string | undefined; fallback: string } {
  const out: object[] = [];
  let mdRun: ChannelBlock[] = [];
  let hasNonMarkdown = false;

  const flushMd = () => {
    if (!mdRun.length) return;
    const text = blocksText(mdRun, true);
    mdRun = [];
    if (text.trim()) out.push({ type: "markdown", text });
  };

  for (const block of blocks) {
    if (block.type === "divider") {
      flushMd();
      out.push({ type: "divider" });
      hasNonMarkdown = true;
    } else if (block.type === "table") {
      const built = tableToBlock(block);
      if (built) {
        flushMd();
        out.push(built);
        hasNonMarkdown = true;
      } else {
        mdRun.push(block);
      }
    } else {
      mdRun.push(block);
    }
  }
  flushMd();

  const nonEmptyRows = (buttons ?? []).filter((row) => row.length > 0);
  if (nonEmptyRows.length) {
    hasNonMarkdown = true;
    let btnIdx = 0;
    const allButtons = nonEmptyRows.flat();
    const room = Math.max(1, 50 - out.length);
    if (nonEmptyRows.length <= room) {
      for (const row of nonEmptyRows) {
        out.push({ type: "actions", elements: row.map((btn) => buttonToElement(btn, btnIdx++)) });
      }
    } else {
      for (let i = 0; i < allButtons.length && out.length < 50; i += 25) {
        out.push({ type: "actions", elements: allButtons.slice(i, i + 25).map((btn) => buttonToElement(btn, btnIdx++)) });
      }
    }
  }

  const fallback = clip(blocksText(blocks, false) || t("有新消息"), 4000);
  const markdownOnly = !hasNonMarkdown && out.length === 1 && (out[0] as any).type === "markdown" ? String((out[0] as any).text) : undefined;
  return { blocks: out.slice(0, 50), markdownOnly, fallback };
}

/** 构造 Slack Modal view（views.open）。 */
function buildSlackModal(metadata: string, title: string, submitLabel: string, fields: readonly CardFieldNode[]): object {
  const blocks: object[] = [];
  for (const field of fields) {
    const labelText = `${field.label}${field.unit ? ` (${field.unit})` : ""}`;
    const said = field.value === undefined || field.value === null ? "" : String(field.value);
    const base = {
      type: "input",
      block_id: `f_${field.name}`,
      label: plainText(labelText, 2000),
      optional: !field.required || Boolean(field.allowCustom),
      ...(field.hint ? { hint: plainText(field.hint, 2000) } : {}),
    };

    if (field.kind === "choice" || field.kind === "choices") {
      const list = [...(field.options ?? []), ...(field.allowCustom ? [{ label: t("自己写"), value: CUSTOM_OPTION_VALUE }] : [])].slice(0, 100);
      const options = list.map((o) => ({ text: plainText(o.label, 75), value: o.value.slice(0, 75) }));
      if (field.kind === "choice") {
        const initial = options.find((o) => o.value === said);
        blocks.push({
          ...base,
          element: {
            type: "static_select",
            action_id: field.name,
            placeholder: plainText(field.placeholder || t("请选择"), 150),
            options,
            ...(initial ? { initial_option: initial } : {}),
          },
        });
        if (field.allowCustom) {
          blocks.push({
            type: "input",
            block_id: `f_${field.name}__custom`,
            label: plainText(`${field.label} - ${t("自己写")}`, 2000),
            optional: true,
            element: {
              type: "plain_text_input",
              action_id: `${field.name}__custom`,
              placeholder: plainText(t("选择「自己写」时，请在此输入"), 150),
              max_length: 3000,
            },
          });
        }
      } else {
        const picked = new Set(Array.isArray(field.value) ? field.value.map(String) : []);
        const initialOptions = options.filter((o) => picked.has(o.value));
        blocks.push({
          ...base,
          element: {
            type: "multi_static_select",
            action_id: field.name,
            placeholder: plainText(field.placeholder || t("可多选"), 150),
            options,
            ...(initialOptions.length ? { initial_options: initialOptions } : {}),
          },
        });
      }
    } else if (field.kind === "toggle") {
      const opt = { text: plainText(field.label, 75), value: "true" };
      blocks.push({
        ...base,
        optional: true,
        element: {
          type: "checkboxes",
          action_id: field.name,
          options: [opt],
          ...(field.value === true ? { initial_options: [opt] } : {}),
        },
      });
    } else if (field.kind === "date") {
      blocks.push({
        ...base,
        element: {
          type: "datepicker",
          action_id: field.name,
          placeholder: plainText(field.placeholder || t("选择日期"), 150),
          ...(/^\d{4}-\d{2}-\d{2}$/.test(said) ? { initial_date: said } : {}),
        },
      });
    } else if (field.kind === "time") {
      blocks.push({
        ...base,
        element: {
          type: "timepicker",
          action_id: field.name,
          placeholder: plainText(field.placeholder || t("选择时间"), 150),
          ...(/^\d{2}:\d{2}$/.test(said) ? { initial_time: said } : {}),
        },
      });
    } else if (field.kind === "datetime") {
      const parsed = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(said) ? Math.floor(Date.parse(said.replace(" ", "T") + "Z") / 1000) : NaN;
      blocks.push({
        ...base,
        element: {
          type: "datetimepicker",
          action_id: field.name,
          ...(Number.isFinite(parsed) && parsed > 0 ? { initial_date_time: parsed } : {}),
        },
      });
    } else {
      const input: Record<string, unknown> = {
        type: "plain_text_input",
        action_id: field.name,
        multiline: Boolean(field.multiline),
        placeholder: plainText(field.placeholder || t("请输入"), 150),
        ...(said ? { initial_value: said.slice(0, 3000) } : {}),
        ...(field.minLength !== undefined ? { min_length: Math.max(0, Math.min(3000, field.minLength)) } : {}),
        ...(field.maxLength !== undefined ? { max_length: Math.max(1, Math.min(3000, field.maxLength)) } : {}),
      };
      blocks.push({ ...base, element: input });
    }
  }
  return {
    type: "modal",
    callback_id: "hob_form",
    title: plainText(title || t("填写"), 24),
    submit: plainText(submitLabel || t("提交"), 24),
    close: plainText(t("取消"), 24),
    private_metadata: metadata.slice(0, 3000),
    blocks: blocks.slice(0, 100),
  };
}

/** 从 view_submission 的 view.state.values 提取表单字段值。 */
function readSlackModalValues(stateValues: Record<string, Record<string, any>> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [blockId, actions] of Object.entries(stateValues ?? {})) {
    const fallbackName = blockId.startsWith("f_") ? blockId.slice(2) : blockId;
    for (const [actionId, item] of Object.entries(actions ?? {})) {
      const name = actionId || fallbackName;
      switch (item?.type) {
        case "plain_text_input":
          if (name.endsWith("__custom") && !item.value) break;
          out[name] = item.value ?? "";
          break;
        case "static_select":
          out[name] = item.selected_option?.value ?? "";
          break;
        case "multi_static_select":
          out[name] = (item.selected_options ?? []).map((o: any) => String(o.value));
          break;
        case "checkboxes":
          out[name] = Array.isArray(item.selected_options) && item.selected_options.length > 0;
          break;
        case "datepicker":
          out[name] = item.selected_date ?? "";
          break;
        case "timepicker":
          out[name] = item.selected_time ?? "";
          break;
        case "datetimepicker":
          if (typeof item.selected_date_time === "number" && Number.isFinite(item.selected_date_time)) {
            const d = new Date(item.selected_date_time * 1000);
            const pad = (n: number) => String(n).padStart(2, "0");
            out[name] = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
          } else {
            out[name] = "";
          }
          break;
      }
    }
  }
  return out;
}

// ---------- 收与辅助 ----------

const messageId = (channel: string, ts: string) => `${channel}/${ts}`;
const splitId = (id: string): [string, string] => {
  const at = id.indexOf("/");
  return at < 0 ? ["", id] : [id.slice(0, at), id.slice(at + 1)];
};

const cappedSet = <K, V>(map: Map<K, V>, key: K, value: V, limit = 500) => {
  if (map.size >= limit) map.delete(map.keys().next().value!);
  map.set(key, value);
};

const cappedAdd = (set: Set<string>, value: string, limit = 1000) => {
  if (set.size >= limit) set.delete(set.values().next().value!);
  set.add(value);
};

/** Slack 把 & < > 写成实体，把链接、人名、频道写成 <…>，还原成用户看到的样子 */
const readText = (text: string): string => text.replace(/<([^<>|]+)(?:\|([^<>]*))?>/g, (_, target: string, label = "") => {
  if (/^[@#!]/.test(target)) return target[0] === "!" ? label || `@${target.slice(1)}` : `${target[0]}${label || target.slice(1)}`;
  const address = target.replace(/^(?:mailto|tel):/, "");
  return !label || label === address ? address : `${label} (${address})`;
}).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const normalizeSlash = (command: string, text: string): string => {
  const cmd = command.trim().toLowerCase(), args = text.trim();
  if (cmd === "/hob") return `/${args || "help"}`;
  if (cmd.startsWith("/hob-")) return `/${cmd.slice(5)}${args ? ` ${args}` : ""}`;
  return `${cmd}${args ? ` ${args}` : ""}`;
};

// ---------- 平台 ----------

interface AuthTest { user: string; user_id: string; team_id: string; bot_id?: string }

/** root 只给测试换成假服务器。 */
export function slackPlatform(root = "https://slack.com"): ChannelPlatform {
  return {
    id: "slack",
    name: "Slack",
    get config() {
      return [
        { key: "botToken", title: "Bot Token", description: t("在 OAuth & Permissions 页面安装应用后获取的 Bot User OAuth Token（以 xoxb- 开头）"), sensitive: true, required: true },
        { key: "appToken", title: "App-Level Token", description: t("在 Basic Information 页面生成的 App-Level Token，需勾选 connections:write（以 xapp- 开头）"), sensitive: true, required: true },
      ];
    },
    get setup() {
      return [
        t("打开[一键创建 Slack 应用]({url})，选择工作区后按提示创建应用（已预填所需权限、事件、斜杠命令与 Socket Mode）。", { url: SLACK_MANIFEST_URL }),
        t("进入 **Basic Information → App-Level Tokens**，点击 **Generate Token and Scopes**，勾选 `connections:write` 并生成 **App-Level Token**（`xapp-` 开头）。"),
        t("进入 **OAuth & Permissions**，点击 **Install to Workspace** 完成授权，复制 **Bot User OAuth Token**（`xoxb-` 开头）。"),
        t("将两个令牌填写到下方并保存。"),
        t("在 Slack 侧栏 Apps 中打开该机器人，通过私聊发送 Hob 显示的配对码。"),
      ].map((step, index) => `${index + 1}. ${step}`).join("\n");
    },
    capabilities: {
      maxText: MAX_TEXT, maxBlocks: MAX_BLOCKS, format: "markdown",
      blocks: ["list", "table", "code", "quote", "divider"], tableColumns: 6,
      images: true, mixed: false, caption: 3000, files: true, maxFile: MAX_FILE,
      buttons: { perRow: 5, max: 25, confirm: true },
      fields: { kinds: ["text", "number", "choice", "choices", "toggle", "date", "time", "datetime"], max: 20, dialog: true, options: 100, prefill: 3000 },
      edit: true, threads: true, commandPrefix: "hob-",
    },
    test: async ({ botToken = "", appToken = "" }) => {
      const bot = botToken.trim(), app = appToken.trim();
      if (!bot.startsWith("xoxb-")) return { ok: false, error: t("Bot Token 格式不正确，应以 xoxb- 开头。") };
      if (!app.startsWith("xapp-")) return { ok: false, error: t("App-Level Token 格式不正确，应以 xapp- 开头。") };
      try {
        const call = client(root, bot);
        const { data: auth, headers } = await call<AuthTest>("auth.test");
        const scopeHeader = headers.get("x-oauth-scopes");
        const notes: string[] = [];
        if (scopeHeader !== null) {
          const scopes = new Set(scopeHeader.split(",").map((s) => s.trim()).filter(Boolean));
          const missing = REQUIRED_SCOPES.filter((s) => !scopes.has(s));
          if (missing.length) {
            return { ok: false, error: t("Bot Token 缺少以下权限：{scopes}。请在 Slack 应用后台补充权限并重新安装应用。", { scopes: missing.join("、") }) };
          }
          const missingOpt = RECOMMENDED_SCOPES.filter((s) => !scopes.has(s));
          if (missingOpt.length) {
            notes.push(t("未授予可选权限：{scopes}。对应功能（频道消息或斜杠命令）可能不可用。", { scopes: missingOpt.join("、") }));
          }
        }
        await call<{ url: string }>("apps.connections.open", { token: app });
        return { ok: true, botName: `@${auth.user}`, ...(notes.length ? { notes } : {}) };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
    connect(line) {
      const botToken = (line.secrets.botToken ?? "").trim();
      const appToken = (line.secrets.appToken ?? "").trim();
      const call = client(root, botToken);
      const closing = new AbortController();
      const fatal = new AbortController();
      const runSignal = AbortSignal.any([closing.signal, fatal.signal]);

      let auth: AuthTest | undefined;
      let receiving: Promise<void> | undefined;
      const activeSockets = new Set<WebSocket>();
      const seenEnvelopes = new Set<string>();
      const seenEvents = new Set<string>();
      const userNames = new Map<string, string>();
      /** callbackId -> { channelId, userId, threadTs } */
      const callbacks = new Map<string, { channelId: string; userId: string; threadTs?: string }>();
      /** draftId -> { id, streaming, text } */
      const drafts = new Map<string, { id: string; streaming: boolean; text: string }>();
      /** 本线路记住的主人 ID，供 chat.startStream 传 recipient_user_id */
      let lastUserId: string | undefined;

      const online = () => line.status({ state: "online", ...(auth ? { botName: `@${auth.user}` } : {}) });
      const failFatal = (error: Error) => {
        line.status({ state: "error", detail: error.message });
        fatal.abort();
      };

      /** 取文件要带令牌，只能带给 Slack 自己：别处分享进来的文件（外部网盘、别人的应用）地址是任意网站 */
      const onSlack = (address: unknown): boolean => {
        if (typeof address !== "string" || !URL.canParse(address)) return false;
        const url = new URL(address);
        return url.origin === new URL(root).origin || (url.protocol === "https:" && url.hostname.endsWith(".slack.com"));
      };

      const resolveUserName = async (userId: string): Promise<string | undefined> => {
        const cached = userNames.get(userId);
        if (cached !== undefined) return cached || undefined;
        try {
          const { data } = await call<{ user?: { real_name?: string; profile?: { display_name?: string }; name?: string } }>("users.info", { form: { user: userId }, signal: runSignal });
          const display = data.user?.profile?.display_name || data.user?.real_name || data.user?.name || "";
          cappedSet(userNames, userId, display);
          return display || undefined;
        } catch {
          cappedSet(userNames, userId, "");
          return undefined;
        }
      };

      const handleEventPayload = async (envelope: any) => {
        const type = String(envelope.type ?? "");
        const payload = envelope.payload;
        if (!payload) return;

        if (type === "events_api") {
          const eventId = payload.event_id ? String(payload.event_id) : undefined;
          if (eventId && seenEvents.has(eventId)) return;
          if (eventId) cappedAdd(seenEvents, eventId);
          // 重发事件（retry_attempt / retry_num）若 event_id 未变已被上面拦截；无 event_id 时再用消息唯一键去重
          const ev = payload.event;
          if (!ev) return;

          if (ev.type === "assistant_thread_started") {
            const at = ev.assistant_thread;
            if (!at?.channel_id || !at?.thread_ts) return;
            if (at.user_id) lastUserId = String(at.user_id);
            line.inbound({
              kind: "thread",
              chat: { chatId: String(at.channel_id), threadId: String(at.thread_ts) },
              action: "created",
              ...(at.user_id ? { from: { userId: String(at.user_id) } } : {}),
            });
            return;
          }

          if (ev.type === "message" || ev.type === "app_mention") {
            if (ev.bot_id || (auth && ev.user === auth.user_id)) return;
            if (ev.type === "message" && ev.subtype && ev.subtype !== "file_share" && ev.subtype !== "thread_broadcast") return;
            if (!ev.user || !ev.channel || !ev.ts) return;
            const channel = String(ev.channel), ts = String(ev.ts), userId = String(ev.user);
            const msgKey = `msg:${channel}/${ts}`;
            if (seenEvents.has(msgKey)) return;
            cappedAdd(seenEvents, msgKey);
            lastUserId = userId;

            const isPrivate = ev.channel_type === "im" || channel.startsWith("D");
            let text = typeof ev.text === "string" ? ev.text : "";
            const mentionRe = auth ? new RegExp(`<@${auth.user_id}(?:\\|[^>]*)?>`, "g") : undefined;
            if (!isPrivate) {
              const mentioned = ev.type === "app_mention" || Boolean(mentionRe?.test(text));
              if (!mentioned && !text.trim().startsWith("/")) return;
              if (mentionRe) text = text.replace(mentionRe, "").trim();
            } else if (mentionRe) {
              text = text.replace(mentionRe, "").trim();
            }
            text = readText(text);
            const files = (ev.files ?? [])
              .filter((f: any) => onSlack(f.url_private_download || f.url_private))
              .map((f: any) => ({
                ref: String(f.url_private_download || f.url_private),
                name: String(f.name || "file"),
                ...(f.mimetype ? { mime: String(f.mimetype) } : {}),
                ...(typeof f.size === "number" ? { size: f.size } : {}),
              }));
            if (!text.trim() && !files.length) return;
            const threadId = ev.thread_ts && String(ev.thread_ts) !== ts ? String(ev.thread_ts) : undefined;
            const name = await resolveUserName(userId);
            line.inbound({
              kind: "message",
              chat: { chatId: channel, ...(threadId ? { threadId } : {}) },
              private: isPrivate,
              from: { userId, ...(name ? { name } : {}) },
              messageId: messageId(channel, ts),
              text,
              ...(files.length ? { files } : {}),
            });
          }
          return;
        }

        if (type === "interactive") {
          const userId = String(payload.user?.id ?? "");
          if (!userId) return;
          lastUserId = userId;

          if (payload.type === "block_actions") {
            const action = payload.actions?.[0];
            if (!action || action.url) return;
            const token = String(action.value ?? action.selected_option?.value ?? action.action_id ?? "");
            if (!token) return;
            const channelId = String(payload.channel?.id ?? payload.container?.channel_id ?? "");
            const msgTs = String(payload.message?.ts ?? payload.container?.message_ts ?? "");
            const threadTs = payload.message?.thread_ts && String(payload.message.thread_ts) !== msgTs ? String(payload.message.thread_ts) : undefined;
            if (!channelId || !msgTs) return;
            const fullMsgId = messageId(channelId, msgTs);

            const pending = line.form(fullMsgId, token);
            if (pending && payload.trigger_id) {
              const metadata = JSON.stringify({ c: channelId, ...(threadTs ? { r: threadTs } : {}), m: fullMsgId, t: token });
              await call("views.open", {
                body: { trigger_id: String(payload.trigger_id), view: buildSlackModal(metadata, pending.title, pending.submit, pending.fields) },
                signal: runSignal,
                timeout: 10_000,
              });
              return;
            }
            const callbackId = String(envelope.envelope_id ?? `cb-${Date.now()}`);
            cappedSet(callbacks, callbackId, { channelId, userId, ...(threadTs ? { threadTs } : {}) });
            line.inbound({
              kind: "action",
              chat: { chatId: channelId, ...(threadTs ? { threadId: threadTs } : {}) },
              from: { userId },
              messageId: fullMsgId,
              token,
              callbackId,
            });
            return;
          }

          if (payload.type === "view_submission") {
            const rawMeta = String(payload.view?.private_metadata ?? "");
            let meta: { c: string; r?: string; m: string; t: string };
            try { meta = JSON.parse(rawMeta); } catch { return; }
            const values = readSlackModalValues(payload.view?.state?.values);
            const callbackId = String(envelope.envelope_id ?? `cb-${Date.now()}`);
            cappedSet(callbacks, callbackId, { channelId: meta.c, userId, ...(meta.r ? { threadTs: meta.r } : {}) });
            line.inbound({
              kind: "action",
              chat: { chatId: meta.c, ...(meta.r ? { threadId: meta.r } : {}) },
              from: { userId },
              messageId: meta.m,
              token: meta.t,
              values,
              callbackId,
            });
          }
          return;
        }

        if (type === "slash_commands") {
          const channelId = String(payload.channel_id ?? "");
          const userId = String(payload.user_id ?? "");
          const command = String(payload.command ?? "");
          if (!channelId || !userId || !command) return;
          lastUserId = userId;
          const normalized = normalizeSlash(command, String(payload.text ?? ""));
          line.inbound({
            kind: "message",
            chat: { chatId: channelId },
            private: channelId.startsWith("D"),
            from: { userId, ...(payload.user_name ? { name: String(payload.user_name) } : {}) },
            messageId: `cmd-${String(envelope.envelope_id ?? Date.now())}`,
            text: normalized,
          });
        }
      };

      /** 打开一条 Socket Mode WebSocket，收到 hello 后返回该连接；支持无缝切换（新连上再关旧的）。 */
      const openSocket = async (onEnvelope: (ws: WebSocket, envelope: any) => void): Promise<WebSocket> => {
        const { data } = await call<{ url: string }>("apps.connections.open", { token: appToken, signal: runSignal, timeout: 15_000, repeat: true });
        if (!data.url) throw new PlatformError(500, "missing_url", t("Slack 未返回 Socket Mode 连接地址。"));
        const ws = new WebSocket(data.url);
        activeSockets.add(ws);
        await new Promise<void>((resolve, reject) => {
          let ready = false;
          const cleanup = () => runSignal.removeEventListener("abort", onAbort);
          const onAbort = () => {
            try { ws.close(1000); } catch { /* ignore */ }
            if (!ready) { cleanup(); reject(new Error("aborted")); }
          };
          runSignal.addEventListener("abort", onAbort, { once: true });

          ws.onmessage = ({ data: raw }) => {
            let msg: any;
            try { msg = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw as ArrayBuffer).toString()); } catch { return; }
            if (msg.type === "hello") {
              if (!ready) { ready = true; cleanup(); resolve(); }
              return;
            }
            onEnvelope(ws, msg);
          };
          ws.onerror = (event) => {
            if (!ready) { cleanup(); activeSockets.delete(ws); reject(new Error(unreachable("Slack", (event as ErrorEvent).message || "WebSocket"))); }
          };
          ws.onclose = () => {
            activeSockets.delete(ws);
            if (!ready) { cleanup(); reject(new Error(unreachable("Slack", "WebSocket closed"))); }
          };
        });
        return ws;
      };

      const receive = async (alive: () => void) => {
        if (!botToken || !appToken) throw new FatalSlackError("not_authed", explain("not_authed"));
        if (!auth) auth = (await call<AuthTest>("auth.test", { signal: runSignal })).data;

        await new Promise<void>((done, fail) => {
          let current: WebSocket | undefined;
          let handoffInFlight = false;
          let settled = false;
          const finish = (error?: Error) => {
            if (settled) return;
            settled = true;
            clearInterval(renew);
            runSignal.removeEventListener("abort", onAbort);
            for (const ws of [...activeSockets]) { try { ws.close(1000); } catch { /* ignore */ } }
            activeSockets.clear();
            if (error) fail(error); else done();
          };
          const onAbort = () => finish();
          runSignal.addEventListener("abort", onAbort, { once: true });

          const attachHandlers = (ws: WebSocket) => {
            ws.onclose = () => {
              activeSockets.delete(ws);
              if (ws === current) finish();
            };
            ws.onerror = (event) => {
              if (ws === current) finish(new Error(unreachable("Slack", (event as ErrorEvent).message || "WebSocket")));
            };
          };

          // 先建立新连接并收到 hello，再关闭旧连接
          const handoff = () => {
            if (handoffInFlight || settled) return;
            handoffInFlight = true;
            void openSocket(onEnvelope).then((next) => {
              handoffInFlight = false;
              if (settled) { try { next.close(1000); } catch { /* ignore */ } return; }
              const old = current;
              current = next;
              attachHandlers(next);
              if (old && old !== next) { try { old.close(1000); } catch { /* ignore */ } }
            }, () => {
              handoffInFlight = false;
              finish();
            });
          };
          // Slack 的心跳在协议层，这里看不到：网断了但没收到关闭时会一直干等，所以隔一阵换一条新的
          const renew = setInterval(handoff, RENEW_MS);
          renew.unref();

          const onEnvelope = (ws: WebSocket, msg: any) => {
            // 3 秒内立即 ACK
            if (msg.envelope_id && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ envelope_id: msg.envelope_id }));
            }
            if (msg.type === "disconnect") {
              if (msg.reason === "link_disabled") {
                finish(new FatalSlackError("link_disabled", explain("link_disabled")));
                return;
              }
              // refresh_requested / warning
              handoff();
              return;
            }
            if (msg.envelope_id) {
              const envId = String(msg.envelope_id);
              if (seenEnvelopes.has(envId)) return;
              cappedAdd(seenEnvelopes, envId);
            }
            // 重发的事件（retry_attempt / retry_num > 0）如果此前已见过同 event_id 也会在 handleEventPayload 里去重
            const retryNum = Number(msg.retry_attempt ?? msg.payload?.retry_num ?? 0);
            if (retryNum > 0 && msg.payload?.event_id && seenEvents.has(String(msg.payload.event_id))) return;
            void handleEventPayload(msg).catch((error) => console.error("Slack 事件处理失败：", error instanceof Error ? error.message : String(error)));
          };

          void openSocket(onEnvelope).then((ws) => {
            if (settled) { try { ws.close(1000); } catch { /* ignore */ } return; }
            current = ws;
            attachHandlers(ws);
            alive();
          }, (error) => finish(error as Error));
        });
      };

      const uploadFile = async (chat: ChatRef, file: ChannelFile, blocks: object[], caption: string): Promise<string> => {
        const { data: slot } = await call<{ upload_url: string; file_id: string }>("files.getUploadURLExternal", {
          form: { filename: file.name, length: String(file.data.length) },
          timeout: 60_000,
          repeat: true,
        });
        const uploaded = await request("Slack", slot.upload_url, {
          method: "POST",
          headers: { "content-type": file.mime || "application/octet-stream" },
          body: file.data as Uint8Array<ArrayBuffer>,
          timeout: 600_000,
          repeat: true,
        });
        if (!uploaded.ok) throw new PlatformError(uploaded.status, uploaded.statusText, t("Slack 文件上传失败（{code}）。", { code: String(uploaded.status) }));
        const completeBody: Record<string, unknown> = {
          files: [{ id: slot.file_id, title: file.name }],
          channel_id: chat.chatId,
          ...(chat.threadId ? { thread_ts: chat.threadId } : {}),
          ...(blocks.length ? { blocks } : caption ? { initial_comment: clip(caption, 3000) } : {}),
        };
        const { data: done } = await call<{ files?: { id: string; shares?: Record<string, Record<string, { ts?: string }[]>> }[] }>("files.completeUploadExternal", {
          body: completeBody,
          timeout: 60_000,
        });
        const first = done.files?.[0];
        const sharedTs = first?.shares ? Object.values(first.shares).flatMap((byCh) => byCh[chat.chatId] ?? [])[0]?.ts : undefined;
        return messageId(chat.chatId, sharedTs ?? `file:${slot.file_id}`);
      };

      return {
        start: async () => {
          receiving = stayConnected(runSignal, receive, (error) => {
            if (error instanceof FatalSlackError) {
              failFatal(error);
              return;
            }
            if (error) line.status({ state: "error", detail: error.message });
            else online();
          });
        },
        stop: async () => {
          closing.abort();
          for (const ws of [...activeSockets]) { try { ws.close(1000); } catch { /* ignore */ } }
          activeSockets.clear();
          await receiving;
          drafts.clear();
          callbacks.clear();
        },
        send: async (message) => {
          const { chat, blocks, buttons, file, draft } = message;
          const rendered = renderSlackBlocks(blocks, buttons);
          if (file) {
            const hasButtons = Boolean(buttons?.flat().length);
            const id = await uploadFile(chat, file, hasButtons ? rendered.blocks : [], message.text);
            return { id };
          }

          if (draft) {
            const open = drafts.get(draft);
            if (open) {
              drafts.delete(draft);
              const [draftCh, draftTs] = splitId(open.id);
              if (draftCh === chat.chatId) {
                try {
                  if (open.streaming) {
                    if (rendered.markdownOnly && rendered.markdownOnly.startsWith(open.text)) {
                      const delta = rendered.markdownOnly.slice(open.text.length);
                      await call("chat.stopStream", { body: { channel: draftCh, ts: draftTs, ...(delta ? { markdown_text: delta } : {}) } });
                      return { id: open.id };
                    }
                    await call("chat.stopStream", { body: { channel: draftCh, ts: draftTs } });
                  }
                  await call("chat.update", { body: { channel: draftCh, ts: draftTs, text: rendered.fallback, blocks: rendered.blocks } });
                  return { id: open.id };
                } catch (error) {
                  if (!(error instanceof PlatformError)) throw error;
                }
              }
            }
          }

          const { data } = await call<{ channel: string; ts: string }>("chat.postMessage", {
            body: {
              channel: chat.chatId,
              ...(chat.threadId ? { thread_ts: chat.threadId } : {}),
              text: rendered.fallback,
              blocks: rendered.blocks,
              unfurl_links: false,
              unfurl_media: false,
            },
          });
          const fullId = messageId(data.channel || chat.chatId, data.ts);
          return { id: fullId };
        },
        edit: async (id, message) => {
          const [channel, ts] = splitId(id);
          const rendered = renderSlackBlocks(message.blocks, message.buttons);
          await call("chat.update", { body: { channel, ts, text: rendered.fallback, blocks: rendered.blocks } });
        },
        draft: async (id, message, shown) => {
          const open = drafts.get(id);
          const existing = shown ?? open?.id;
          if (!message) {
            drafts.delete(id);
            if (existing) {
              const [channel, ts] = splitId(existing);
              if (open?.streaming) await call("chat.stopStream", { body: { channel, ts }, timeout: DRAFT_MS }).catch(() => undefined);
              await call("chat.delete", { body: { channel, ts }, timeout: DRAFT_MS }).catch(() => undefined);
            }
            return undefined;
          }
          const rendered = renderSlackBlocks(message.blocks, undefined);
          const draftText = rendered.markdownOnly ?? rendered.fallback;
          const draftSignal = AbortSignal.any([closing.signal, AbortSignal.timeout(DRAFT_MS)]);

          if (!existing) {
            // 在话题串里优先尝试官方流式接口 chat.startStream；顶层私聊或不支持时回退 chat.postMessage
            if (message.chat.threadId && rendered.markdownOnly) {
              try {
                const { data } = await call<{ channel: string; ts: string }>("chat.startStream", {
                  body: {
                    channel: message.chat.chatId,
                    thread_ts: message.chat.threadId,
                    markdown_text: draftText,
                    ...(lastUserId ? { recipient_user_id: lastUserId } : {}),
                    ...(auth?.team_id ? { recipient_team_id: auth.team_id } : {}),
                  },
                  signal: draftSignal,
                  timeout: DRAFT_MS,
                });
                const fullId = messageId(data.channel || message.chat.chatId, data.ts);
                drafts.set(id, { id: fullId, streaming: true, text: draftText });
                return { id: fullId };
              } catch (error) {
                if (!(error instanceof PlatformError)) throw error;
              }
            }
            const { data } = await call<{ channel: string; ts: string }>("chat.postMessage", {
              body: {
                channel: message.chat.chatId,
                ...(message.chat.threadId ? { thread_ts: message.chat.threadId } : {}),
                text: rendered.fallback,
                blocks: rendered.blocks,
                unfurl_links: false,
                unfurl_media: false,
              },
              signal: draftSignal,
              timeout: DRAFT_MS,
            });
            const fullId = messageId(data.channel || message.chat.chatId, data.ts);
            drafts.set(id, { id: fullId, streaming: false, text: draftText });
            return { id: fullId };
          }

          if (open?.text === draftText) return undefined;
          const [channel, ts] = splitId(existing);
          if (open?.streaming) {
            if (rendered.markdownOnly && rendered.markdownOnly.startsWith(open.text)) {
              const delta = rendered.markdownOnly.slice(open.text.length);
              if (!delta) return undefined;
              await call("chat.appendStream", { body: { channel, ts, markdown_text: delta }, signal: draftSignal, timeout: DRAFT_MS });
              open.text = rendered.markdownOnly;
              return undefined;
            }
            // 内容非单调追加（例如从「正在处理」切换到正式回复）：结束流后原地 update
            await call("chat.stopStream", { body: { channel, ts }, signal: draftSignal, timeout: DRAFT_MS }).catch(() => undefined);
            open.streaming = false;
          }
          await call("chat.update", { body: { channel, ts, text: rendered.fallback, blocks: rendered.blocks }, signal: draftSignal, timeout: DRAFT_MS });
          drafts.set(id, { id: existing, streaming: false, text: draftText });
          return undefined;
        },
        notice: async (callbackId, text) => {
          const entry = callbacks.get(callbackId);
          callbacks.delete(callbackId);
          if (!text || !entry) return;
          await call("chat.postEphemeral", {
            body: { channel: entry.channelId, user: entry.userId, ...(entry.threadTs ? { thread_ts: entry.threadTs } : {}), text: clip(text, 3000) },
          });
        },
        download: async (ref) => {
          if (!onSlack(ref)) throw new Error(t("这个文件不在 Slack 上，无法下载。"));
          const response = await request("Slack", ref, { headers: { authorization: `Bearer ${botToken}` }, repeat: true, timeout: 600_000 });
          if (!response.ok) throw new Error(t("Slack 文件下载失败（{code}）。", { code: String(response.status) }));
          if ((response.headers.get("content-type") ?? "").startsWith("text/html")) {
            throw new Error(t("无法下载 Slack 文件，请确认应用具备 files:read 权限。"));
          }
          return bodyOf(response);
        },
        typing: async (chat) => {
          if (!chat.threadId) return;
          await call("agents.sessions.setStatus", {
            body: { channel_id: chat.chatId, thread_ts: chat.threadId, status: "processing" },
          }).catch(() => undefined);
        },
        react: async (id, emoji) => {
          const shortName = REACTIONS[emoji.replace(/\uFE0F/g, "")];
          if (!shortName) throw new Error(`Slack 没有映射 ${emoji} 对应的表情短名`);
          const [channel, timestamp] = splitId(id);
          await call("reactions.add", { body: { channel, timestamp, name: shortName } }).catch((error) => {
            if (!(error instanceof PlatformError) || error.reason !== "already_reacted") throw error;
          });
        },
        createThread: async (chatId, title) => {
          const heading = `**${title.slice(0, 120)}**`;
          const { data } = await call<{ ts: string }>("chat.postMessage", {
            body: { channel: chatId, text: title.slice(0, 120), blocks: [{ type: "markdown", text: heading }] },
          });
          return data.ts;
        },
        renameThread: async (chat, title) => {
          if (!chat.threadId) return;
          const next = title.slice(0, 120);
          await call("agents.sessions.rename", { body: { channel_id: chat.chatId, thread_ts: chat.threadId, title: next } }).catch(() => undefined);
          await call("chat.update", { body: { channel: chat.chatId, ts: chat.threadId, text: next, blocks: [{ type: "markdown", text: `**${next}**` }] } }).catch((error) => {
            if (!(error instanceof PlatformError)) throw error;
          });
        },
        closeThread: async (chat) => {
          if (!chat.threadId) return;
          await call("agents.sessions.setStatus", { body: { channel_id: chat.chatId, thread_ts: chat.threadId, status: "closed" } }).catch(() => undefined);
        },
        reopenThread: async (chat) => {
          if (!chat.threadId) return;
          await call("agents.sessions.setStatus", { body: { channel_id: chat.chatId, thread_ts: chat.threadId, status: "active" } }).catch(() => undefined);
        },
      };
    },
  };
}
