// 接一个模型服务：只要地址和 Key。协议、路径、有哪些模型、各有什么能力，都自己试出来，接好就能用。
import type { ProviderConnect, ProviderConnected, ProviderModelSetting } from "../../shared/types.ts";
import { DiscoverError, isListableProviderApi } from "./providers.ts";
import { normalizedTargetOf, validateProviderBaseUrl } from "./oauth-policy.ts";
import { SettingsActionError, updateProviderSetting, type SettingsAreaContext } from "./settings-areas.ts";

/** Key 开头看得出是哪一家的。看不出的不拿去挨家试，免得把 Key 发给不相干的服务。 */
const KEY_OWNERS: [RegExp, string][] = [
  [/^sk-ant-/, "anthropic"], [/^sk-or-/, "openrouter"], [/^sk-(?:proj|svcacct|admin)-/, "openai"], [/^AIza/, "google"],
  [/^gsk_/, "groq"], [/^xai-/, "xai"], [/^hf_/, "huggingface"], [/^nvapi-/, "nvidia"],
];
/** 模型列表不用 Key 也能看的几家：列得出来不说明 Key 对，要真发一次请求。 */
const OPEN_LISTS = new Set(["openrouter", "huggingface", "nvidia", "vercel-ai-gateway", "opencode", "opencode-go"]);
/** 不是拿来对话的模型 */
const NOT_CHAT = /embed|rerank|(?:^|[-/])bge-|tts|whisper|asr\b|speech|voice|audio|realtime|transcri|image|dall-e|imagen|flux|midjourney|stable-diffusion|sora|(?:^|[-/])veo|video|kling|moderation|ocr\b/i;
const URL_IN = /https?:\/\/[^\s"'`，。；,;<>|（）()]+/i;
const HOST_IN = /^(?:localhost|[\w-]+(?:\.[\w-]+)+)(?::\d+)?(?:\/\S*)?$/i;

/** 贴什么都认：地址和 Key 贴在一起、贴反了、带着引号或变量名，都挑得出来。 */
export function readConnection(baseUrl: string, apiKey: string): { baseUrl: string; apiKey: string } {
  const words = (text: string) => text.replace(new RegExp(URL_IN, "gi"), " ").split(/[\s"'`，,；;]+/).map((word) => word.replace(/^[A-Za-z_]\w*[=:](?=.)/, "")).filter((word) => /^[\x21-\x7e]{6,}$/.test(word) && !/^(?:[A-Z][A-Z\d_]*=|Bearer|export)$/.test(word));
  const longest = (list: string[]) => [...list].sort((a, b) => b.length - a.length)[0] ?? "";
  const bare = baseUrl.trim(), left = words(baseUrl), right = words(apiKey);
  let url = (URL_IN.exec(baseUrl) ?? URL_IN.exec(apiKey))?.[0] ?? "";
  const host = !url && HOST_IN.test(bare);
  if (host) url = `${/^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(bare) ? "http" : "https"}://${bare}`;
  const key = longest(right) || (host ? "" : longest(left)) || apiKey.trim();
  return { baseUrl: url || bare, apiKey: key };
}

/** 文档里抄来的常常是整条请求地址，去掉末尾的那一段。 */
const trimEndpoint = (url: string) => url.replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/\/(?:chat\/completions|completions|messages|responses|embeddings|models)$/i, "").replace(/\/+$/, "");
const withoutVersion = (url: string) => url.replace(/\/v1(?:beta)?$/i, "");

/** 从地址起个名字：api.example.com → Example。 */
export function nameFor(url: string): string {
  const { hostname, port } = new URL(url);
  if (/^[\d.]+$/.test(hostname) || !hostname.includes(".")) return port ? `${hostname}:${port}` : hostname;
  const parts = hostname.split(".").slice(0, -1);
  if (parts.length > 1 && /^(?:com|net|org|co|gov|edu|ac)$/i.test(parts.at(-1)!)) parts.pop();
  const word = parts.at(-1)!;
  return word[0]!.toUpperCase() + word.slice(1);
}

export async function connectProvider(ctx: SettingsAreaContext, input: ProviderConnect): Promise<ProviderConnected> {
  const { providers, settings } = ctx.runtime;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const given = readConnection(text(input.baseUrl), text(input.apiKey)), { apiKey } = given;
  const manual = Array.isArray(input.models) ? input.models.map((id) => text(id).trim()).filter(Boolean) : [];
  const builtins = await providers.builtinEndpoints();
  const before = settings.settings.models;
  const done = async (id: string, body: unknown, only?: string[]): Promise<ProviderConnected> => {
    const view = await updateProviderSetting(ctx, id, body, only ? { only } : {});
    const now = view.settings.settings.models, had = new Set(before.roster.map((entry) => entry.ref));
    const chosen = now.conversation.ref !== before.conversation.ref ? view.models[id]?.find((model) => model.ref === now.conversation.ref)?.name : undefined;
    const saved = view.providers.find((provider) => provider.id === id);
    return {
      view, id, name: (saved?.kind === "custom" ? saved.name : builtins.find((one) => one.id === id)?.name) ?? id,
      added: now.roster.filter((entry) => !had.has(entry.ref)).length, ...(chosen ? { conversation: chosen } : {}),
    };
  };

  let baseUrl = given.baseUrl && trimEndpoint(given.baseUrl);
  if (baseUrl) baseUrl = validateProviderBaseUrl(baseUrl).baseUrl;
  const target = baseUrl && withoutVersion(normalizedTargetOf(baseUrl).replace(/\/$/, ""));
  const owners = baseUrl
    ? builtins.filter((one) => one.endpoints.some((end) => end.baseUrl && withoutVersion(normalizedTargetOf(end.baseUrl).replace(/\/$/, "")) === target))
    : builtins.filter((one) => one.id === (text(input.id).trim() || KEY_OWNERS.find(([shape]) => shape.test(apiKey))?.[1]));
  const builtin = owners.length === 1 ? owners[0] : undefined;
  if (!baseUrl && !builtin) throw new SettingsActionError("无法判断这个 Key 属于哪家服务商，请选择服务商，或填写服务地址。", 400, "needs_provider");

  // 内置的：模型和能力都现成，只确认 Key 能用
  if (builtin) {
    if (!apiKey) throw new SettingsActionError("请填写 API Key。", 400, "auth");
    const end = builtin.endpoints[0];
    let only: string[] | undefined;
    if (builtin.endpoints.length === 1 && end && isListableProviderApi(end.api) && !OPEN_LISTS.has(builtin.id)) {
      try { only = (await providers.discover({ api: end.api, baseUrl: end.baseUrl, apiKey })).models.map((model) => model.id); }
      catch (error) { if (!(error instanceof DiscoverError) || error.reason !== "nolist") throw refused(error); }
    }
    if (!only) await providers.testConnection({ kind: "builtin", id: builtin.id, apiKey });
    return done(builtin.id, { kind: "builtin", key: apiKey }, only);
  }

  // 自己填地址的：OpenAI 兼容最常见，先试；再试 Anthropic 和 Google。地址里写明了是哪种的先试哪种
  const root = withoutVersion(baseUrl), openai = [baseUrl, ...(/\/v\d+(?:beta)?$/i.test(baseUrl) ? [] : [`${baseUrl}/v1`])].map((url) => ({ api: "openai-completions", baseUrl: url }));
  const anthropic = { api: "anthropic-messages", baseUrl: root };
  const tries = /v1beta$|googleapis/i.test(baseUrl) ? [{ api: "google-generative-ai", baseUrl }] : /anthropic|claude/i.test(baseUrl) ? [anthropic, ...openai] : [...openai, anthropic];
  const saved = settings.settings.providers.filter((provider) => provider.kind === "custom");
  let found: { api: string; baseUrl: string; models: { id: string; name?: string }[] } | undefined, problem: DiscoverError | undefined;
  if (manual.length) found = { ...(openai.at(-1)!), ...(tries[0] === openai[0] ? {} : tries[0]), models: manual.map((id) => ({ id })) };
  else for (const one of tries) {
    try { found = { ...one, models: (await providers.discover({ ...one, apiKey })).models }; break; }
    catch (error) {
      if (!(error instanceof DiscoverError)) throw error;
      if (problem?.reason !== "auth") problem = error;
      if (error.reason === "network") break;
    }
  }
  if (!found) throw problem?.reason === "nolist" ? new SettingsActionError("已连接到该地址，但它没有提供模型列表，请填写要使用的模型 ID。", 400, "needs_models") : refused(problem);

  const facts = await Promise.all(found.models.map((model) => ctx.runtime.providers.factsOf(model.id)));
  const chat = found.models.filter((model, i) => (facts[i] ? facts[i].chat : !NOT_CHAT.test(model.id)));
  const models: ProviderModelSetting[] = chat.length ? chat : found.models;
  const same = saved.find((provider) => provider.api === found.api && normalizedTargetOf(provider.baseUrl) === normalizedTargetOf(found.baseUrl));
  const name = same?.name ?? nameFor(found.baseUrl), slug = name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|-+$/g, "") || "custom";
  const taken = new Set([...settings.settings.providers, ...builtins].map((provider) => provider.id));
  let id = same?.id ?? slug;
  if (!same) for (let n = 2; taken.has(id); n += 1) id = `${slug}-${n}`;
  const kept = same?.models ?? [], have = new Set(kept.map((model) => model.id));
  const custom = { kind: "custom", name, api: found.api, baseUrl: found.baseUrl, models: [...kept, ...models.filter((model) => !have.has(model.id))], ...(same?.extra ? { extra: same.extra } : {}), ...(apiKey ? { key: apiKey } : {}) };
  // 手填的没有列表可对，真发一次请求看看通不通
  if (manual.length) await providers.probeIsolatedCustomCandidate({ provider: { ...custom, kind: "custom", id }, modelId: manual[0]!, ...(apiKey ? { apiKey } : {}) });
  return done(id, custom);
}

/** 写给填表的人看的一句话；code 告诉界面把提示放在哪一格下面。 */
function refused(error: unknown): SettingsActionError {
  const reason = error instanceof DiscoverError ? error.reason : undefined;
  if (reason === "auth") return new SettingsActionError("API Key 无效，请检查后重新填写。", 400, "auth");
  return new SettingsActionError(error instanceof Error ? error.message : String(error), 400, reason);
}
