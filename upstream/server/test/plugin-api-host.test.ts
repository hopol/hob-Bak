import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sharePluginClients, saveSignInApp, signInApps } from "../src/plugin-clients.ts";
import { pluginConfig } from "../src/plugin-config.ts";
import { PluginHost } from "../src/plugin-host.ts";
import { completePluginOAuth, disconnectPluginOAuth, startPluginOAuth } from "../src/plugin-oauth.ts";
import { readFileSync, rmSync } from "./stored-files.ts";

const CALLBACK = "https://hob.example/api/plugins/oauth/callback";
let root: string, owner: string, home: string, host: PluginHost;
/** 假的跑步服务：换令牌、撤销、列出跑步 */
let valid = "", refreshable = true, down = false;
const requests: { url: string; auth: string | null; body: string }[] = [];

const manifest = {
  name: "runs", displayName: "Runs", version: "1.0.0", description: "Runs",
  userConfig: { RUNS_ID: { type: "string", title: "Client ID", description: "From the developer page", required: true }, RUNS_SECRET: { type: "string", title: "Client secret", required: true, sensitive: true } },
  extensions: { "com.hob.plugins": { client: { id: "runs", clientId: "RUNS_ID", clientSecret: "RUNS_SECRET" } } },
};
const mcp = { mcpServers: { runs: {
  api: "api.json", headers: { "x-client": "${user_config.RUNS_ID}" },
  oauth: { authorizationUrl: "https://runs.example/oauth", tokenUrl: "https://runs.example/token", revokeUrl: "https://runs.example/revoke", clientId: "${user_config.RUNS_ID}", clientSecret: "${user_config.RUNS_SECRET}", scope: "read", tokenAuth: "post", pkce: false, authorizationParams: { access_type: "offline" } },
} } };
const api = { baseUrl: "https://runs.example/v1", tools: [{ name: "list_runs", description: "List runs", readOnly: true, input: { type: "object", properties: { page: { type: "integer" } } }, request: { method: "GET", path: "/runs", query: { page: "{page}" } }, result: { list: "", fields: { id: "id" } } }] };

const write = (dir: string, files: Record<string, unknown>) => { mkdirSync(dir, { recursive: true }); for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(value)); return dir; };
const secrets = (at: string) => { try { return readFileSync(join(at, "system/secrets.json"), "utf8"); } catch { return ""; } };
const state = () => host.states("runs")[0]!;
const target = () => host.oauthTarget("runs", "runs");
const signIn = async () => {
  const url = new URL((await startPluginOAuth(target(), CALLBACK)).authorizationUrl!);
  const during = secrets(home);
  await completePluginOAuth(url.searchParams.get("state")!, "code", home, (id, service) => host.oauthTarget(id, service), "https://runs.example");
  await host.reload("runs");
  return { url, during };
};
const run = async () => { const result = await host.call("runs", "runs", "list_runs", { page: 2 }); return (result.content[0] as { text: string }).text; };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hob-api-host-")); owner = join(root, "owner"); home = join(root, "user");
  for (const at of [owner, home]) mkdirSync(join(at, "system"), { recursive: true });
  valid = ""; refreshable = true; down = false; requests.length = 0;
  let issued = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), auth = new Headers(init?.headers).get("authorization"), body = init?.body ? String(init.body) : "";
    requests.push({ url, auth, body });
    if (url === "https://runs.example/token") {
      if (down) throw new TypeError("fetch failed");
      if (body.includes("grant_type=refresh_token") && !refreshable) return Response.json({ error: "invalid_grant" }, { status: 400 });
      valid = `access-${++issued}`;
      return Response.json({ access_token: valid, refresh_token: `refresh-${issued}`, token_type: "bearer", expires_in: 3600 });
    }
    if (url === "https://runs.example/revoke") return new Response(null, { status: 200 });
    return auth === `Bearer ${valid}` ? Response.json([{ id: 7, name: "Morning" }]) : Response.json({ message: "expired" }, { status: 401 });
  });
  host = new PluginHost(home);
});
afterEach(async () => { await host.close(); sharePluginClients(undefined); vi.unstubAllGlobals(); rmSync(root, { recursive: true, force: true }); });

it("signs in to a service without MCP metadata, refreshes once for parallel calls, and tells apart a dead grant from an outage", async () => {
  host.store.installBundled("runs", write(join(root, "plugin"), { "plugin.json": manifest, "mcp.json": mcp, "api.json": api }));
  await host.reload("runs");
  expect(state()).toMatchObject({ status: "pending_config", missing: ["RUNS_ID", "RUNS_SECRET"], oauth: { declared: true, loggedIn: false } });
  host.store.saveConfig("runs", { RUNS_ID: "my-id", RUNS_SECRET: "my-secret" });
  await host.reload("runs");
  expect(state()).toMatchObject({ status: "needs_login", tools: [{ name: "list_runs", annotations: { readOnlyHint: true } }] });

  const { url } = await signIn();
  expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: "my-id", scope: "read", access_type: "offline", redirect_uri: CALLBACK });
  expect(url.searchParams.has("code_challenge")).toBe(false);
  const exchange = new URLSearchParams(requests.find((item) => item.url.endsWith("/token"))!.body);
  expect([exchange.get("client_id"), exchange.get("client_secret"), exchange.has("code_verifier")]).toEqual(["my-id", "my-secret", false]);
  expect(state().status).toBe("connected");
  expect(await run()).toBe('[{"id":7}]');
  expect(requests.at(-1)).toMatchObject({ url: "https://runs.example/v1/runs?page=2" });

  // 令牌过期，三个调用一起来：只换一次，都拿到结果
  valid = "gone"; requests.length = 0;
  expect(await Promise.all([run(), run(), run()])).toEqual(Array(3).fill('[{"id":7}]'));
  expect(requests.filter((item) => item.url.endsWith("/token"))).toHaveLength(1);

  // 连不上换令牌的地方：这次报错，登录留着
  valid = "gone"; down = true;
  await expect(run()).rejects.toThrow(/连不上授权服务/);
  expect(state().status).toBe("connected");
  down = false;
  expect(await run()).toBe('[{"id":7}]');

  // 对方说作废了：要重新登录，重启以后也认得
  valid = "gone"; refreshable = false;
  await expect(run()).rejects.toThrow(/需要重新登录：请用户到「插件 → Runs」/);
  expect(state().status).toBe("needs_relogin");
  await host.reload("runs");
  expect(state().status).toBe("needs_relogin");
  refreshable = true;
  await signIn();
  expect(await run()).toBe('[{"id":7}]');

  await disconnectPluginOAuth(target());
  expect(requests.at(-1)).toMatchObject({ url: "https://runs.example/revoke", body: expect.stringContaining("token=refresh-") });
  await host.reload("runs");
  expect(state().status).toBe("needs_login");
}, 30_000);

it("lets everyone on a shared server use the owner's sign-in app without seeing its secret", async () => {
  sharePluginClients(owner);
  const dir = write(join(root, "plugin"), { "plugin.json": manifest, "mcp.json": mcp, "api.json": api });
  expect(saveSignInApp("runs", { clientId: "" })).toBe(false);
  expect(saveSignInApp("runs", { clientId: "owner-id", clientSecret: "owner-secret" })).toBe(true);
  const listed = { id: "runs", source: "official", manifest };
  expect(signInApps([listed, { ...listed, id: "copy", community: { publisher: "x" } }])).toMatchObject([{ id: "runs", clientId: "owner-id", hasSecret: true, plugins: [{ id: "runs", name: "Runs", on: true }] }]);

  host.store.installBundled("runs", dir);
  await host.reload("runs");
  expect(state().status).toBe("needs_login");
  const view = host.store.view("runs");
  expect([view.missing, view.config.RUNS_SECRET]).toEqual([[], expect.objectContaining({ required: false, configured: false })]);
  const { url, during } = await signIn();
  expect(url.searchParams.get("client_id")).toBe("owner-id");
  expect(await run()).toBe('[{"id":7}]');
  // 主人的密钥不进这个人的目录，也不进页面和报错
  for (const text of [during, secrets(home), JSON.stringify(host.store.view("runs")), JSON.stringify(host.states())]) expect(text).not.toContain("owner-secret");
  expect(host.redact("runs", "bad owner-secret")).toBe("bad [已隐藏]");

  // 自己填了编号就用自己的，不和主人的密钥混着用
  host.store.saveConfig("runs", { RUNS_ID: "my-id" });
  await host.reload("runs");
  expect(state()).toMatchObject({ status: "pending_config", missing: ["RUNS_SECRET"] });

  // 只给别的插件用，或者不是官方来的：拿不到
  host.store.saveConfig("runs", { RUNS_ID: null });
  saveSignInApp("runs", { clientId: "owner-id", plugins: ["other"] });
  expect(host.store.view("runs").missing).toEqual(["RUNS_ID", "RUNS_SECRET"]);
  saveSignInApp("runs", { clientId: "owner-id" });
  expect(host.store.view("runs").missing).toEqual([]);
  host.store.remove("runs");
  host.store.installLocal(dir, { ...manifest });
  expect(host.store.view("runs").missing).toEqual(["RUNS_ID", "RUNS_SECRET"]);
}, 30_000);

it("rejects manifests that would hand the sign-in app's secret to someone else, and broken api files at install time", () => {
  const change = (patch: object, oauth: object = {}) => () => pluginConfig(manifest, { mcpServers: { runs: { ...mcp.mcpServers.runs, oauth: { ...mcp.mcpServers.runs.oauth, ...oauth }, ...patch } } });
  expect(change({})).not.toThrow();
  expect(change({ headers: { a: "${user_config.RUNS_SECRET}" } })).toThrow(/只能写在 oauth.clientSecret/);
  expect(change({}, { tokenUrl: "https://${user_config.RUNS_ID}/token" })).toThrow(/固定的地址/);
  expect(change({}, { tokenUrl: "http://runs.example/token" })).toThrow(/https/);
  expect(change({}, { tokenUrl: undefined })).toThrow(/tokenUrl 必须填写/);
  expect(change({ url: "https://runs.example" })).toThrow(/不能再写 command 或 url/);
  expect(change({ api: "../api.json" })).toThrow(/相对路径/);
  const dir = write(join(root, "broken"), { "plugin.json": manifest, "mcp.json": mcp, "api.json": { ...api, tools: [{ ...api.tools[0], request: { method: "GET", path: "/runs/{nope}" } }] } });
  expect(() => host.store.installLocal(dir, manifest)).toThrow(/nope/);
});
