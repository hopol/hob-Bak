// HTTP 接口插件：插件里只有一份 api.json，写着有哪些工具、每个工具发什么请求、从回复里取哪些字段。
// 没有第三方程序，所以在 Hob 进程里直接发，不开沙箱。格式的说明在 docs/architecture.md 和技能「写插件」。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import type { PipeTransport } from "@earendil-works/pi-mcp";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { inProcessTransport } from "./mcp-in-process.ts";
import { stripEmptyOptionalArgs } from "./tool-args.ts";

type Json = Record<string, unknown>;
interface ApiTool {
  name: string; title?: string; description: string; readOnly?: boolean; destructive?: boolean; input?: Json;
  request: { method: string; path: string; query?: Json; headers?: Json; body?: unknown; form?: Json };
  result?: { list?: string; fields?: Record<string, string>; keep?: Record<string, string> };
}
export interface ApiDefinition { baseUrl: string; headers?: Record<string, string>; tools: ApiTool[] }
/** 连一个服务要用的：api.json，加上 mcp.json 里这一项已经填好配置的部分 */
export interface ApiService {
  definition: ApiDefinition;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  basic?: { username: string; password: string };
  /** 要登录授权的：拿现在能用的令牌；refused 是被服务拒了的那个，换一个新的 */
  token?: (refused?: string) => Promise<string>;
  tokenType?: string;
}

const MAX_BODY = 2 * 1024 * 1024, MAX_TEXT = 60 * 1024, TIMEOUT = 30_000, MAX_REDIRECTS = 3;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const PLACEHOLDER = /\{([A-Za-z_]\w*)\}/g, WHOLE = /^\{([A-Za-z_]\w*)\}$/, CONFIG = /\$\{user_config\.(\w+)\}/g;
const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const names = (text: string) => [...text.matchAll(PLACEHOLDER)].map(([, name]) => name!);

// ---------- 检查 ----------

function check(raw: unknown, file: string, configKeys?: ReadonlySet<string>): ApiDefinition {
  const bad = (where: string, why: string): never => { throw new Error(`${file} 的 ${where} ${why}`); };
  const only = (value: unknown, where: string, keys: string[]): Json => {
    if (!isObject(value)) return bad(where, "必须是对象");
    const extra = Object.keys(value).find((key) => !keys.includes(key));
    return extra ? bad(where, `不认识 ${extra}，能写的是 ${keys.join("、")}`) : value;
  };
  const texts = (value: unknown, where: string): void => {
    if (value !== undefined && (!isObject(value) || !Object.values(value).every((item) => typeof item === "string"))) bad(where, "必须是对象，每一项的值都是文字");
  };
  const top = only(raw, "最外层", ["$schema", "baseUrl", "headers", "tools"]);
  if (typeof top.baseUrl !== "string") bad("baseUrl", "必须是网址");
  const configured = [...(top.baseUrl as string).matchAll(CONFIG)].map(([, key]) => key!);
  const unknown = configKeys && configured.find((key) => !configKeys.has(key));
  if (unknown) bad("baseUrl", `用到的配置项 ${unknown} 没有在 userConfig 里声明`);
  const sample = (top.baseUrl as string).replace(/^\$\{user_config\.\w+\}/, "https://example.com").replace(CONFIG, "x");
  if (!URL.canParse(sample) || new URL(sample).search || new URL(sample).hash) bad("baseUrl", "必须是网址，不带 ? 和 #");
  if (new URL(sample).protocol !== "https:") bad("baseUrl", "必须以 https:// 开头，或者整个地址由用户在配置里填");
  texts(top.headers, "headers");
  if (!Array.isArray(top.tools) || !top.tools.length) bad("tools", "至少要有一个工具");
  const seen = new Set<string>();
  for (const [index, item] of (top.tools as unknown[]).entries()) {
    const at = `tools[${index}]`, tool = only(item, at, ["name", "title", "description", "readOnly", "destructive", "input", "request", "result"]);
    if (typeof tool.name !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(tool.name)) bad(`${at}.name`, "必须是小写字母开头，只有小写字母、数字和下划线");
    if (seen.has(tool.name as string)) bad(`${at}.name`, `${tool.name as string} 重复了`);
    seen.add(tool.name as string);
    const where = `工具 ${tool.name as string}`;
    if (typeof tool.description !== "string" || !tool.description.trim()) bad(where, "缺少 description");
    if (tool.title !== undefined && typeof tool.title !== "string") bad(`${where} 的 title`, "必须是文字");
    for (const key of ["readOnly", "destructive"]) if (tool[key] !== undefined && typeof tool[key] !== "boolean") bad(`${where} 的 ${key}`, "必须是 true 或 false");
    const input = tool.input ?? {}, properties = isObject(input) ? input.properties ?? {} : undefined;
    if (!isObject(input) || (input.type !== undefined && input.type !== "object") || !isObject(properties) || !Object.values(properties).every(isObject)) return bad(`${where} 的 input`, "必须是 type 为 object 的 JSON Schema，properties 里每一项是对象");
    const required = input.required ?? [];
    if (!Array.isArray(required) || !required.every((key) => typeof key === "string" && Object.hasOwn(properties, key))) return bad(`${where} 的 input.required`, "只能写 properties 里有的参数");
    const request = only(tool.request, `${where} 的 request`, ["method", "path", "query", "headers", "body", "form"]);
    if (!METHODS.includes(request.method as string)) bad(`${where} 的 request.method`, `必须是 ${METHODS.join("、")} 之一`);
    if (typeof request.path !== "string" || !/^\/[^?#\\\s]*$/.test(request.path) || request.path.split("/").some((part) => part === "." || part === "..")) return bad(`${where} 的 request.path`, "必须以 / 开头，不带 ?、#、空格和 ..，问号后面的写到 query 里");
    const optional = names(request.path).find((key) => !required.includes(key));
    if (optional) bad(`${where} 的 request.path`, `用到的参数 ${optional} 要写进 input.required`);
    for (const key of ["query", "headers", "form"]) if (request[key] !== undefined && !isObject(request[key])) bad(`${where} 的 request.${key}`, "必须是对象");
    if (request.body !== undefined && request.form !== undefined) bad(`${where} 的 request`, "body 和 form 只能写一个");
    if (request.method === "GET" && (request.body !== undefined || request.form !== undefined)) bad(`${where} 的 request`, "GET 不能带 body 或 form");
    const undeclared = names(JSON.stringify([request.query, request.headers, request.body, request.form])).find((key) => !Object.hasOwn(properties, key));
    if (undeclared) bad(`${where} 的 request`, `用到的参数 ${undeclared} 没有在 input.properties 里声明`);
    const result = tool.result === undefined ? undefined : only(tool.result, `${where} 的 result`, ["list", "fields", "keep"]);
    if (result?.list !== undefined && typeof result.list !== "string") bad(`${where} 的 result.list`, "必须是用点分开的路径");
    texts(result?.fields, `${where} 的 result.fields`);
    texts(result?.keep, `${where} 的 result.keep`);
    if (result?.keep !== undefined && result.list === undefined) bad(`${where} 的 result.keep`, "只在写了 list 时有用；没有 list 的都写进 fields");
  }
  const { baseUrl: _none, ...rest } = top;
  if (JSON.stringify(rest).includes("${user_config.")) bad("内容", "只有 baseUrl 能用 ${user_config.X}；密钥写在 mcp.json 这个服务的 headers、query 或 basic 里");
  return raw as ApiDefinition;
}

/** 读插件里的 api.json，写错了说清是哪个工具的哪一项。装插件时就读一遍。 */
export function readApi(pluginDir: string, path: string, configKeys?: ReadonlySet<string>): ApiDefinition {
  if (!path || /^\/|\\|(^|\/)\.{0,2}(\/|$)/.test(path)) throw new Error(`api 必须是插件里的相对路径，现在是 ${path || "空的"}`);
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(join(pluginDir, path), "utf8")); }
  catch (error) { throw new Error(`读不出 ${path}：${(error as Error).message}`); }
  return check(raw, path, configKeys);
}

// ---------- 发请求 ----------

const asText = (value: unknown): string => Array.isArray(value) ? value.map(asText).join(",") : isObject(value) ? JSON.stringify(value) : String(value);

/** 把占位换成参数。用到的参数没给，这一项就不要；里面的项全没了的对象、数组也不要，免得把空的发过去清掉原来的内容 */
function fill(value: unknown, args: Json): unknown {
  if (typeof value === "string") {
    const whole = WHOLE.exec(value);
    if (whole) return args[whole[1]!];
    return names(value).some((name) => args[name] === undefined) ? undefined : value.replace(PLACEHOLDER, (_, name: string) => asText(args[name]));
  }
  if (Array.isArray(value)) {
    const out = value.map((item) => fill(item, args)).filter((item) => item !== undefined);
    return value.length && !out.length ? undefined : out;
  }
  if (!isObject(value)) return value;
  const out = Object.entries(value).map(([key, item]) => [key, fill(item, args)] as const).filter(([, item]) => item !== undefined);
  return Object.keys(value).length && !out.length ? undefined : Object.fromEntries(out);
}

function addPairs(into: URLSearchParams, from: Json | undefined, args: Json): void {
  for (const [key, value] of Object.entries(from ?? {})) {
    const repeat = isObject(value) && typeof value.repeat === "string" ? fill(value.repeat, args) : undefined;
    if (isObject(value) && "repeat" in value) { for (const item of repeat === undefined ? [] : [repeat].flat()) into.append(key, asText(item)); continue; }
    const filled = fill(value, args);
    if (filled !== undefined) into.append(key, asText(filled));
  }
}

function address(baseUrl: string, tool: ApiTool, args: Json): URL {
  if (!URL.canParse(baseUrl)) throw new Error("服务地址不是有效的网址，请在插件设置里检查，要以 http:// 或 https:// 开头");
  const base = new URL(baseUrl);
  if (base.protocol !== "https:" && base.protocol !== "http:") throw new Error("服务地址要以 http:// 或 https:// 开头，请在插件设置里检查");
  const root = `${base.origin}${base.pathname.replace(/\/+$/, "")}`;
  const path = tool.request.path.replace(PLACEHOLDER, (_, name: string) => {
    const value = asText(args[name]);
    // 编码管不住这几个：地址会往上走一层，或者少一段变成别的接口
    if (!value || value === "." || value === "..") throw new Error(`参数 ${name} 的值不能是${value ? ` ${value}` : "空的"}`);
    return encodeURIComponent(value);
  });
  return new URL(root + path);
}

async function readBody(response: Response): Promise<string> {
  const reader = response.body?.getReader(), parts: Uint8Array[] = [];
  for (let size = 0; reader;) {
    const { value, done } = await reader.read();
    if (done) break;
    if ((size += value.length) > MAX_BODY) { await reader.cancel().catch(() => undefined); throw new Error("对方回的内容超过 2 MB，没有读完。请缩小范围，例如少取几条"); }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

async function call(service: ApiService, tool: ApiTool, args: Json, stop: AbortSignal): Promise<string> {
  const { definition, basic, tokenType = "Bearer" } = service, { request } = tool;
  const url = address(definition.baseUrl, tool, args);
  addPairs(url.searchParams, service.query, {});
  addPairs(url.searchParams, request.query, args);
  const headers = new Headers({ accept: "application/json", "user-agent": "Hob (https://hob-bot.com)", ...definition.headers, ...service.headers });
  for (const [key, value] of Object.entries(request.headers ?? {})) { const filled = fill(value, args); if (filled !== undefined) headers.set(key, asText(filled)); }
  if (basic) headers.set("authorization", `Basic ${Buffer.from(`${basic.username}:${basic.password}`).toString("base64")}`);
  let body: string | undefined;
  if (request.body !== undefined) { body = JSON.stringify(fill(request.body, args) ?? {}); if (!headers.has("content-type")) headers.set("content-type", "application/json"); }
  else if (request.form) { const form = new URLSearchParams(); addPairs(form, request.form, args); body = form.toString(); headers.set("content-type", "application/x-www-form-urlencoded"); }

  const signal = AbortSignal.any([stop, AbortSignal.timeout(TIMEOUT)]);
  let token = await service.token?.();
  const send = async (): Promise<Response> => {
    if (token) headers.set("authorization", `${tokenType} ${token}`);
    for (let to = url, hops = 0; ; hops += 1) {
      const response = await fetch(to, { method: request.method, headers, body, signal, redirect: "manual" }).catch((error: Error & { cause?: Error }) => {
        if (stop.aborted) throw new Error("已取消");
        throw new Error(error.name === "TimeoutError" ? `${to.host} 超过 30 秒没有回应` : `连不上 ${to.host}：${error.cause?.message || error.message}`);
      });
      const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!next || !URL.canParse(next, to.href)) return response;
      const target = new URL(next, to);
      await response.body?.cancel().catch(() => undefined);
      // 令牌和内容只给原来的地址；301、302 会把别的方法改成 GET，发出去就不是原来那件事了
      if (target.origin !== to.origin) throw new Error(`${to.host} 让转到 ${target.origin}，没有跟过去。地址是用户填的话，请改成这个`);
      if (hops >= MAX_REDIRECTS || (request.method !== "GET" && response.status !== 307 && response.status !== 308)) throw new Error(`${to.host} 让转到 ${target.pathname}，没有跟过去`);
      to = target;
    }
  };
  let response = await send();
  if (response.status === 401 && token && service.token) {
    await response.body?.cancel().catch(() => undefined);
    token = await service.token(token);
    response = await send();
  }
  const text = await readBody(response).catch((error: Error) => { throw error.name === "TimeoutError" ? new Error(`${url.host} 超过 30 秒没有回完`) : error; });
  const page = /^\s*<(?:!doctype|html)/i.test(text) || /text\/html/i.test(response.headers.get("content-type") ?? "");
  if (!response.ok) {
    const wait = response.headers.get("retry-after"), said = page ? "" : text.replace(/\s+/g, " ").trim().slice(0, 500);
    throw new Error(`${url.host} 返回 ${response.status}${said ? `：${token ? said.replaceAll(token, "***") : said}` : response.statusText ? ` ${response.statusText}` : ""}${response.status === 429 && wait ? `。请等 ${/^\d+$/.test(wait) ? `${wait} 秒` : `到 ${wait}`}再试` : ""}`);
  }
  if (page) throw new Error(`${url.host} 回的是网页，不是接口数据。地址是用户填的话，请检查是不是填对了`);
  if (!text.trim()) return "已完成，对方没有返回内容。";
  let data: unknown;
  try { data = JSON.parse(text); } catch { return clip(text); }
  return show(data, tool.result);
}

// ---------- 从回复里取 ----------

/** 用点分开的路径；* 取数组的每一项，数字取第几个，空串是它自己 */
function pick(value: unknown, path: string): unknown {
  if (!path) return value;
  const at = path.indexOf("."), key = at < 0 ? path : path.slice(0, at), rest = at < 0 ? "" : path.slice(at + 1);
  if (key === "*") return Array.isArray(value) ? value.flatMap((item) => pick(item, rest) ?? []) : undefined;
  if (Array.isArray(value)) return /^\d+$/.test(key) ? pick(value[Number(key)], rest) : undefined;
  return isObject(value) && Object.hasOwn(value, key) ? pick(value[key], rest) : undefined;
}
const pickAll = (value: unknown, fields: Record<string, string>): Json => Object.fromEntries(Object.entries(fields).map(([name, path]) => [name, pick(value, path)]));

function withoutEmpty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutEmpty).filter((item) => item !== undefined);
  if (!isObject(value)) return value ?? undefined;
  const out = Object.entries(value).map(([key, item]) => [key, withoutEmpty(item)] as const).filter(([, item]) => item !== undefined && item !== "" && !(typeof item === "object" && !Object.keys(item as object).length));
  return Object.fromEntries(out);
}

const size = (text: string) => Buffer.byteLength(text);
const clip = (text: string) => size(text) <= MAX_TEXT ? text : `${Buffer.from(text).subarray(0, MAX_TEXT).toString("utf8").replace(/\uFFFD$/, "")}\n（太长，后面的没有给出）`;

function show(data: unknown, result: ApiTool["result"]): string {
  if (result?.list === undefined) return clip(JSON.stringify(withoutEmpty(result?.fields ? pickAll(data, result.fields) : data) ?? null));
  const found = pick(data, result.list), all = (Array.isArray(found) ? found : found === undefined || found === null ? [] : [found])
    .map((item) => JSON.stringify(withoutEmpty(result.fields ? pickAll(item, result.fields) : item) ?? null));
  const keep = result.keep ? JSON.stringify(withoutEmpty(pickAll(data, result.keep))) : "{}";
  let kept = 0;
  for (let used = size(keep) + 20; kept < all.length && (used += size(all[kept]!) + 1) <= MAX_TEXT;) kept += 1;
  const items = `[${all.slice(0, kept).join(",")}]`, text = keep === "{}" ? items : `${keep.slice(0, -1)},"items":${items}}`;
  return kept === all.length ? text : `${text}\n（太长，这一次的最后 ${all.length - kept} 条没有给出，请缩小范围或少取几条）`;
}

// ---------- 接到插件宿主上 ----------

export function apiServer(name: string, service: ApiService): Server {
  const server = new Server({ name, version: "1.0" }, { capabilities: { tools: {} } });
  const { tools } = service.definition, schemaOf = (tool: ApiTool) => ({ properties: {}, ...tool.input, type: "object" as const });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name, description: tool.description, inputSchema: schemaOf(tool), ...(tool.title ? { title: tool.title } : {}),
      annotations: { ...(tool.title ? { title: tool.title } : {}), readOnlyHint: tool.readOnly ?? false, ...(tool.readOnly ? {} : { destructiveHint: tool.destructive ?? false }) },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const tool = tools.find((item) => item.name === params.name);
    try {
      if (!tool) throw new Error(`没有工具 ${params.name}`);
      const parameters = schemaOf(tool);
      const args = validateToolArguments({ name: tool.name, description: tool.description, parameters } as never, { type: "toolCall", id: "api", name: tool.name, arguments: stripEmptyOptionalArgs(params.arguments ?? {}, parameters) } as never) as Json;
      return { content: [{ type: "text", text: await call(service, tool, args, signal) }] };
    } catch (error) {
      return { content: [{ type: "text", text: (error as Error).message }], isError: true };
    }
  });
  return server;
}

export const createApiTransport = (name: string, service: ApiService): PipeTransport => inProcessTransport(() => apiServer(name, service));
