import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOGIN_SAVE, SECRET_USE } from "../../shared/cards.ts";
import type { CardRecord } from "../../shared/types.ts";
import { answerCard, saveCardValues } from "../src/actions.ts";
import { readLoginAuto, removeLoginAuto } from "../src/login-auto.ts";
import { hideGivenSecrets } from "../src/secret-mask.ts";
import { saveSecretTool, useSecretTool } from "../src/secret-use.ts";
import { readSecrets } from "../src/secrets.ts";
import { buildSettingsTools } from "../src/settings-tools.ts";
import { call as toolCall, makeHob, text, type TestHob } from "./helpers.ts";

type Entry = { id: string; name: string; username: string; password: string; uris: string[] };
const VALUE = "tok_1234567890abcdef";

describe("取用密钥", () => {
  let hob: TestHob, items: Entry[], vault: boolean;
  beforeEach(() => {
    hob = makeHob({}, { memory: "off" }); items = []; vault = true;
    const { plugins } = hob.runtime;
    vi.spyOn(plugins, "vaultName").mockReturnValue(undefined);
    vi.spyOn(plugins, "credentialProviders").mockImplementation(((_assistant: string, role: string) => vault ? [{ pluginId: "vault", providerName: "密码库", service: "vault", role, toolName: role }] : []) as never);
    vi.spyOn(plugins, "callCredential").mockImplementation((async ({ role }: { role: string }, args: Partial<Entry>) => {
      if (role === "list") return { logins: items.map(({ password: _password, ...item }) => ({ ...item, hasPassword: true })) };
      const found = items.find((item) => item.id === args.id);
      if (role === "secret") { if (!found) throw new Error("没有"); return found; }
      if (found) Object.assign(found, args); else items.push({ ...args, id: `i${items.length + 1}` } as Entry);
      return { id: found?.id ?? items.at(-1)!.id };
    }) as never);
  });
  afterEach(() => { vi.restoreAllMocks(); hob.close(); });

  const call = async (params: object, assistant = "hob", make = useSecretTool) => {
    const result = await make(hob.runtime, assistant, undefined).execute("1", { reason: "推送代码", ...params } as never, undefined as never, undefined as never, undefined as never) as { content: { text: string }[]; isError?: boolean; terminate?: boolean };
    return { ...result, text: result.content[0]!.text };
  };
  const card = () => hob.runtime.store.cards().find((item) => item.status === "open" && item.confirm?.action === SECRET_USE)!;
  const press = async (kind: "confirm" | "cancel", form_value?: Record<string, unknown>, more: object = {}) => {
    hob.faux.setResponses([text("好。")]);
    const done = await answerCard(hob.runtime, card().id, { action: { kind, ...more }, ...(form_value ? { form_value } : {}) } as never) as { status: number; body: { card: CardRecord } };
    await hob.runtime.router.waitIdle("hob");
    return done.body.card;
  };
  const pathIn = (value: string) => value.match(/\/\S*hob-secrets-\S*\/[0-9a-f-]{36}/)![0];

  it("没存过就请用户填：值存进密码库、写进只有自己能读的文件，不进卡片记录；以后同一个助手直接用", async () => {
    const asked = await call({ name: "代码托管令牌", url: "https://git.example.com/tokens" });
    expect(asked).toMatchObject({ terminate: true });
    expect(JSON.stringify(card().card)).toContain("https://git.example.com/tokens");
    expect((await call({ name: "代码托管令牌" })).text).toContain("已经有一张");
    const done = await press("confirm", { secret: ` ${VALUE}\n` });
    expect(done).toMatchObject({ status: "done", result: { buttonText: "已保存" } });
    expect(JSON.stringify(hob.runtime.store.cards())).not.toContain(VALUE);
    expect(items).toMatchObject([{ name: "代码托管令牌", password: VALUE, uris: [] }]);

    const again = await call({ name: " 代码托管令牌 " });
    expect(again.isError).toBeUndefined();
    expect(again.text).not.toContain(VALUE);
    const path = pathIn(again.text);
    expect(readFileSync(path, "utf8")).toBe(VALUE);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(hideGivenSecrets(hob.runtime.home, { content: [{ type: "text", text: `x=${VALUE}` }] }).content[0]!.text).toBe("x=[密钥「代码托管令牌」，值已隐去]");

    await hob.runtime.secretUse.sweep(Date.now() + 50 * 60_000);
    expect(existsSync(path)).toBe(true);
    await hob.runtime.secretUse.sweep(Date.now() + 70 * 60_000);
    expect(existsSync(path)).toBe(false);
    // 文件没了，授权还在
    expect((await call({ name: "代码托管令牌" })).text).toContain("hob-secrets-");
  });

  it("别的助手要用存着的，先问用户；以后都允许可以收回", async () => {
    items.push({ id: "i1", name: "邮件服务", username: "lin", password: VALUE, uris: [] });
    await call({ name: "邮件服务" });
    expect(card().card.header!.title).toBe("允许「Hob」使用「邮件服务」？");
    await press("cancel");
    expect((await call({ name: "邮件服务" })).terminate).toBe(true);
    await press("confirm", undefined, { always: "1" });
    expect(readLoginAuto(hob.runtime.home)).toMatchObject([{ host: "邮件服务", username: "Hob", assistantId: "hob" }]);
    expect((await call({ name: "邮件服务" })).text).toContain("账号是 lin");
    removeLoginAuto(hob.runtime.home, "vault", "邮件服务", "Hob");
    // 文件删了，「这次允许」还管一天
    await hob.runtime.secretUse.sweep(Date.now() + 70 * 60_000);
    expect((await call({ name: "邮件服务" })).text).toContain("hob-secrets-");
    await hob.runtime.secretUse.sweep(Date.now() + 25 * 3600_000);
    expect((await call({ name: "邮件服务" })).terminate).toBe(true);
  });

  it("外部内容触发的这一轮，允许过也要再问", async () => {
    await call({ name: "部署密钥" });
    await press("confirm", { secret: VALUE });
    vi.spyOn(hob.runtime.router, "turnOrigin").mockReturnValue({ userInitiated: false, bypassBusy: false, externalDriven: true });
    expect((await call({ name: "部署密钥" })).terminate).toBe(true);
  });

  it("网站登录不算密钥；名字对不上时列出存着的，加 fresh 才请用户填；换掉失效的还是同一条", async () => {
    items.push({ id: "i1", name: "某网站", username: "lin", password: "site-password", uris: ["https://shop.example.com"] }, { id: "i2", name: "翻译接口", username: "", password: "old-old-old", uris: [] });
    const missed = await call({ name: "翻译 API Key" });
    expect(missed.isError).toBe(true);
    expect(missed.text).toContain("「翻译接口」");
    expect(missed.text).not.toContain("某网站");
    await call({ name: "翻译接口", fresh: true });
    await press("confirm", { secret: VALUE });
    expect(items).toHaveLength(2);
    expect(items[1]!.password).toBe(VALUE);
  });

  it("只用一次的不保存；没有密码库时也能填；几行的保留换行", async () => {
    await call({ name: "管理员密码", once: true });
    expect(await press("confirm", { secret: "123456" })).toMatchObject({ result: { buttonText: "已提交" } });
    expect(items).toEqual([]);
    vault = false;
    await call({ name: "主机私钥", multiline: true });
    expect(saveCardValues(hob.runtime, card().id, { values: { secret: VALUE }, clientId: "a" } as never).status).toBe(200);
    expect(JSON.stringify(card())).not.toContain(VALUE);
    await press("confirm", { secret: "BEGIN\r\nabc\r\nEND\r\n" });
    expect(readFileSync(JSON.parse(JSON.stringify(hob.runtime.secretUse["files"]())).at(-1).path, "utf8")).toBe("BEGIN\nabc\nEND\n");
  });

  it("助手自己生成的：出一张卡，用户看过点保存才存；之后按名字用，设置也能直接取", async () => {
    const { runtime } = hob, file = join(runtime.home, "made"), made = () => runtime.store.cards().find((item) => item.status === "open" && item.confirm?.action === LOGIN_SAVE)!;
    const keep = (params: object) => call({ name: "图床管理员", file, ...params }, "hob", saveSecretTool);
    const answer = async (kind: string, form_value?: object) => {
      hob.faux.setResponses([text("好。")]);
      const done = await answerCard(runtime, made().id, { action: { kind }, ...(form_value ? { form_value } : {}) } as never) as { body: { card: CardRecord } };
      await runtime.router.waitIdle("hob");
      return done.body.card;
    };
    const fill = async () => (await buildSettingsTools(runtime, "hob", undefined, { primary: true }).find((tool) => tool.name === "request_secret")!.execute("1", { area: "search", field: "key:tavily", reason: "搜索", from: "图床管理员" } as never, undefined as never, undefined as never, undefined as never)) as { content: { text: string }[]; isError?: boolean };

    expect((await keep({})).isError).toBe(true);
    writeFileSync(file, `${VALUE}\n`);
    const asked = await keep({ account: "admin" });
    expect(asked).not.toHaveProperty("terminate");
    expect(asked.isError).toBeUndefined();
    expect(items).toEqual([]);
    expect(JSON.stringify(made())).toContain("由「Hob」生成");
    expect(JSON.stringify(runtime.store.cards()) + asked.text).not.toContain(VALUE);
    expect(await runtime.secretUse.made(made().id)).toBe(VALUE);
    expect((await keep({})).text).toContain("已经有一张");
    expect((await fill()).content[0]!.text).toContain("还在等用户处理");
    // Hob 重启以后还能点，这时从文件读
    runtime.loginSaves.start();
    runtime.secretUse["values"].clear();
    expect(await runtime.secretUse.made(made().id)).toBe(VALUE);
    // 答完收成一行：保存了什么、哪个账号
    expect(await answer("confirm", { username: "admin" })).toMatchObject({ status: "done", result: { buttonText: "已保存" }, card: { header: { title: "图床管理员", subtitle: "admin" }, body: { elements: [] } } });
    expect(items).toMatchObject([{ name: "图床管理员", username: "admin", password: VALUE, uris: [] }]);
    expect((await call({ name: "图床管理员" })).text).toContain("账号是 admin");
    const filled = await fill();
    expect(filled.isError).toBeUndefined();
    expect(JSON.stringify(filled)).not.toContain(VALUE);
    expect(JSON.stringify(readSecrets(runtime.home))).toContain(VALUE);

    // 换过的值更新同一条；用户改过以他填的为准；文件没了说清楚；不保存就不动
    writeFileSync(file, "second-value-222");
    await keep({});
    expect(made().card.header!.title).toBe("更新「图床管理员」？");
    // 文件先被清掉也能存；重启过又没有文件，才请用户填
    rmSync(file);
    expect(await runtime.secretUse.made(made().id)).toBe("second-value-222");
    runtime.secretUse["values"].clear();
    expect(JSON.stringify(await answer("confirm", { username: "admin" }))).toContain("读不到生成的内容");
    await answer("confirm", { username: "root", password: "typed-value-333" });
    expect(items).toMatchObject([{ username: "root", password: "typed-value-333" }]);
    writeFileSync(file, "BEGIN\nabc\nEND\n");
    await keep({ name: "主机私钥" });
    expect(await runtime.secretUse.made(made().id)).toBeUndefined();
    await answer("cancel");
    expect(items).toHaveLength(1);
  });

  it("命令输出带出来的值，模型看到的是抹掉的", async () => {
    await call({ name: "接口令牌" });
    await press("confirm", { secret: VALUE });
    const path = pathIn((await call({ name: "接口令牌" })).text);
    let seen = "";
    hob.faux.setResponses([toolCall("bash", { command: `cat ${path}` }), (context: unknown) => { seen = JSON.stringify(context); return text("看过了。"); }] as never);
    await hob.runtime.router.send("hob", "看一下");
    await hob.runtime.router.waitIdle("hob");
    expect(seen).toContain("值已隐去");
    expect(seen).not.toContain(VALUE);
  });
});
