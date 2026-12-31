// 检查一个 HTTP 接口插件（mcp.json 里写了 api 的），或者真的调一个工具看结果。
// node --import tsx scripts/try-api-plugin.ts <插件目录> [工具名 '<参数 JSON>'] [--set 配置项=值]… [--token 令牌] [--base 换成别的地址] [--service 服务名]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { apiServer, readApi } from "../server/src/plugin-api.ts";

const { values, positionals: [dir, tool, input = "{}"] } = parseArgs({ allowPositionals: true, options: { set: { type: "string", multiple: true, default: [] }, token: { type: "string" }, base: { type: "string" }, service: { type: "string" } } });
if (!dir) throw new Error("要写插件目录");
const read = (file: string) => JSON.parse(readFileSync(join(dir, file), "utf8"));
const manifest = read("plugin.json"), config = manifest.userConfig ?? {}, set = new Map(values.set.map((one) => [one.slice(0, one.indexOf("=")), one.slice(one.indexOf("=") + 1)]));
for (const key of set.keys()) if (!config[key]) throw new Error(`userConfig 里没有 ${key}`);
const services = Object.entries(read("mcp.json").mcpServers as Record<string, any>).filter(([name, one]) => one.api && (!values.service || name === values.service));
if (!services.length) throw new Error("mcp.json 里没有写了 api 的服务");

for (const [name, raw] of services) {
  const definition = readApi(dir, raw.api, new Set(Object.keys(config))), used = JSON.stringify([raw, definition.baseUrl]).matchAll(/\$\{user_config\.(\w+)\}/g);
  for (const [, key] of used) if (!config[key!]) throw new Error(`mcp.json 用到的 ${key} 没有在 userConfig 里声明`);
  const filled = JSON.parse(JSON.stringify(raw).replace(/\$\{user_config\.(\w+)\}/g, (_, key) => JSON.stringify(String(set.get(key) ?? config[key].default ?? "")).slice(1, -1)));
  const baseUrl = values.base ?? definition.baseUrl.replace(/\$\{user_config\.(\w+)\}/g, (_, key) => set.get(key) ?? "");
  const server = apiServer(name, { definition: { ...definition, baseUrl }, headers: filled.headers, query: filled.query, basic: filled.basic, tokenType: filled.oauth?.tokenType, ...(values.token ? { token: async () => values.token! } : {}) });
  const client = new Client({ name: "try", version: "1" }), [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  if (!tool) for (const one of definition.tools) console.log(`${name} · ${one.name}${one.readOnly ? "" : one.destructive ? "（会删东西）" : "（会改东西）"}  ${one.request.method} ${one.request.path}`);
  else if (definition.tools.some((one) => one.name === tool)) {
    const result = await client.callTool({ name: tool, arguments: JSON.parse(input) });
    console.log((result.content as { text: string }[]).map(({ text }) => text).join("\n"));
    if (result.isError) process.exitCode = 1;
  } else if (services.length === 1) throw new Error(`没有工具 ${tool}`);
  await client.close();
}
