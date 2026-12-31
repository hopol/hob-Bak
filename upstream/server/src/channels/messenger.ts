// Meta Messenger Platform Send API（Graph API v27.0）。不使用非官方库，全部经 net.ts 发请求以走 Hob 的代理和限流。
// 协议以官方文档为准（v27.0）：
// - Webhook 与验签：https://developers.facebook.com/docs/messenger-platform/webhooks
// - 发送消息、按钮模板（正文 640 字、按钮 3 个、标题 20 字）与快捷回复（最多 13 个、标题 20 字）：
//   https://developers.facebook.com/docs/messenger-platform/send-messages 、send-messages/templates 、send-messages/quick-replies
// - 附件上传接口（/me/message_attachments，单文件 25 MB）：https://developers.facebook.com/docs/messenger-platform/send-messages/saving-assets
import { setTimeout as sleep } from "node:timers/promises";
import { t } from "../../../shared/i18n.ts";
import { blocksText } from "./blocks.ts";
import {
  appendLinkButtons,
  clipLabel,
  createQuietWarn,
  decodeButtonPayload,
  encodeButtonPayload,
  isTrustedMediaUrl,
  META_GRAPH_ROOT,
  META_WINDOW_MS,
  metaAppSecretProof,
  metaChallengeResponse,
  metaVerifyToken,
  newButtonRef,
  parseWebhookObject,
  pruneLastInbound,
  pruneSeen,
  rememberButtonRefs,
  splitText,
  verifyMetaSignature,
  type ButtonRefEntry,
  type InboundRecord,
} from "./meta.ts";
import { bodyOf, PlatformError, request } from "./net.ts";
import type { ChannelButton, ChannelInbound, ChannelPlatform, ChatRef } from "./types.ts";

const MAX_TEXT = 2000;
const MAX_TEMPLATE_TEXT = 640;
const MAX_BUTTON_TITLE = 20;
const MAX_PAYLOAD = 1000;
const MAX_QUICK_REPLIES = 13;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;

const ALLOWED_MEDIA_SUFFIXES = [".fbcdn.net", ".fbsbx.com", ".facebook.com"];

interface MessengerState {
  seen?: string[];
  lastInbound?: Record<string, InboundRecord>;
  refs?: Record<string, ButtonRefEntry>;
}

const isMessengerMediaUrl = (rawUrl: string, root: string): boolean =>
  isTrustedMediaUrl(rawUrl, root, (host) => ALLOWED_MEDIA_SUFFIXES.some((suffix) => host.endsWith(suffix)));

function isWindowError(code: number, subcode: number | undefined, reason: string): boolean {
  return subcode === 2018278
    || code === 551
    || code === 470
    || /24.?hour|outside.*window|messaging window/i.test(reason);
}

function explain(code: number, subcode: number | undefined, reason: string): string {
  if (isWindowError(code, subcode, reason)) {
    return t("对方已超过 Messenger 的 24 小时消息窗口，平台暂不允许发送。请等待对方再次发消息。");
  }
  if ([10, 100, 190].includes(code) || /token|oauth|permission/i.test(reason)) {
    return t("Messenger 凭据无效或权限不足，请核对 Page access token 和 App Secret，并确认应用已订阅该 Page 的 messages 事件。");
  }
  if (code === 429 || /rate|too many|limit/i.test(reason)) {
    return t("Messenger 暂时限制了发送速度，请稍后重试。");
  }
  return t("Messenger 返回 {code}：{reason}", { code, reason });
}

interface CallOptions {
  body?: object | FormData;
  repeat?: boolean;
  timeout?: number;
  signal?: AbortSignal;
}

function client(root: string, token: string, secret: string) {
  const proof = metaAppSecretProof(token, secret);
  return async <T = any>(method: string, path: string, options: CallOptions = {}): Promise<T> => {
    const { body, repeat = method === "GET", timeout, signal } = options;
    const sep = path.includes("?") ? "&" : "?";
    const url = `${root}${path}${sep}appsecret_proof=${proof}`;
    for (let tries = 0; ; tries += 1) {
      const headers: Record<string, string> = { authorization: `Bearer ${token}` };
      let payload: BodyInit | undefined;
      if (body instanceof FormData) {
        payload = body;
      } else if (body !== undefined) {
        headers["content-type"] = "application/json";
        payload = JSON.stringify(body);
      }
      const response = await request("Messenger", url, {
        method,
        headers,
        signal,
        repeat,
        timeout: timeout ?? (body instanceof FormData ? 600_000 : 60_000),
        ...(payload !== undefined ? { body: payload } : {}),
      });
      if (response.status === 429 && tries < 3) {
        const wait = Math.min(30, Number(response.headers.get("retry-after")) || 1);
        await sleep(Math.ceil(wait * 1000), undefined, { signal });
        continue;
      }
      const data = await response.json().catch(() => ({
        error: { code: response.status, message: response.statusText || `http_${response.status}` },
      })) as Record<string, any>;
      if (response.ok && !data.error) return data as T;
      const err = data.error ?? {};
      const code = Number(err.code ?? response.status);
      const subcode = typeof err.error_subcode === "number" ? err.error_subcode : undefined;
      const reason = String(err.message ?? response.statusText ?? `http_${response.status}`);
      throw new PlatformError(code, reason, explain(code, subcode, reason), isWindowError(code, subcode, reason));
    }
  };
}

// ---------- 收：解析入站消息、postback 与 quick_reply ----------

interface ParsedMessengerEvent {
  dedupeId: string;
  chatId: string;
  event: ChannelInbound;
}

function extractMessagingEvents(
  payload: Record<string, unknown>,
  root: string,
  refs: Record<string, ButtonRefEntry> | undefined,
): ParsedMessengerEvent[] {
  const out: ParsedMessengerEvent[] = [];
  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  for (const entry of entries) {
    const items = Array.isArray((entry as any)?.messaging) ? (entry as any).messaging : [];
    for (const item of items) {
      const senderId = String(item?.sender?.id ?? "");
      if (!senderId) continue;
      const chat: ChatRef = { chatId: senderId };
      const from = { userId: senderId };

      if (item.postback && typeof item.postback.payload === "string") {
        const dedupeId = String(item.postback.mid ?? `${senderId}:pb:${item.timestamp ?? ""}:${item.postback.payload}`);
        const decoded = decodeButtonPayload(item.postback.payload, refs);
        out.push({
          dedupeId,
          chatId: senderId,
          event: {
            kind: "action",
            chat,
            from,
            messageId: decoded.messageId ?? dedupeId,
            token: decoded.token,
          },
        });
        continue;
      }

      const message = item.message;
      if (!message || message.is_echo) continue;
      const mid = String(message.mid ?? "");
      if (!mid) continue;

      if (message.quick_reply && typeof message.quick_reply.payload === "string") {
        const decoded = decodeButtonPayload(message.quick_reply.payload, refs);
        out.push({
          dedupeId: mid,
          chatId: senderId,
          event: {
            kind: "action",
            chat,
            from,
            messageId: decoded.messageId ?? mid,
            token: decoded.token,
          },
        });
        continue;
      }

      const attachments = Array.isArray(message.attachments) ? message.attachments : [];
      const files = attachments
        .filter((att: any) => att?.type !== "fallback" && typeof att?.payload?.url === "string" && isMessengerMediaUrl(att.payload.url, root))
        .map((att: any) => ({
          ref: String(att.payload.url),
          name: att.type === "image" ? "image.jpg" : att.type === "audio" ? "audio.mp4" : att.type === "video" ? "video.mp4" : "file",
          ...(typeof att.payload.size === "number" ? { size: att.payload.size } : {}),
        }));

      const text = String(message.text ?? "");
      if (!text && !files.length) continue;
      const replyTo = message.reply_to?.mid ? String(message.reply_to.mid) : undefined;
      out.push({
        dedupeId: mid,
        chatId: senderId,
        event: {
          kind: "message",
          chat,
          private: true,
          from,
          messageId: mid,
          text,
          ...(files.length ? { files } : {}),
          ...(replyTo ? { replyTo } : {}),
        },
      });
    }
  }
  return out;
}

// ---------- 平台 ----------

/** root 只给测试换成假服务器。 */
export function messengerPlatform(root = META_GRAPH_ROOT): ChannelPlatform {
  return {
    id: "messenger",
    name: "Messenger",
    get config() {
      return [
        { key: "pageToken", title: "Page access token", description: t("在 Meta for Developers 的 Messenger 设置中为 Page 生成。"), sensitive: true, required: true },
        { key: "appSecret", title: "App Secret", description: t("在 Meta for Developers 的应用设置 → 基本设置中获取。"), sensitive: true, required: true },
      ];
    },
    get setup() {
      return [
        t("打开 [Meta for Developers](https://developers.facebook.com/apps)，创建或选择一个应用，添加 **Messenger** 产品，并将 Page 连接到应用。"),
        t("在 **Messenger → Settings** 为该 Page 生成 **Page access token**；在 **应用设置 → 基本设置** 复制 **App Secret**，将两项填写到下方并保存。"),
        t("保存后复制线路页显示的 Callback URL 和验证令牌，在 Meta 的 **Webhooks** 中为该 Page 填写并订阅 `messages` 和 `messaging_postbacks`。没有公网 HTTPS 地址时，请先在「设置 → 渠道」填写「Hob 的网址」。"),
      ].map((step, index) => `${index + 1}. ${step}`).join("\n");
    },
    capabilities: {
      maxText: MAX_TEXT,
      images: true,
      files: true,
      maxFile: MAX_UPLOAD_BYTES,
      buttons: { perRow: 3, max: MAX_QUICK_REPLIES },
      replyHours: 24,
    },
    test: async (values) => {
      const token = values.pageToken?.trim() ?? "";
      const secret = values.appSecret?.trim() ?? "";
      if (!token) return { ok: false, error: t("请填写「Page access token」。") };
      if (!secret) return { ok: false, error: t("请填写「App Secret」。") };
      try {
        const call = client(root, token, secret);
        const info = await call<{ name?: string; id?: string }>("GET", "/me?fields=name,id");
        return {
          ok: true,
          botName: info.name || info.id || "Messenger",
          notes: [t("请在 Meta Webhooks 中为该 Page 订阅 messages 和 messaging_postbacks，回调地址须为公网 HTTPS。")],
        };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
    connect(line) {
      const token = (line.secrets.pageToken ?? "").trim();
      const secret = (line.secrets.appSecret ?? "").trim();
      const call = client(root, token, secret);
      const typingWarn = createQuietWarn();
      const closing = new AbortController();
      let stopped = false;

      const state = () => line.state as MessengerState;
      const seenSet = new Set<string>(state().seen ?? []);

      const sendRawMessage = async (chatId: string, message: Record<string, unknown>): Promise<string> => {
        const result = await call<{ message_id?: string }>("POST", "/me/messages", {
          body: { recipient: { id: chatId }, messaging_type: "RESPONSE", message },
          repeat: false,
        });
        if (!result?.message_id) {
          throw new PlatformError(502, "missing_message_id", t("Messenger 未返回消息编号。"));
        }
        return result.message_id;
      };

      const sendTextChunks = async (chatId: string, text: string): Promise<string> => {
        let lastId = "";
        for (const chunk of splitText(text || t("有新消息"), MAX_TEXT)) {
          lastId = await sendRawMessage(chatId, { text: chunk });
        }
        return lastId;
      };

      const sendWithButtons = async (chatId: string, bodyText: string, allButtons: readonly ChannelButton[]): Promise<string> => {
        const validButtons = allButtons.filter((button) => Boolean(button.token || button.url));
        if (!validButtons.length) return sendTextChunks(chatId, bodyText);

        const canUseTemplateDirectly = validButtons.length <= 3
          && validButtons.every((button) => !button.url || /^https?:\/\//i.test(button.url));

        const sharedRef = validButtons.some((button) => Boolean(button.token)) ? newButtonRef() : undefined;
        const perButtonRefs: { ref: string; token: string }[] = [];

        const encodeToken = (buttonToken: string): string => {
          const encoded = encodeButtonPayload(sharedRef!, buttonToken, MAX_PAYLOAD);
          if (encoded.inlineToken) return encoded.payload;
          const itemRef = newButtonRef();
          perButtonRefs.push({ ref: itemRef, token: buttonToken });
          return `h:${itemRef}`;
        };

        const saveRefs = (sentId: string) => {
          const hasShared = Boolean(sharedRef && perButtonRefs.length < validButtons.filter((b) => b.token).length);
          if (!hasShared && !perButtonRefs.length) return;
          const updates: Record<string, ButtonRefEntry> = {};
          if (hasShared) updates[sharedRef!] = sentId;
          for (const item of perButtonRefs) updates[item.ref] = { m: sentId, t: item.token };
          line.saveState({ refs: rememberButtonRefs(state().refs, updates) });
        };

        const sendButtonTemplate = async (text: string, buttons: readonly ChannelButton[]): Promise<string> => {
          const templateButtons = buttons.map((button) => (button.url
            ? { type: "web_url", title: clipLabel(button.label, MAX_BUTTON_TITLE), url: button.url }
            : { type: "postback", title: clipLabel(button.label, MAX_BUTTON_TITLE), payload: encodeToken(button.token!) }));
          if (text.length > MAX_TEMPLATE_TEXT) {
            await sendTextChunks(chatId, text);
            const sentId = await sendRawMessage(chatId, {
              attachment: { type: "template", payload: { template_type: "button", text: t("请选择："), buttons: templateButtons } },
            });
            saveRefs(sentId);
            return sentId;
          }
          const sentId = await sendRawMessage(chatId, {
            attachment: { type: "template", payload: { template_type: "button", text: text || t("请选择："), buttons: templateButtons } },
          });
          saveRefs(sentId);
          return sentId;
        };

        if (canUseTemplateDirectly) {
          return sendButtonTemplate(bodyText, validButtons);
        }

        // Quick Replies 无法打开网页链接，把链接按钮以「名字：网址」写进正文。
        const linkButtons = validButtons.filter((button) => Boolean(button.url));
        const tokenButtons = validButtons.filter((button) => Boolean(button.token));
        const textWithLinks = appendLinkButtons(bodyText, linkButtons);

        if (!tokenButtons.length) {
          return sendTextChunks(chatId, textWithLinks);
        }
        if (tokenButtons.length <= 3) {
          return sendButtonTemplate(textWithLinks, tokenButtons);
        }

        const quickReplies = tokenButtons.slice(0, MAX_QUICK_REPLIES).map((button) => ({
          content_type: "text",
          title: clipLabel(button.label, MAX_BUTTON_TITLE),
          payload: encodeToken(button.token!),
        }));
        const chunks = splitText(textWithLinks || t("请选择："), MAX_TEXT);
        for (const chunk of chunks.slice(0, -1)) {
          await sendRawMessage(chatId, { text: chunk });
        }
        const sentId = await sendRawMessage(chatId, { text: chunks.at(-1)!, quick_replies: quickReplies });
        saveRefs(sentId);
        return sentId;
      };

      const processWebhook = (payload: Record<string, unknown>) => {
        if (stopped) return;
        const parsed = extractMessagingEvents(payload, root, state().refs);
        const fresh: ParsedMessengerEvent[] = [];
        const newSeen: string[] = [];
        const inboundUpdates: Record<string, InboundRecord> = {};
        const now = Date.now();

        for (const item of parsed) {
          if (seenSet.has(item.dedupeId)) continue;
          seenSet.add(item.dedupeId);
          newSeen.push(item.dedupeId);
          inboundUpdates[item.chatId] = { at: now, id: item.dedupeId };
          fresh.push(item);
        }

        if (newSeen.length || Object.keys(inboundUpdates).length) {
          const nextSeen = pruneSeen(state().seen, newSeen);
          if (seenSet.size > nextSeen.length) {
            seenSet.clear();
            for (const id of nextSeen) seenSet.add(id);
          }
          line.saveState({
            seen: nextSeen,
            lastInbound: pruneLastInbound(state().lastInbound, inboundUpdates),
          });
        }

        for (const item of fresh) {
          line.inbound(item.event);
        }
      };

      return {
        start: async () => {
          if (!line.webhookUrl) {
            line.status({ state: "error", detail: t("尚未设置外部可访问的网址，Messenger 无法接收消息。请在「设置 → 渠道」填写「Hob 的网址」，并使用公网 HTTPS。") });
            return;
          }
          try {
            const info = await call<{ name?: string; id?: string }>("GET", "/me?fields=name,id", { signal: closing.signal });
            line.status({
              state: "online",
              botName: info.name || info.id || "Messenger",
              notes: [t("Webhook 验证令牌：{token}", { token: metaVerifyToken(line.id, secret) })],
            });
          } catch (error) {
            line.status({ state: "error", detail: (error as Error).message });
          }
        },
        stop: async () => {
          stopped = true;
          closing.abort();
        },
        webhook: async (incoming) => {
          if (incoming.method === "GET") {
            return metaChallengeResponse(incoming, line.id, secret);
          }
          if (incoming.method !== "POST") {
            return { status: 405 };
          }
          if (!verifyMetaSignature(secret, incoming.body, incoming.headers)) {
            return { status: 401 };
          }
          const parsed = parseWebhookObject(incoming.body);
          if (!parsed) {
            return { status: 400 };
          }
          // 验签通过后先回 200，处理在微任务中执行并记录错误，不让平台重推。
          void Promise.resolve()
            .then(() => processWebhook(parsed))
            .catch((error) => console.error("Messenger 事件处理失败：", error instanceof Error ? error.message : String(error)));
          return { status: 200, headers: { "content-type": "text/plain; charset=utf-8" }, body: "EVENT_RECEIVED" };
        },
        send: async ({ chat, blocks, text, file, buttons }) => {
          const last = state().lastInbound?.[chat.chatId];
          if (last && Date.now() - last.at > META_WINDOW_MS) {
            throw new PlatformError(
              10,
              "outside messaging window",
              t("对方已超过 Messenger 的 24 小时消息窗口，平台暂不允许发送。请等待对方再次发消息。"),
              true,
            );
          }

          const bodyText = text || blocksText(blocks, false);
          const allButtons = (buttons ?? []).flat();

          if (file) {
            const type = file.mime.startsWith("image/") ? "image" : "file";
            const form = new FormData();
            form.set("message", JSON.stringify({ attachment: { type, payload: { is_reusable: false } } }));
            form.set("filedata", new Blob([file.data as Uint8Array<ArrayBuffer>], { type: file.mime }), file.name);
            const uploaded = await call<{ attachment_id?: string }>("POST", "/me/message_attachments", { body: form, repeat: false });
            if (!uploaded?.attachment_id) {
              throw new PlatformError(502, "missing_attachment_id", t("Messenger 上传附件失败，未返回附件编号。"));
            }
            const attachmentMsgId = await sendRawMessage(chat.chatId, {
              attachment: { type, payload: { attachment_id: uploaded.attachment_id } },
            });
            if (allButtons.length) {
              const btnMsgId = await sendWithButtons(chat.chatId, bodyText, allButtons);
              return { id: btnMsgId };
            }
            if (bodyText.trim()) {
              const textId = await sendTextChunks(chat.chatId, bodyText);
              return { id: textId };
            }
            return { id: attachmentMsgId };
          }

          if (allButtons.length) {
            const id = await sendWithButtons(chat.chatId, bodyText, allButtons);
            return { id };
          }

          const id = await sendTextChunks(chat.chatId, bodyText);
          return { id };
        },
        typing: async ({ chatId }) => {
          try {
            await call("POST", "/me/messages", {
              body: { recipient: { id: chatId }, sender_action: "typing_on" },
              repeat: true,
              signal: closing.signal,
            });
            typingWarn.ok();
          } catch (error) {
            if (!stopped) typingWarn.warn("Messenger 发送正在输入状态失败", error);
          }
        },
        download: async (ref) => {
          // 附件地址由 Meta CDN 预签名，只允许从 Meta 域名下载且绝不附带 Page access token。
          if (!isMessengerMediaUrl(ref, root)) {
            throw new Error(t("该附件地址不在允许的 Meta 域名内，已拒绝下载。"));
          }
          const response = await request("Messenger", ref, { timeout: 600_000, repeat: true });
          const length = Number(response.headers.get("content-length") ?? 0);
          if (length > MAX_DOWNLOAD_BYTES) {
            throw new Error(t("Messenger 仅支持下载 100 MB 以内的文件。"));
          }
          if (!response.ok) {
            throw new Error(t("Messenger 文件下载失败（{code}）。", { code: String(response.status) }));
          }
          return bodyOf(response);
        },
      };
    },
  };
}
