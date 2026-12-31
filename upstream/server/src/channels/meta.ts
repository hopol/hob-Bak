// Meta 平台（WhatsApp、Messenger）共用的验签、状态裁剪、链接处理和文字切分。
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ChannelButton, ChannelWebhookRequest, ChannelWebhookResponse } from "./types.ts";

const META_GRAPH_VERSION = "v27.0";
export const META_GRAPH_ROOT = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
export const META_WINDOW_MS = 24 * 3600_000;
const MAX_SEEN_IDS = 500;
const MAX_LAST_INBOUND = 50;
const MAX_BUTTON_REFS = 200;

export interface InboundRecord {
  at: number;
  id: string;
}

export type ButtonRefEntry = string | { m: string; t: string };

/** 恒定时间比较两个字符串，用于验签和验证令牌比对。 */
export function equalText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** 不区分大小写地读取请求头。 */
export function headerOf(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

/** 用线路编号和 App Secret 推导出固定的 Webhook 验证令牌，无需用户手编。 */
export function metaVerifyToken(lineId: string, appSecret: string): string {
  return createHmac("sha256", appSecret).update(`hob:${lineId}`).digest("hex").slice(0, 32);
}

/** 校验 Meta 的 X-Hub-Signature-256（基于原始请求体）。 */
export function verifyMetaSignature(appSecret: string, rawBody: string, headers: Record<string, string>): boolean {
  const given = headerOf(headers, "x-hub-signature-256");
  if (!appSecret || !given) return false;
  const expected = `sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
  return equalText(expected, given);
}

/** 处理 Meta Webhook 的 GET 订阅握手校验。 */
export function metaChallengeResponse(request: ChannelWebhookRequest, lineId: string, appSecret: string): ChannelWebhookResponse {
  const mode = request.query["hub.mode"];
  const token = request.query["hub.verify_token"] ?? "";
  if (mode !== "subscribe" || !equalText(token, metaVerifyToken(lineId, appSecret))) {
    return { status: 403 };
  }
  return { status: 200, headers: { "content-type": "text/plain; charset=utf-8" }, body: request.query["hub.challenge"] ?? "" };
}

/** Meta Graph API 的 appsecret_proof（以 App Secret 对令牌做 HMAC-SHA256）。 */
export function metaAppSecretProof(token: string, appSecret: string): string {
  return createHmac("sha256", appSecret).update(token).digest("hex");
}

/** 严格解析 JSON 对象请求体；不是合法 JSON 对象时返回 undefined，供 webhook 回 400。 */
export function parseWebhookObject(rawBody: string): Record<string, unknown> | undefined {
  if (!rawBody.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  return parsed as Record<string, unknown>;
}

/** 按钮或列表标题超长时截断并以「…」结尾。 */
export function clipLabel(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** 按平台单条字数上限切分正文，不丢一个字，也不切开代理对。 */
export function splitText(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const head = rest.slice(0, max);
    const preferred = [/^[\s\S]*\n/, /^[\s\S]*[。！？!?；;]/, /^[\s\S]*[，,、\s]/]
      .map((pattern) => pattern.exec(head)?.[0].length ?? 0)
      .find((len) => len > max / 3);
    const cutAt = preferred ?? (/[\ud800-\udbff]$/.test(head) ? max - 1 : max);
    chunks.push(rest.slice(0, cutAt));
    rest = rest.slice(cutAt);
  }
  if (rest) chunks.push(rest);
  return chunks;
}

/** 平台按钮无法打开链接时，把「名字：网址」附进正文。 */
export function appendLinkButtons(body: string, links: readonly ChannelButton[]): string {
  if (!links.length) return body;
  const lines = links.map((button) => `${button.label}：${button.url}`);
  const suffix = lines.join("\n");
  return body ? `${body}\n\n${suffix}` : suffix;
}

/** 把一批新去重编号并进状态列表，最多保留最近 MAX_SEEN_IDS 条。 */
export function pruneSeen(current: readonly string[] | undefined, added: readonly string[]): string[] {
  const merged = [...(current ?? []), ...added];
  return merged.length > MAX_SEEN_IDS ? merged.slice(-MAX_SEEN_IDS) : merged;
}

/** 合并最近入站记录，只保留最近活跃的 MAX_LAST_INBOUND 个聊天。 */
export function pruneLastInbound(
  current: Record<string, InboundRecord> | undefined,
  updates: Record<string, InboundRecord>,
): Record<string, InboundRecord> {
  const merged: Record<string, InboundRecord> = { ...(current ?? {}), ...updates };
  const entries = Object.entries(merged);
  if (entries.length <= MAX_LAST_INBOUND) return merged;
  entries.sort((a, b) => b[1].at - a[1].at);
  return Object.fromEntries(entries.slice(0, MAX_LAST_INBOUND));
}

/** 生成用于关联按钮来源消息的短键。 */
export function newButtonRef(): string {
  return randomBytes(4).toString("hex");
}

/** 在 state 中记录按钮短键与来源消息的映射，最多保留最近 MAX_BUTTON_REFS 条。 */
export function rememberButtonRefs(
  current: Record<string, ButtonRefEntry> | undefined,
  updates: Record<string, ButtonRefEntry>,
): Record<string, ButtonRefEntry> {
  const merged: Record<string, ButtonRefEntry> = { ...(current ?? {}) };
  for (const [key, value] of Object.entries(updates)) {
    delete merged[key];
    merged[key] = value;
  }
  const entries = Object.entries(merged);
  if (entries.length <= MAX_BUTTON_REFS) return merged;
  return Object.fromEntries(entries.slice(-MAX_BUTTON_REFS));
}

/** 把来源短键与按钮 token 装进平台回调数据；超过上限时只放短键，完整 token 记在 state 里。 */
export function encodeButtonPayload(ref: string, token: string, maxLength: number): { payload: string; inlineToken: boolean } {
  const combined = `h:${ref}:${token}`;
  if (combined.length <= maxLength) {
    return { payload: combined, inlineToken: true };
  }
  return { payload: `h:${ref}`, inlineToken: false };
}

/** 从平台回调数据还原来源消息编号和按钮 token。 */
export function decodeButtonPayload(
  payload: string,
  refs: Record<string, ButtonRefEntry> | undefined,
): { messageId?: string; token: string } {
  if (!payload.startsWith("h:")) {
    return { token: payload };
  }
  const rest = payload.slice(2);
  const sep = rest.indexOf(":");
  if (sep >= 0) {
    const ref = rest.slice(0, sep);
    const token = rest.slice(sep + 1);
    const saved = refs?.[ref];
    const messageId = typeof saved === "string" ? saved : saved?.m;
    return { ...(messageId ? { messageId } : {}), token };
  }
  const saved = refs?.[rest];
  if (saved && typeof saved === "object") {
    return { messageId: saved.m, token: saved.t };
  }
  return { token: payload };
}

/** 校验媒体下载地址是否属于允许的域名（测试环境允许匹配假服务器根源）。 */
export function isTrustedMediaUrl(rawUrl: string, root: string, matcher: (hostname: string) => boolean): boolean {
  const parsed = URL.parse(rawUrl);
  if (!parsed) return false;
  const rootUrl = URL.parse(root);
  if (rootUrl && parsed.origin === rootUrl.origin) return true;
  if (parsed.protocol !== "https:") return false;
  return matcher(parsed.hostname.toLowerCase());
}

/** 辅助操作（标已读、正在输入）失败时只记一次日志，恢复正常后重新放开，避免每条消息刷屏。 */
export function createQuietWarn() {
  let muted = false;
  return {
    ok() {
      muted = false;
    },
    warn(label: string, error: unknown) {
      if (muted) return;
      muted = true;
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`${label}：${reason}`);
    },
  };
}
