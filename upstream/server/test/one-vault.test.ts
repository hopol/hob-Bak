import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { leaveOneVault, seedBuiltinVault } from "../src/dev-team.ts";
import { createApp } from "../src/http.ts";
import { listPasswords, savePassword } from "../src/passwords.ts";
import { openCards } from "../src/setup-cards.ts";
import { makeHob, type TestHob } from "./helpers.ts";

const server = { command: process.execPath, args: [fileURLToPath(new URL("./fixtures/mcp-fixture.mjs", import.meta.url))] };
let hob: TestHob, call: (path: string, method: string, body?: unknown) => Promise<{ status: number; body: { vault?: boolean } }>;

beforeEach(async () => {
  hob = makeHob({}, { memory: "off" });
  seedBuiltinVault(hob.runtime.plugins.store);
  const app = createApp(hob.runtime, { home: hob.home }), headers: Record<string, string> = { "content-type": "application/json" };
  call = async (path, method, body) => { const response = await app.request(path, { method, headers, body: JSON.stringify(body ?? {}) }); if (path === "/api/login") headers.cookie = response.headers.get("set-cookie")!.split(";")[0]!; return { status: response.status, body: await response.json() as { vault?: boolean } }; };
  await call("/api/login", "POST", { password: "test" });
});
afterEach(async () => { await hob.runtime.plugins.close(); hob.close(); });

const on = () => hob.runtime.plugins.store.list().filter(({ enabled }) => enabled).map(({ id }) => id).sort();
const both = () => { hob.runtime.plugins.store.addCustom("bitwarden", server); expect(on()).toEqual(["bitwarden", "vault"]); };

it("装上另一个密码库就停用自带的，来回切换只留一个，停用和卸载时换回自带的", async () => {
  expect((await call("/api/plugins/custom", "POST", { id: "bitwarden", server })).body.vault).toBe(true);
  expect(on()).toEqual(["bitwarden"]);
  await call("/api/plugins/vault", "PATCH", { enabled: true });
  expect(on()).toEqual(["vault"]);
  await call("/api/plugins/bitwarden", "PATCH", { enabled: true });
  expect(on()).toEqual(["bitwarden"]);
  await call("/api/plugins/bitwarden", "PATCH", { enabled: false });
  expect(on()).toEqual(["vault"]);
  await call("/api/plugins/bitwarden", "PATCH", { enabled: true });
  expect((await call("/api/plugins/bitwarden", "DELETE")).status).toBe(200);
  expect(on()).toEqual(["vault"]);
  // 自带的可以单独关掉
  await call("/api/plugins/vault", "PATCH", { enabled: false });
  expect(on()).toEqual([]);
});

it("别的插件装、停、卸都不动密码库", async () => {
  expect((await call("/api/plugins/custom", "POST", { id: "sample", server })).body.vault).toBeUndefined();
  await call("/api/plugins/sample", "PATCH", { enabled: false });
  await call("/api/plugins/vault", "PATCH", { enabled: false });
  await call("/api/plugins/sample", "DELETE");
  expect(on()).toEqual([]);
});

it("以前两个都开着：自带的是空的就停用它", async () => {
  both();
  await leaveOneVault(hob.runtime.plugins);
  expect(on()).toEqual(["bitwarden"]);
});

it("自带的存过登录、外接的没填好配置或只给部分助手用时，两个都不动", async () => {
  both();
  hob.runtime.plugins.store.patch("bitwarden", { assistants: ["hob"] });
  await leaveOneVault(hob.runtime.plugins);
  expect(on()).toEqual(["bitwarden", "vault"]);
  hob.runtime.plugins.store.patch("bitwarden", { assistants: null });
  hob.runtime.plugins.store.remove("bitwarden");
  hob.runtime.plugins.store.addCustom("bitwarden", { command: "node", args: [], env: { BW_PASSWORD: "${BW_PASSWORD}" } });
  await leaveOneVault(hob.runtime.plugins);
  expect(on()).toEqual(["bitwarden", "vault"]);
  hob.runtime.plugins.store.remove("bitwarden");
  hob.runtime.plugins.store.addCustom("bitwarden", server);
  await savePassword(hob.home, { name: "商店", username: "lin", password: "Pw-1", uris: ["https://shop.example.com"] });
  await leaveOneVault(hob.runtime.plugins);
  expect(on()).toEqual(["bitwarden", "vault"]);
});

it("在用的密码库没连上，登录成功照样问；换一个启用的再点就能存", async () => {
  await call("/api/plugins/custom", "POST", { id: "bitwarden", server });
  await hob.runtime.loginSaves.seen({ screen: "hob", url: "https://shop.example.com/login", username: "lin", password: "Pw-1" });
  const save = async () => JSON.stringify((await call(`/api/cards/${openCards(hob.runtime)[0]!.id}`, "POST", { action: { kind: "confirm" } })).body);
  expect(await save()).toContain("暂时连不上，请稍后再试。");
  await call("/api/plugins/bitwarden", "PATCH", { enabled: false });
  expect(await save()).toContain("已存进密码库");
  expect((await listPasswords(hob.home)).logins).toMatchObject([{ username: "lin" }]);
  await hob.runtime.router.waitIdle("hob");
});

it("一个都没启用就不问；停用着的卸载了，不会替用户打开自带的", async () => {
  await call("/api/plugins/custom", "POST", { id: "bitwarden", server });
  await call("/api/plugins/bitwarden", "PATCH", { enabled: false });
  await call("/api/plugins/vault", "PATCH", { enabled: false });
  await call("/api/plugins/bitwarden", "DELETE");
  expect(on()).toEqual([]);
  await hob.runtime.loginSaves.seen({ screen: "hob", url: "https://shop.example.com/login", username: "lin", password: "Pw-1" });
  expect(openCards(hob.runtime)).toEqual([]);
});
