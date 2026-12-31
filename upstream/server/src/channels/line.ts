// LINE Messaging API v2。不使用官方 SDK，全部经 net.ts 发请求以走 Hob 的代理和限流。
// 协议以官方文档与 OpenAPI 规范（line/line-openapi messaging-api.yml）为准：
// - Webhook、验签与事件：https://developers.line.biz/en/reference/messaging-api/#webhooks
// - 机器人信息与 Webhook 登记/测试：GET /v2/bot/info 、PUT /v2/bot/channel/webhook/endpoint 、POST /v2/bot/channel/webhook/test
// - 发送回复与推送：POST /v2/bot/message/reply 、POST /v2/bot/message/push（均返回 sentMessages[].id）
// - 图片、模板与 Flex 消息：ImageMessage、ButtonsTemplate（正文上限 160 字、按钮标签 20 字）、FlexMessage、PostbackAction（data 上限 300 字）
// - 拉取媒体内容：GET https://api-data.line.me/v2/bot/message/{messageId}/content
import { createHmac } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { t } from "../../../shared/i18n.ts";
import { blocksText } from "./blocks.ts";
import {
  appendLinkButtons,
  clipLabel,
  decodeButtonPayload,
  encodeButtonPayload,
  equalText,
  headerOf,
  newButtonRef,
  parseWebhookObject,
  pruneSeen,
  rememberButtonRefs,
  splitText,
  type ButtonRefEntry,
} from "./meta.ts";
import { bodyOf, PlatformError, request } from "./net.ts";
import type { ChannelButton, ChannelInbound, ChannelPlatform, ChatRef } from "./types.ts";

const LINE_API = "https://api.line.me";
const LINE_DATA_API = "https://api-data.line.me";
const MAX_TEXT = 5000;
const MAX_TEMPLATE_TEXT = 160;
const MAX_FLEX_TEXT = 2000;
const MAX_ALT_TEXT = 400;
const MAX_TEMPLATE_LABEL = 20;
const MAX_FLEX_LABEL = 40;
const MAX_POSTBACK_DATA = 300;
const MAX_URI_LENGTH = 1000;
const MAX_MESSAGES_PER_CALL = 5;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
/** LINE replyToken 有效期约 1 分钟，留出 10 秒安全余量，超过 50 秒直接走 push 不先试错。 */
const REPLY_TOKEN_TTL_MS = 50_000;
const MAX_REPLY_TOKENS = 500;

interface LineState {
  seen?: string[];
  refs?: Record<string, ButtonRefEntry>;
}

interface ReplyTokenEntry {
  token: string;
  userId: string;
  at: number;
}

function verifyLineSignature(secret: string, rawBody: string, headers: Record<string, string>): boolean {
  const given = headerOf(headers, "x-line-signature");
  if (!secret || !given) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("base64");
  return equalText(expected, given);
}

function isQuotaError(status: number, reason: string): boolean {
  return status === 429 && /monthly|quota|limit/i.test(reason) && !/rate/i.test(reason);
}

function explain(code: number, reason: string): string {
  if (code === 401 || code === 403 || /token|unauthorized|authentication/i.test(reason)) {
    return t("LINE 凭据无效或权限不足，请核对 Channel access token，并确认已启用 Messaging API。");
  }
  if (isQuotaError(code, reason)) {
    return t("LINE 的月度消息额度已达上限，无法使用 push 发送消息。请等待额度恢复或升级方案。");
  }
  if (code === 429 || /rate|too many/i.test(reason)) {
    return t("LINE 暂时限制了发送速度，请稍后重试。");
  }
  return t("LINE 返回 {code}：{reason}", { code, reason });
}

interface CallOptions {
  body?: object;
  repeat?: boolean;
  timeout?: number;
  signal?: AbortSignal;
}

function client(root: string, token: string) {
  return async <T = any>(method: string, path: string, options: CallOptions = {}): Promise<T> => {
    const { body, repeat = method === "GET" || method === "PUT", timeout = 60_000, signal } = options;
    const url = `${root}${path}`;
    for (let tries = 0; ; tries += 1) {
      const headers: Record<string, string> = { authorization: `Bearer ${token}` };
      let payload: BodyInit | undefined;
      if (body !== undefined) {
        headers["content-type"] = "application/json";
        payload = JSON.stringify(body);
      }
      const response = await request("LINE", url, {
        method,
        headers,
        signal,
        timeout,
        repeat,
        ...(payload !== undefined ? { body: payload } : {}),
      });
      const data = await response.json().catch(() => ({})) as Record<string, any>;
      const reason = String(data.message ?? response.statusText ?? `http_${response.status}`);
      if (response.status === 429 && !isQuotaError(response.status, reason) && tries < 3) {
        const wait = Math.min(30, Number(response.headers.get("retry-after")) || 1);
        await sleep(Math.ceil(wait * 1000), undefined, { signal });
        continue;
      }
      if (response.ok) return data as T;
      throw new PlatformError(response.status, reason, explain(response.status, reason));
    }
  };
}

// ---------- 收：解析事件、群点名与回复 ----------

interface ParsedLineEvent {
  dedupeId: string;
  replyToken?: string;
  userId: string;
  event: ChannelInbound;
}

function chatFromSource(source: any): { chat: ChatRef; private: boolean } | undefined {
  if (!source?.type) return undefined;
  if (source.type === "user" && source.userId) {
    return { chat: { chatId: String(source.userId) }, private: true };
  }
  const groupId = source.groupId ?? source.roomId;
  if (groupId) {
    return { chat: { chatId: String(groupId) }, private: false };
  }
  return undefined;
}

function botMentionees(event: any, botId: string | undefined): { index: number; length: number }[] {
  const list: any[] = Array.isArray(event?.message?.mention?.mentionees) ? event.message.mention.mentionees : [];
  return list
    .filter((item) => item && (item.isSelf === true || (botId && item.userId === botId)))
    .map((item) => ({ index: Number(item.index), length: Number(item.length) }))
    .filter((item) => Number.isInteger(item.index) && Number.isInteger(item.length) && item.length > 0);
}

function stripMentions(text: string, mentions: readonly { index: number; length: number }[]): string {
  let out = text;
  for (const item of [...mentions].sort((a, b) => b.index - a.index)) {
    out = `${out.slice(0, item.index)}${out.slice(item.index + item.length)}`;
  }
  return out.trim();
}

function parseLineEvent(
  event: any,
  botId: string | undefined,
  refs: Record<string, ButtonRefEntry> | undefined,
): ParsedLineEvent | undefined {
  const location = chatFromSource(event?.source);
  const userId = String(event?.source?.userId ?? "");
  if (!location || !userId || !event?.type) return undefined;
  const dedupeId = String(event.webhookEventId ?? event.message?.id ?? `${event.type}:${event.timestamp ?? ""}:${userId}`);
  const replyToken = typeof event.replyToken === "string" && event.replyToken ? event.replyToken : undefined;

  if (event.type === "message" && event.message?.id) {
    const msg = event.message;
    const msgId = String(msg.id);
    const replyTo = msg.quotedMessageId ? String(msg.quotedMessageId) : undefined;
    const mentions = botMentionees(event, botId);

    if (msg.type === "text") {
      const rawText = String(msg.text ?? "");
      if (!location.private && !mentions.length && !replyTo && !rawText.trim().startsWith("/")) {
        return undefined;
      }
      const cleaned = location.private ? rawText : stripMentions(rawText, mentions);
      if (!cleaned.trim()) return undefined;
      return {
        dedupeId,
        replyToken,
        userId,
        event: {
          kind: "message",
          chat: location.chat,
          private: location.private,
          from: { userId },
          messageId: msgId,
          text: cleaned,
          ...(replyTo ? { replyTo } : {}),
        },
      };
    }

    if (["image", "video", "audio", "file"].includes(msg.type)) {
      if (!location.private && !replyTo) return undefined;
      const fallbackName = msg.type === "image" ? "image.jpg" : msg.type === "audio" ? "audio.m4a" : msg.type === "video" ? "video.mp4" : "file";
      return {
        dedupeId,
        replyToken,
        userId,
        event: {
          kind: "message",
          chat: location.chat,
          private: location.private,
          from: { userId },
          messageId: msgId,
          text: "",
          files: [{
            ref: msgId,
            name: String(msg.fileName || fallbackName),
            ...(typeof msg.fileSize === "number" ? { size: msg.fileSize } : {}),
          }],
          ...(replyTo ? { replyTo } : {}),
        },
      };
    }
    return undefined;
  }

  if (event.type === "postback" && typeof event.postback?.data === "string") {
    const decoded = decodeButtonPayload(event.postback.data, refs);
    return {
      dedupeId,
      replyToken,
      userId,
      event: {
        kind: "action",
        chat: location.chat,
        from: { userId },
        messageId: decoded.messageId ?? dedupeId,
        token: decoded.token,
        ...(event.postback.params ? { values: event.postback.params } : {}),
      },
    };
  }

  return undefined;
}

// ---------- 发：构造 LINE 消息对象 ----------

const isLineUri = (url: string): boolean => /^(?:https?|mailto|tel):/i.test(url) && url.length <= MAX_URI_LENGTH;

interface BuiltButtons {
  messages: Record<string, unknown>[];
  sharedRef?: string;
  perButtonRefs: { ref: string; token: string }[];
}

function buildButtonMessages(bodyText: string, buttons: readonly ChannelButton[]): BuiltButtons {
  const inlineLinks: ChannelButton[] = [];
  const actionsSource: ChannelButton[] = [];
  for (const button of buttons) {
    if (button.url && !isLineUri(button.url)) {
      inlineLinks.push(button);
    } else if (button.url || button.token) {
      actionsSource.push(button);
    }
  }

  const fullText = appendLinkButtons(bodyText, inlineLinks);
  if (!actionsSource.length) {
    return {
      messages: splitText(fullText || t("有新消息"), MAX_TEXT).map((part) => ({ type: "text", text: part })),
      perButtonRefs: [],
    };
  }

  const useTemplate = actionsSource.length <= 4;
  const maxLabel = useTemplate ? MAX_TEMPLATE_LABEL : MAX_FLEX_LABEL;
  const sharedRef = actionsSource.some((button) => Boolean(button.token)) ? newButtonRef() : undefined;
  const perButtonRefs: { ref: string; token: string }[] = [];

  const toAction = (button: ChannelButton): Record<string, unknown> => {
    const label = clipLabel(button.label.trim() || "…", maxLabel);
    if (button.url) {
      return { type: "uri", label, uri: button.url };
    }
    const encoded = encodeButtonPayload(sharedRef!, button.token!, MAX_POSTBACK_DATA);
    if (encoded.inlineToken) {
      return { type: "postback", label, data: encoded.payload };
    }
    const itemRef = newButtonRef();
    perButtonRefs.push({ ref: itemRef, token: button.token! });
    return { type: "postback", label, data: `h:${itemRef}` };
  };

  const actions = actionsSource.slice(0, 12).map(toAction);
  const messages: Record<string, unknown>[] = [];

  if (useTemplate) {
    const overflow = fullText.length > MAX_TEMPLATE_TEXT;
    if (overflow) {
      for (const part of splitText(fullText, MAX_TEXT)) {
        messages.push({ type: "text", text: part });
      }
    }
    const templateText = overflow ? t("请选择：") : (fullText || t("请选择："));
    messages.push({
      type: "template",
      altText: clipLabel(templateText, MAX_ALT_TEXT),
      template: {
        type: "buttons",
        text: templateText,
        actions,
      },
    });
  } else {
    const overflow = fullText.length > MAX_FLEX_TEXT;
    if (overflow) {
      for (const part of splitText(fullText, MAX_TEXT)) {
        messages.push({ type: "text", text: part });
      }
    }
    const flexText = overflow ? t("请选择：") : (fullText || t("请选择："));
    messages.push({
      type: "flex",
      altText: clipLabel(flexText, MAX_ALT_TEXT),
      contents: {
        type: "bubble",
        body: {
          type: "box",
          layout: "vertical",
          spacing: "sm",
          contents: [
            { type: "text", text: flexText, wrap: true },
            ...actions.map((action) => ({ type: "button", style: "secondary", height: "sm", action })),
          ],
        },
      },
    });
  }

  return {
    messages,
    ...(sharedRef && perButtonRefs.length < actionsSource.filter((b) => b.token).length ? { sharedRef } : {}),
    perButtonRefs,
  };
}

// ---------- 平台 ----------

/** root 和 dataRoot 只给测试换成假服务器。 */
export function linePlatform(root = LINE_API, dataRoot = root === LINE_API ? LINE_DATA_API : root): ChannelPlatform {
  return {
    id: "line",
    name: "LINE",
    get config() {
      return [
        { key: "token", title: "Channel access token", description: t("在 LINE Developers Console 的 Messaging API 页面签发。"), sensitive: true, required: true },
        { key: "secret", title: "Channel secret", description: t("在 LINE Developers Console 的 Basic settings 页面复制。"), sensitive: true, required: true },
      ];
    },
    get setup() {
      return [
        t("打开 [LINE Developers Console](https://developers.line.biz/console/)，创建 Provider 和 Messaging API channel。"),
        t("在 **Basic settings** 复制 **Channel secret**；在 **Messaging API → Channel access token** 点击 Issue，复制长期 **Channel access token**。"),
        t("将两项填写到下方并保存。没有公网 HTTPS 地址时，请先在「设置 → 渠道」填写「Hob 的网址」。"),
        t("保存后 Hob 会自动登记 Webhook URL 并测试连通性；请在 LINE Developers Console 确认 **Use webhook** 已开启。"),
      ].map((step, index) => `${index + 1}. ${step}`).join("\n");
    },
    capabilities: {
      maxText: MAX_TEXT,
      images: true,
      maxFile: MAX_IMAGE_BYTES,
      buttons: { perRow: 4, max: 12 },
    },
    test: async (values) => {
      const token = values.token?.trim() ?? "";
      const secret = values.secret?.trim() ?? "";
      if (!token) return { ok: false, error: t("请填写「Channel access token」。") };
      if (!secret) return { ok: false, error: t("请填写「Channel secret」。") };
      try {
        const call = client(root, token);
        const info = await call<{ displayName?: string; userId?: string }>("GET", "/v2/bot/info");
        const endpoint = await call<{ endpoint?: string }>("GET", "/v2/bot/channel/webhook/endpoint").catch(() => undefined);
        const notes = [t("LINE 的 reply token 仅可使用一次且有效期约一分钟，Hob 会优先使用 reply，超时或同轮后续消息将改用 push。")];
        if (endpoint?.endpoint) {
          const parsed = URL.parse(endpoint.endpoint);
          if (parsed) notes.push(t("当前 Webhook：{host}", { host: parsed.host }));
        }
        return { ok: true, botName: info.displayName || info.userId || "LINE", notes };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
    connect(line) {
      const token = (line.secrets.token ?? "").trim();
      const secret = (line.secrets.secret ?? "").trim();
      const call = client(root, token);
      const closing = new AbortController();
      let stopped = false;
      let botId: string | undefined;

      const state = () => line.state as LineState;
      const seenSet = new Set<string>(state().seen ?? []);
      const replyTokens = new Map<string, ReplyTokenEntry>();

      const rememberReplyToken = (chatId: string, userId: string, replyToken: string, now: number) => {
        const current = replyTokens.get(chatId);
        // 群里另一个人发言时，不要顶掉上一个人的有效 replyToken。
        if (current && now - current.at < REPLY_TOKEN_TTL_MS && current.userId !== userId) {
          return;
        }
        if (replyTokens.size >= MAX_REPLY_TOKENS && !replyTokens.has(chatId)) {
          const oldest = replyTokens.keys().next().value;
          if (oldest !== undefined) replyTokens.delete(oldest);
        }
        replyTokens.set(chatId, { token: replyToken, userId, at: now });
      };

      const takeFreshReplyToken = (chatId: string, now: number): string | undefined => {
        const entry = replyTokens.get(chatId);
        if (!entry) return undefined;
        replyTokens.delete(chatId);
        return now - entry.at < REPLY_TOKEN_TTL_MS ? entry.token : undefined;
      };

      const sendBatch = async (chatId: string, messages: Record<string, unknown>[]): Promise<string> => {
        let lastId = "";
        let replyToken = takeFreshReplyToken(chatId, Date.now());
        for (let offset = 0; offset < messages.length; offset += MAX_MESSAGES_PER_CALL) {
          const slice = messages.slice(offset, offset + MAX_MESSAGES_PER_CALL);
          const deliver = (kind: "reply" | "push", to: object) =>
            call<{ sentMessages?: { id?: string }[] }>("POST", `/v2/bot/message/${kind}`, { body: { ...to, messages: slice }, repeat: false });
          // 重新送来的事件带的 reply token 可能已经失效，这时没有发出去，改用 push
          const result = replyToken
            ? await deliver("reply", { replyToken }).catch((error: unknown) => {
              if (error instanceof PlatformError && /reply token/i.test(String(error.reason))) return deliver("push", { to: chatId });
              throw error;
            })
            : await deliver("push", { to: chatId });
          replyToken = undefined;
          const sentId = result?.sentMessages?.at(-1)?.id;
          if (!sentId) {
            throw new PlatformError(502, "missing_message_id", t("LINE 未返回消息编号。"));
          }
          lastId = sentId;
        }
        return lastId;
      };

      const processWebhook = (payload: Record<string, unknown>) => {
        if (stopped) return;
        const rawEvents = Array.isArray(payload.events) ? payload.events : [];
        const fresh: ParsedLineEvent[] = [];
        const newSeen: string[] = [];
        const now = Date.now();

        for (const raw of rawEvents) {
          const parsed = parseLineEvent(raw, botId, state().refs);
          if (!parsed) continue;
          if (seenSet.has(parsed.dedupeId)) continue;
          seenSet.add(parsed.dedupeId);
          newSeen.push(parsed.dedupeId);
          if (parsed.replyToken) {
            rememberReplyToken(parsed.event.chat.chatId, parsed.userId, parsed.replyToken, now);
          }
          fresh.push(parsed);
        }

        if (newSeen.length) {
          const nextSeen = pruneSeen(state().seen, newSeen);
          if (seenSet.size > nextSeen.length) {
            seenSet.clear();
            for (const id of nextSeen) seenSet.add(id);
          }
          line.saveState({ seen: nextSeen });
        }

        for (const item of fresh) {
          line.inbound(item.event);
        }
      };

      return {
        start: async () => {
          if (!line.webhookUrl) {
            line.status({ state: "error", detail: t("尚未设置外部可访问的网址，LINE 无法接收消息。请在「设置 → 渠道」填写「Hob 的网址」，并使用公网 HTTPS。") });
            return;
          }
          try {
            const info = await call<{ userId?: string; displayName?: string }>("GET", "/v2/bot/info", { signal: closing.signal });
            botId = info.userId;
            await call("PUT", "/v2/bot/channel/webhook/endpoint", {
              body: { endpoint: line.webhookUrl },
              signal: closing.signal,
            });
            const tested = await call<{ success?: boolean; reason?: string }>("POST", "/v2/bot/channel/webhook/test", {
              body: {},
              repeat: true,
              signal: closing.signal,
            });
            const notes: string[] = [];
            if (tested?.success === false) {
              notes.push(t("LINE Webhook 连通性测试未通过（{reason}），请确认「Hob 的网址」可从公网访问并已开启 Use webhook。", { reason: tested.reason || "error" }));
            }
            line.status({
              state: "online",
              botName: info.displayName || info.userId || "LINE",
              ...(notes.length ? { notes } : {}),
            });
          } catch (error) {
            line.status({ state: "error", detail: (error as Error).message });
          }
        },
        stop: async () => {
          stopped = true;
          closing.abort();
          replyTokens.clear();
        },
        webhook: async (incoming) => {
          if (incoming.method !== "POST") {
            return { status: 405 };
          }
          if (!verifyLineSignature(secret, incoming.body, incoming.headers)) {
            return { status: 401 };
          }
          const parsed = parseWebhookObject(incoming.body);
          if (!parsed) {
            return { status: 400 };
          }
          // 验签通过后立即返回 200，处理在微任务中执行并记录错误，不让 LINE 重推。
          void Promise.resolve()
            .then(() => processWebhook(parsed))
            .catch((error) => console.error("LINE 事件处理失败：", error instanceof Error ? error.message : String(error)));
          return { status: 200, headers: { "content-type": "text/plain; charset=utf-8" }, body: "ok" };
        },
        send: async ({ chat, blocks, text, buttons, file }) => {
          const bodyText = text || blocksText(blocks, false);
          const allButtons = (buttons ?? []).flat();
          const messages: Record<string, unknown>[] = [];
          let sharedRef: string | undefined;
          let perButtonRefs: { ref: string; token: string }[] = [];

          if (file) {
            if (!/^image\/(png|jpeg)$/i.test(file.mime)) {
              throw new Error(t("LINE 仅支持发送 PNG 和 JPEG 格式图片。"));
            }
            const hostedUrl = line.hostFile?.(file);
            if (!hostedUrl || (root === LINE_API && !hostedUrl.startsWith("https://"))) {
              throw new Error(t("发送图片需要可从公网通过 HTTPS 访问的临时文件地址，请在「设置 → 渠道」填写「Hob 的网址」。"));
            }
            messages.push({ type: "image", originalContentUrl: hostedUrl, previewImageUrl: hostedUrl });
            if (allButtons.length) {
              const built = buildButtonMessages(bodyText, allButtons);
              messages.push(...built.messages);
              sharedRef = built.sharedRef;
              perButtonRefs = built.perButtonRefs;
            } else if (bodyText.trim()) {
              for (const part of splitText(bodyText, MAX_TEXT)) {
                messages.push({ type: "text", text: part });
              }
            }
          } else if (allButtons.length) {
            const built = buildButtonMessages(bodyText, allButtons);
            messages.push(...built.messages);
            sharedRef = built.sharedRef;
            perButtonRefs = built.perButtonRefs;
          } else {
            for (const part of splitText(bodyText || t("有新消息"), MAX_TEXT)) {
              messages.push({ type: "text", text: part });
            }
          }

          const sentId = await sendBatch(chat.chatId, messages);
          if (sharedRef || perButtonRefs.length) {
            const refUpdates: Record<string, ButtonRefEntry> = {};
            if (sharedRef) refUpdates[sharedRef] = sentId;
            for (const item of perButtonRefs) refUpdates[item.ref] = { m: sentId, t: item.token };
            line.saveState({ refs: rememberButtonRefs(state().refs, refUpdates) });
          }
          return { id: sentId };
        },
        download: async (ref) => {
          const response = await request("LINE", `${dataRoot}/v2/bot/message/${encodeURIComponent(ref)}/content`, {
            headers: { authorization: `Bearer ${token}` },
            timeout: 600_000,
            repeat: true,
          });
          const length = Number(response.headers.get("content-length") ?? 0);
          if (length > MAX_DOWNLOAD_BYTES) {
            throw new Error(t("LINE 仅支持下载 100 MB 以内的文件。"));
          }
          if (!response.ok) {
            throw new Error(t("LINE 文件下载失败（{code}）。", { code: String(response.status) }));
          }
          return bodyOf(response);
        },
      };
    },
  };
}
