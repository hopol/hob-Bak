// HTTP 接口插件：对着假接口跑，看发出去的请求和给助手的内容。
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { apiServer, readApi, type ApiService } from "../src/plugin-api.ts";

interface Seen { method: string; url: string; headers: IncomingMessage["headers"]; body: string }
let server: Server, base = "", seen: Seen[] = [];
let answer: (request: Seen) => { status?: number; headers?: Record<string, string>; body?: unknown } = () => ({ body: {} });
beforeAll(async () => {
  server = createServer(async (request, response) => {
    let body = ""; for await (const part of request) body += part;
    const one = { method: request.method!, url: request.url!, headers: request.headers, body };
    seen.push(one);
    const { status = 200, headers = {}, body: reply } = answer(one);
    response.writeHead(status, { "content-type": "application/json", ...headers }).end(typeof reply === "string" ? reply : reply === undefined ? "" : JSON.stringify(reply));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => { server.close(); });
beforeEach(() => { seen = []; answer = () => ({ body: {} }); });

const tool = (request: object, properties: object = {}, more: object = {}) => ({ name: "t", description: "d", input: { type: "object", properties, required: (more as { required?: string[] }).required ?? [] }, request, ...(({ required: _none, ...rest }) => rest)(more as { required?: string[] }) });
const read = (tools: unknown, more: object = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "api-"));
  writeFileSync(join(dir, "api.json"), JSON.stringify({ baseUrl: "https://api.example.com/v3", tools, ...more }));
  return readApi(dir, "api.json", new Set(["URL"]));
};
async function run(one: object, args: object = {}, service: Partial<ApiService> = {}) {
  const made = apiServer("t", { ...service, definition: { ...read([one]), baseUrl: `${base}/v3/`, ...service.definition } }), client = new Client({ name: "c", version: "1" }), [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([made.connect(a), client.connect(b)]);
  const [{ text }] = (await client.callTool({ name: "t", arguments: args as Record<string, unknown> })).content as [{ text: string }];
  const { tools } = await client.listTools();
  await client.close();
  return { text, tools };
}

it("占位：整个值留原来的类型，夹在文字里换成文字，没给的不发", async () => {
  await run(tool({ method: "POST", path: "/lists/{list}/items", query: { limit: "{limit}", tags: "{tags}", id: { repeat: "{ids}" }, q: "kind:{kind}", fixed: 30 }, body: { name: "{name}", note: "by {name}", due: { date: "{due}" }, flags: ["{flag}"], count: "{limit}", on: true } },
    { list: { type: "string" }, limit: { type: "integer" }, tags: { type: "array", items: { type: "string" } }, ids: { type: "array", items: { type: "integer" } }, kind: { type: "string" }, name: { type: "string" }, due: { type: "string" }, flag: { type: "boolean" } }, { required: ["list"] }),
  { list: "a/b ?#", limit: 5, tags: ["x", "y"], ids: [1, 2], name: "牛奶" });
  expect(seen[0]).toMatchObject({ method: "POST", url: "/v3/lists/a%2Fb%20%3F%23/items?limit=5&tags=x%2Cy&id=1&id=2&fixed=30" });
  // 没给日期就整项不发：发个空的过去会清掉原来的
  expect(JSON.parse(seen[0]!.body)).toEqual({ name: "牛奶", note: "by 牛奶", count: 5, on: true });
});

it("参数改不了请求去哪：.. 和空的不发", async () => {
  const one = tool({ method: "GET", path: "/users/{id}/posts" }, { id: { type: "string" } }, { required: ["id"] });
  for (const id of ["..", "."]) expect((await run(one, { id })).text).toContain("参数 id 的值不能是");
  await run(one, { id: "../../admin" });
  expect(seen.map(({ url }) => url)).toEqual(["/v3/users/..%2F..%2Fadmin/posts"]);
});

it("密钥、用户名密码、表单", async () => {
  const one = tool({ method: "POST", path: "/x", form: { a: "{a}", b: "1" } }, { a: { type: "string" } });
  await run(one, { a: "好 的" }, { headers: { "x-key": "k" }, query: { apikey: "q" }, basic: { username: "u", password: "p" } });
  expect(seen[0]).toMatchObject({ url: "/v3/x?apikey=q", body: "a=%E5%A5%BD+%E7%9A%84&b=1", headers: { "x-key": "k", authorization: `Basic ${Buffer.from("u:p").toString("base64")}`, "content-type": "application/x-www-form-urlencoded" } });
});

it("工具说明原样给助手，参数不对不发请求", async () => {
  const { tools, text } = await run(tool({ method: "GET", path: "/x", query: { n: "{n}" } }, { n: { type: "integer", minimum: 1, description: "How many" } }, { title: "T", readOnly: true, required: ["n"] }), { n: 0 });
  expect(tools[0]).toMatchObject({ title: "T", annotations: { readOnlyHint: true }, inputSchema: { required: ["n"], properties: { n: { minimum: 1, description: "How many" } } } });
  expect(text).toContain("n");
  expect(seen).toHaveLength(0);
});

it("只取写了的字段，去掉空的；太长的从尾部去掉并说明", async () => {
  const result = { list: "data.items", fields: { id: "id", artists: "artists.*.name", first: "artists.0.name", note: "note" }, keep: { next: "paging.next" } };
  answer = () => ({ body: { data: { items: [{ id: 1, artists: [{ name: "甲" }, { name: "乙" }], note: "", extra: 1 }, { id: 0, artists: [] }] }, paging: { next: "abc" } } });
  expect(JSON.parse((await run(tool({ method: "GET", path: "/x" }, {}, { result }))).text)).toEqual({ next: "abc", items: [{ id: 1, artists: ["甲", "乙"], first: "甲" }, { id: 0 }] });
  answer = () => ({ body: { data: { items: null } } });
  expect((await run(tool({ method: "GET", path: "/x" }, {}, { result }))).text).toBe("[]");
  answer = () => ({ body: Array.from({ length: 100 }, (_, id) => ({ id, text: "长".repeat(1000) })) });
  const { text } = await run(tool({ method: "GET", path: "/x" }, {}, { result: { list: "" } })), [json, note] = text.split("\n");
  expect(Buffer.byteLength(text)).toBeLessThan(61 * 1024);
  expect(note).toContain(`最后 ${100 - JSON.parse(json!).length} 条`);
});

it("出错说清是谁、为什么；网页和太大的不给", async () => {
  const one = tool({ method: "GET", path: "/x" }), host = base.slice(7);
  answer = () => ({ status: 429, headers: { "retry-after": "30" }, body: { message: "slow down" } });
  expect((await run(one)).text).toBe(`${host} 返回 429：{"message":"slow down"}。请等 30 秒再试`);
  answer = () => ({ headers: { "content-type": "text/html" }, body: "<html>登录</html>" });
  expect((await run(one)).text).toContain("回的是网页");
  answer = () => ({ body: `"${"a".repeat(2.1 * 1024 * 1024)}"` });
  expect((await run(one)).text).toContain("超过 2 MB");
  answer = () => ({ status: 204 });
  expect((await run(one)).text).toContain("已完成");
  expect((await run(one, {}, { definition: { baseUrl: "nas:2283", tools: [one] } as never })).text).toContain("请在插件设置里检查");
});

it("转址只跟同一个来源，令牌不带去别处", async () => {
  const one = tool({ method: "GET", path: "/x" });
  answer = ({ url }) => url === "/v3/x" ? { status: 302, headers: { location: "/v3/y" } } : { body: { ok: 1 } };
  expect((await run(one)).text).toBe('{"ok":1}');
  answer = () => ({ status: 302, headers: { location: "https://elsewhere.example/x" } });
  expect((await run(one, {}, { token: async () => "tok" })).text).toContain("https://elsewhere.example");
  answer = () => ({ status: 302, headers: { location: "/v3/y" } });
  seen = [];
  expect((await run(tool({ method: "POST", path: "/x" }))).text).toContain("没有跟过去");
  expect(seen).toHaveLength(1);
});

it("令牌被拒就换一次；回复里带出来的令牌抹掉", async () => {
  const asked: (string | undefined)[] = [], token = async (refused?: string) => { asked.push(refused); return refused ? "new" : "old"; };
  answer = ({ headers }) => headers.authorization === "Token new" ? { body: { ok: 1 } } : { status: 401 };
  expect((await run(tool({ method: "GET", path: "/x" }), {}, { token, tokenType: "Token" })).text).toBe('{"ok":1}');
  expect(asked).toEqual([undefined, "old"]);
  answer = () => ({ status: 403, body: { bad: "new-secret-token" } });
  expect((await run(tool({ method: "GET", path: "/x" }), {}, { token: async () => "new-secret-token" })).text).toContain("***");
});

it("api.json 写错了，装的时候就说清是哪个工具哪一项", () => {
  const ok = tool({ method: "GET", path: "/x" });
  const cases: [string, unknown, object?][] = [
    ["tools", []], ["重复", [ok, ok]], ["request.method", [tool({ method: "HEAD", path: "/x" })]], ["request.path", [tool({ method: "GET", path: "/x?a=1" })]],
    ["input.required", [tool({ method: "GET", path: "/{id}" }, { id: { type: "string" } })]], ["没有在 input.properties", [tool({ method: "GET", path: "/x", query: { a: "{b}" } })]],
    ["只能写一个", [tool({ method: "POST", path: "/x", body: {}, form: {} })]], ["GET 不能带", [tool({ method: "GET", path: "/x", body: {} })]],
    ["不认识 fileds", [tool({ method: "GET", path: "/x" }, {}, { result: { fileds: {} } })]], ["https", [ok], { baseUrl: "http://api.example.com" }], ["NOPE", [ok], { baseUrl: "${user_config.NOPE}" }],
    ["只有 baseUrl", [ok], { headers: { "x-key": "${user_config.URL}" } }],
  ];
  for (const [why, tools, more] of cases) expect(() => read(tools, more), why).toThrow(why);
  expect(read([ok], { baseUrl: "${user_config.URL}/api" }).tools).toHaveLength(1);
  expect(() => readApi("/tmp", "../api.json")).toThrow("相对路径");
});
