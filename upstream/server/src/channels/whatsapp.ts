// WhatsApp Business Cloud API（Meta Graph API v27.0）。不使用非官方扫码库，全部经 net.ts 发请求以走 Hob 的代理和限流。
// 协议以官方文档为准（v27.0）：
// - 概览与消息：https://developers.facebook.com/docs/whatsapp/cloud-api/overview 、reference/messages
// - 媒体上传与下载：https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media
// - Webhook 与验签：https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks/components
import { setTimeout as sleep } from "node:timers/promises";
import { t } from "../../../shared/i18n.ts";
import { blocksText, bullet, indent } from "./blocks.ts";
import {
  appendLinkButtons,
  clipLabel,
  createQuietWarn,
  isTrustedMediaUrl,
  META_GRAPH_ROOT,
  META_WINDOW_MS,
  metaChallengeResponse,
  metaVerifyToken,
  parseWebhookObject,
  pruneLastInbound,
  pruneSeen,
  splitText,
  verifyMetaSignature,
  type InboundRecord,
} from "./meta.ts";
import { bodyOf, PlatformError, request } from "./net.ts";
import type { ChannelBlock, ChannelButton, ChannelFile, ChannelInbound, ChannelPlatform, ChannelSpan, ChatRef } from "./types.ts";

const MAX_TEXT = 4096;
const MAX_CAPTION = 1024;
const MAX_INTERACTIVE_BODY = 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_BUTTON_TITLE = 20;
const MAX_LIST_TITLE = 24;
const MAX_LIST_DESC = 72;
const MAX_LIST_ROWS = 10;

const ALLOWED_MEDIA_HOSTS = new Set(["graph.facebook.com", "lookaside.fbsbx.com"]);

interface WhatsAppState {
  seen?: string[];
  lastInbound?: Record<string, InboundRecord>;
}

const formatMessageId = (chatId: string, wamid: string): string => `${chatId}/${wamid}`;

function splitMessageId(id: string): [string, string] {
  const at = id.indexOf("/");
  return at < 0 ? ["", id] : [id.slice(0, at), id.slice(at + 1)];
}

function isWindowError(code: number, reason: string): boolean {
  return code === 131047 || code === 470 || /24.?hour|outside the allowed window|re-engagement/i.test(reason);
}

function explain(code: number, reason: string): string {
  if ([10, 100, 190].includes(code) || /token|oauth|permission/i.test(reason)) {
    return t("WhatsApp 凭据无效或权限不足，请核对 Phone number ID、System User token 和 App Secret，并确认已启用 WhatsApp Cloud API。");
  }
  if (isWindowError(code, reason)) {
    return t("对方已超过 24 小时未发消息，WhatsApp 只允许发送已审核的模板。请等待对方再次发消息。");
  }
  if (code === 429 || /rate|too many|throttl/i.test(reason)) {
    return t("WhatsApp 暂时限制了发送速度，请稍后重试。");
  }
  return t("WhatsApp 返回 {code}：{reason}", { code, reason });
}

interface CallOptions {
  body?: object | FormData;
  repeat?: boolean;
  timeout?: number;
  signal?: AbortSignal;
}

function client(root: string, token: string) {
  return async <T = any>(method: string, path: string, options: CallOptions = {}): Promise<T> => {
    const { body, repeat = method === "GET", timeout, signal } = options;
    const url = `${root}/${path.replace(/^\//, "")}`;
    for (let tries = 0; ; tries += 1) {
      const headers: Record<string, string> = { authorization: `Bearer ${token}` };
      let payload: BodyInit | undefined;
      if (body instanceof FormData) {
        payload = body;
      } else if (body !== undefined) {
        headers["content-type"] = "application/json";
        payload = JSON.stringify(body);
      }
      const response = await request("WhatsApp", url, {
        method,
        headers,
        signal,
        repeat,
        timeout: timeout ?? (body instanceof FormData ? 600_000 : 60_000),
        ...(payload !== undefined ? { body: payload } : {}),
      });
      if (response.status === 429) {
        const wait = Math.min(30, Number(response.headers.get("retry-after")) || 1);
        if (tries < 3) {
          await sleep(Math.ceil(wait * 1000), undefined, { signal });
          continue;
        }
      }
      const data = await response.json().catch(() => ({
        error: { code: response.status, message: response.statusText || `http_${response.status}` },
      })) as Record<string, any>;
      if (response.ok && !data.error) return data as T;
      const err = data.error ?? {};
      const code = Number(err.code ?? response.status);
      const reason = String(err.message ?? response.statusText ?? `http_${response.status}`);
      throw new PlatformError(code, reason, explain(code, reason), isWindowError(code, reason));
    }
  };
}

// ---------- 发：WhatsApp 排版与按钮/列表 ----------

function renderSpans(spans: readonly ChannelSpan[], forceBold = false): string {
  return spans.map((span) => {
    if (!span.text.trim()) return span.text;
    const body = span.text.trim();
    const start = span.text.indexOf(body);
    const before = span.text.slice(0, start);
    const after = span.text.slice(start + body.length);
    let out: string;
    if (span.code) {
      out = `\`${body}\``;
    } else {
      out = body;
      if (span.strike) out = `~${out}~`;
      if (span.italic) out = `_${out}_`;
      if (span.bold || forceBold) out = `*${out}*`;
    }
    if (span.href) {
      const [, addr] = /^(?:mailto|tel):(.*)/i.exec(span.href) ?? [];
      if (addr) out = body.includes(addr) ? out : `${out} (${addr})`;
      else out = body === span.href ? span.href : `${out} (${span.href})`;
    }
    return `${before}${out}${after}`;
  }).join("").trim();
}

function renderBlocks(blocks: readonly ChannelBlock[], between = "\n\n"): string {
  return blocks.map((block): string => {
    switch (block.type) {
      case "text":
        return renderSpans(block.spans, block.role === "heading");
      case "list":
        return block.items.map((item, index) => {
          const mark = block.start === undefined ? (bullet(item) ? "- " : "") : `${block.start + index}. `;
          return indent(renderBlocks(item.blocks, "\n"), mark);
        }).join("\n");
      case "code":
        return `\`\`\`\n${block.text}\n\`\`\``;
      case "quote":
        return renderBlocks(block.blocks, "\n").replace(/^/gm, "> ");
      default:
        throw new Error(`WhatsApp 不画 ${block.type}`);
    }
  }).filter(Boolean).join(between);
}

function buildInteractive(bodyText: string, buttons: readonly ChannelButton[]): Record<string, unknown> {
  const fitsReplyButtons = buttons.length <= 3 && buttons.every((button) => button.label.length <= MAX_BUTTON_TITLE);
  if (fitsReplyButtons) {
    return {
      type: "button",
      body: { text: bodyText },
      action: {
        buttons: buttons.map((button) => ({
          type: "reply",
          reply: { id: button.token!, title: button.label },
        })),
      },
    };
  }
  return {
    type: "list",
    body: { text: bodyText },
    action: {
      button: clipLabel(t("查看选项"), MAX_BUTTON_TITLE),
      sections: [
        {
          title: clipLabel(t("选项"), MAX_LIST_TITLE),
          rows: buttons.slice(0, MAX_LIST_ROWS).map((button) => ({
            id: button.token!,
            title: clipLabel(button.label, MAX_LIST_TITLE),
            ...(button.label.length > MAX_LIST_TITLE ? { description: clipLabel(button.label, MAX_LIST_DESC) } : {}),
          })),
        },
      ],
    },
  };
}

// ---------- 收：解析入站消息与交互 ----------

interface ParsedInbound {
  rawId: string;
  chatId: string;
  event: ChannelInbound;
}

function filesFromMessage(message: any): NonNullable<Extract<ChannelInbound, { kind: "message" }>["files"]> {
  const kinds: [string, string][] = [
    ["image", "image.jpg"],
    ["document", "file"],
    ["audio", "audio.ogg"],
    ["video", "video.mp4"],
    ["sticker", "sticker.webp"],
  ];
  for (const [kind, fallbackName] of kinds) {
    const media = message[kind];
    if (!media?.id) continue;
    const name = String(media.filename || fallbackName);
    return [{
      ref: JSON.stringify({ id: String(media.id) }),
      name,
      ...(media.mime_type ? { mime: String(media.mime_type) } : {}),
      ...(typeof media.file_size === "number" ? { size: media.file_size } : {}),
    }];
  }
  return [];
}

function extractMessages(payload: Record<string, unknown>): ParsedInbound[] {
  const out: ParsedInbound[] = [];
  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray((entry as any)?.changes) ? (entry as any).changes : [];
    for (const change of changes) {
      if (change?.field !== "messages") continue;
      const value = change.value ?? {};
      const contacts: any[] = Array.isArray(value.contacts) ? value.contacts : [];
      const messages: any[] = Array.isArray(value.messages) ? value.messages : [];
      for (const message of messages) {
        const from = String(message?.from ?? "");
        const rawId = String(message?.id ?? "");
        if (!from || !rawId || message.type === "reaction") continue;
        const chat: ChatRef = { chatId: from };
        const contactName = contacts.find((item) => item?.wa_id === from)?.profile?.name;
        const fromUser = { userId: from, ...(contactName ? { name: String(contactName) } : {}) };

        const buttonToken = message.interactive?.button_reply?.id
          ?? message.interactive?.list_reply?.id
          ?? message.button?.payload;
        if (buttonToken) {
          // WhatsApp 把带按钮那条消息的编号放在 context.id 里，Hob 靠它找回卡片。
          const sourceId = message.context?.id ? String(message.context.id) : rawId;
          out.push({
            rawId,
            chatId: from,
            event: {
              kind: "action",
              chat,
              from: fromUser,
              messageId: formatMessageId(from, sourceId),
              token: String(buttonToken),
            },
          });
          continue;
        }

        const files = filesFromMessage(message);
        const mediaCaption = message.image?.caption ?? message.document?.caption ?? message.video?.caption;
        const locationText = message.location ? `${message.location.latitude}, ${message.location.longitude}` : "";
        const text = String(message.text?.body ?? mediaCaption ?? locationText ?? "");
        if (!text && !files.length) continue;
        const replyTo = message.context?.id ? formatMessageId(from, String(message.context.id)) : undefined;
        out.push({
          rawId,
          chatId: from,
          event: {
            kind: "message",
            chat,
            private: true,
            from: fromUser,
            messageId: formatMessageId(from, rawId),
            text,
            ...(files.length ? { files } : {}),
            ...(replyTo ? { replyTo } : {}),
          },
        });
      }
    }
  }
  return out;
}

const isWhatsAppPhoto = (file: ChannelFile): boolean =>
  /^image\/(jpeg|png)$/i.test(file.mime) && file.data.length <= MAX_IMAGE_BYTES;

// ---------- 平台 ----------

/** root 只给测试换成假服务器。 */
export function whatsappPlatform(root = META_GRAPH_ROOT): ChannelPlatform {
  return {
    id: "whatsapp",
    name: "WhatsApp",
    get config() {
      return [
        { key: "phoneNumberId", title: "Phone number ID", description: t("在 Meta for Developers 的 WhatsApp API Setup 页面获取。"), required: true },
        { key: "token", title: "System User token", description: t("填写长期 System User access token，请勿使用临时测试令牌。"), sensitive: true, required: true },
        { key: "appSecret", title: "App Secret", description: t("在 Meta for Developers 的应用设置 → 基本设置中获取。"), sensitive: true, required: true },
      ];
    },
    get setup() {
      return [
        t("打开 [Meta for Developers](https://developers.facebook.com/apps)，创建或选择一个应用，并添加 **WhatsApp** 产品。"),
        t("在 **WhatsApp → API Setup** 复制 **Phone number ID**；在 **Business Settings → Users → System Users** 创建 System User，授予 WhatsApp 资产权限并生成长期 **System User access token**。"),
        t("在 **应用设置 → 基本设置** 复制 **App Secret**，将三项填写到下方并保存。"),
        t("保存后复制线路页显示的 Callback URL 和验证令牌，在 Meta 的 **WhatsApp → Configuration → Webhook** 中填写并订阅 `messages`。没有公网 HTTPS 地址时，请先在「设置 → 渠道」填写「Hob 的网址」。"),
      ].map((step, index) => `${index + 1}. ${step}`).join("\n");
    },
    capabilities: {
      maxText: MAX_TEXT,
      blocks: ["list", "code", "quote"],
      images: true,
      mixed: false,
      caption: MAX_CAPTION,
      files: true,
      maxFile: MAX_FILE_BYTES,
      buttons: { perRow: 3, max: MAX_LIST_ROWS },
      replyHours: 24,
    },
    test: async (values) => {
      const phone = values.phoneNumberId?.trim() ?? "";
      const token = values.token?.trim() ?? "";
      const secret = values.appSecret?.trim() ?? "";
      if (!phone) return { ok: false, error: t("请填写「Phone number ID」。") };
      if (!token) return { ok: false, error: t("请填写「System User token」。") };
      if (!secret) return { ok: false, error: t("请填写「App Secret」。") };
      try {
        const call = client(root, token);
        const info = await call<{ verified_name?: string; display_phone_number?: string }>("GET", `${encodeURIComponent(phone)}?fields=verified_name,display_phone_number`);
        return {
          ok: true,
          botName: info.verified_name || info.display_phone_number || phone,
          notes: [t("请在 Meta 的 WhatsApp Webhook 设置中订阅 messages，回调地址须为公网 HTTPS。")],
        };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
    connect(line) {
      const phone = (line.config.phoneNumberId ?? "").trim();
      const token = (line.secrets.token ?? "").trim();
      const secret = (line.secrets.appSecret ?? "").trim();
      const call = client(root, token);
      const readWarn = createQuietWarn();
      const typingWarn = createQuietWarn();
      const closing = new AbortController();
      let stopped = false;

      const state = () => line.state as WhatsAppState;
      const seenSet = new Set<string>(state().seen ?? []);

      const sendRawMessage = async (chatId: string, body: Record<string, unknown>): Promise<string> => {
        const result = await call<{ messages?: { id?: string }[] }>("POST", `${encodeURIComponent(phone)}/messages`, {
          body: { messaging_product: "whatsapp", recipient_type: "individual", to: chatId, ...body },
          repeat: false,
        });
        const sentId = result?.messages?.[0]?.id;
        if (!sentId) {
          throw new PlatformError(502, "missing_message_id", t("WhatsApp 未返回消息编号。"));
        }
        return formatMessageId(chatId, sentId);
      };

      const sendTextChunks = async (chatId: string, text: string, replyTo?: string): Promise<string> => {
        const chunks = splitText(text, MAX_TEXT);
        let lastId = "";
        for (const [index, chunk] of chunks.entries()) {
          const context = index === 0 && replyTo ? { context: { message_id: splitMessageId(replyTo)[1] } } : {};
          lastId = await sendRawMessage(chatId, { type: "text", text: { preview_url: false, body: chunk }, ...context });
        }
        return lastId;
      };

      const sendInteractiveMessage = async (
        chatId: string,
        bodyText: string,
        buttons: readonly ChannelButton[],
        replyTo?: string,
      ): Promise<string> => {
        if (bodyText.length > MAX_INTERACTIVE_BODY) {
          await sendTextChunks(chatId, bodyText, replyTo);
          return sendRawMessage(chatId, {
            type: "interactive",
            interactive: buildInteractive(t("请选择："), buttons),
          });
        }
        return sendRawMessage(chatId, {
          type: "interactive",
          interactive: buildInteractive(bodyText || t("请选择："), buttons),
          ...(replyTo ? { context: { message_id: splitMessageId(replyTo)[1] } } : {}),
        });
      };

      const markRead = (rawId: string) => {
        void call("POST", `${encodeURIComponent(phone)}/messages`, {
          body: { messaging_product: "whatsapp", status: "read", message_id: rawId },
          repeat: true,
          signal: closing.signal,
        }).then(
          () => readWarn.ok(),
          (error) => { if (!stopped) readWarn.warn("WhatsApp 标记已读失败", error); },
        );
      };

      const processWebhook = (payload: Record<string, unknown>) => {
        if (stopped) return;
        const parsed = extractMessages(payload);
        const freshEvents: ParsedInbound[] = [];
        const newSeen: string[] = [];
        const inboundUpdates: Record<string, InboundRecord> = {};
        const now = Date.now();

        for (const item of parsed) {
          if (seenSet.has(item.rawId)) continue;
          seenSet.add(item.rawId);
          newSeen.push(item.rawId);
          inboundUpdates[item.chatId] = { at: now, id: item.rawId };
          freshEvents.push(item);
        }

        if (newSeen.length || Object.keys(inboundUpdates).length) {
          const nextSeen = pruneSeen(state().seen, newSeen);
          // 同步裁剪内存集合，避免长期运行后无限增长。
          if (seenSet.size > nextSeen.length) {
            seenSet.clear();
            for (const id of nextSeen) seenSet.add(id);
          }
          line.saveState({
            seen: nextSeen,
            lastInbound: pruneLastInbound(state().lastInbound, inboundUpdates),
          });
        }

        for (const item of freshEvents) {
          markRead(item.rawId);
          line.inbound(item.event);
        }
      };

      return {
        start: async () => {
          if (!line.webhookUrl) {
            line.status({ state: "error", detail: t("尚未设置外部可访问的网址，WhatsApp 无法接收消息。请在「设置 → 渠道」填写「Hob 的网址」，并使用公网 HTTPS。") });
            return;
          }
          try {
            const info = await call<{ verified_name?: string; display_phone_number?: string }>(
              "GET",
              `${encodeURIComponent(phone)}?fields=verified_name,display_phone_number`,
              { signal: closing.signal },
            );
            line.status({
              state: "online",
              botName: info.verified_name || info.display_phone_number || phone,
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
          // 验签通过后先回 200，处理在微任务中执行并记录错误，防止平台重推。
          void Promise.resolve()
            .then(() => processWebhook(parsed))
            .catch((error) => console.error("WhatsApp 事件处理失败：", error instanceof Error ? error.message : String(error)));
          return { status: 200, headers: { "content-type": "text/plain; charset=utf-8" }, body: "EVENT_RECEIVED" };
        },
        send: async ({ chat, blocks, text, file, buttons, replyTo }) => {
          const last = state().lastInbound?.[chat.chatId];
          if (last && Date.now() - last.at > META_WINDOW_MS) {
            throw new PlatformError(
              131047,
              "outside the allowed window",
              t("对方已超过 24 小时未发消息，WhatsApp 只允许发送已审核的模板。请等待对方再次发消息。"),
              true,
            );
          }

          const allButtons = (buttons ?? []).flat();
          const linkButtons = allButtons.filter((button) => Boolean(button.url));
          const tokenButtons = allButtons.filter((button) => Boolean(button.token));
          const rendered = blocks.length ? renderBlocks(blocks) : text;
          const bodyText = appendLinkButtons(rendered || text, linkButtons);

          if (file) {
            const form = new FormData();
            form.set("messaging_product", "whatsapp");
            form.set("file", new Blob([file.data as Uint8Array<ArrayBuffer>], { type: file.mime }), file.name);
            const uploaded = await call<{ id?: string }>("POST", `${encodeURIComponent(phone)}/media`, { body: form, repeat: false });
            if (!uploaded?.id) {
              throw new PlatformError(502, "missing_media_id", t("WhatsApp 上传媒体失败，未返回媒体编号。"));
            }
            const mediaType = isWhatsAppPhoto(file) ? "image" : "document";
            const sentOverflow = !tokenButtons.length && bodyText.length > MAX_CAPTION;
            const mediaCaption = !tokenButtons.length && bodyText.length <= MAX_CAPTION ? bodyText : "";
            if (sentOverflow) {
              await sendTextChunks(chat.chatId, bodyText, replyTo);
            }
            const mediaPayload: Record<string, unknown> = {
              id: uploaded.id,
              ...(mediaCaption ? { caption: mediaCaption } : {}),
              ...(mediaType === "document" ? { filename: file.name } : {}),
            };
            const mediaMsgId = await sendRawMessage(chat.chatId, {
              type: mediaType,
              [mediaType]: mediaPayload,
              ...(replyTo && !sentOverflow ? { context: { message_id: splitMessageId(replyTo)[1] } } : {}),
            });
            if (tokenButtons.length) {
              const btnMsgId = await sendInteractiveMessage(chat.chatId, bodyText, tokenButtons);
              return { id: btnMsgId };
            }
            return { id: mediaMsgId };
          }

          if (tokenButtons.length) {
            const id = await sendInteractiveMessage(chat.chatId, bodyText, tokenButtons, replyTo);
            return { id };
          }

          const id = await sendTextChunks(chat.chatId, bodyText || blocksText(blocks, false), replyTo);
          return { id };
        },
        react: async (id, emoji) => {
          const [chatId, messageId] = splitMessageId(id);
          await call("POST", `${encodeURIComponent(phone)}/messages`, {
            body: {
              messaging_product: "whatsapp",
              recipient_type: "individual",
              to: chatId,
              type: "reaction",
              reaction: { message_id: messageId, emoji },
            },
            repeat: true,
          });
        },
        typing: async ({ chatId }) => {
          const inbound = state().lastInbound?.[chatId];
          if (!inbound) return;
          try {
            await call("POST", `${encodeURIComponent(phone)}/messages`, {
              body: {
                messaging_product: "whatsapp",
                status: "read",
                message_id: inbound.id,
                typing_indicator: { type: "text" },
              },
              repeat: true,
              signal: closing.signal,
            });
            typingWarn.ok();
          } catch (error) {
            if (!stopped) typingWarn.warn("WhatsApp 发送正在输入状态失败", error);
          }
        },
        download: async (ref) => {
          let mediaId: string;
          try {
            const parsed = JSON.parse(ref) as { id?: string };
            mediaId = String(parsed.id ?? "");
          } catch {
            mediaId = ref;
          }
          if (!mediaId) throw new Error(t("WhatsApp 媒体编号无效。"));
          const meta = await call<{ url?: string; file_size?: number }>("GET", encodeURIComponent(mediaId));
          if (typeof meta.file_size === "number" && meta.file_size > MAX_FILE_BYTES) {
            throw new Error(t("WhatsApp 仅支持下载 100 MB 以内的文件。"));
          }
          // 下载媒体需要带令牌，因此严格校验域名，仅允许 Meta 的媒体下载域名。
          if (!meta.url || !isTrustedMediaUrl(meta.url, root, (host) => ALLOWED_MEDIA_HOSTS.has(host))) {
            throw new Error(t("该媒体地址不在允许的 WhatsApp 域名内，已拒绝下载。"));
          }
          const response = await request("WhatsApp", meta.url, {
            headers: { authorization: `Bearer ${token}` },
            timeout: 600_000,
            repeat: true,
          });
          if (!response.ok) {
            throw new Error(t("WhatsApp 文件下载失败（{code}）。", { code: String(response.status) }));
          }
          return bodyOf(response);
        },
      };
    },
  };
}
