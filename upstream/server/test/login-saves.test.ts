import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOGIN_SAVE } from "../../shared/cards.ts";
import type { CardRecord } from "../../shared/types.ts";
import { answerCard, saveCardValues } from "../src/actions.ts";
import { forgetSignIn, signInFor, signIns } from "../src/sign-ins.ts";
import { makeHob, text, type TestHob } from "./helpers.ts";

type Entry = { id: string; name: string; username: string; password: string; uris: string[]; notes?: string };
const NAMES = { vault: "密码库", bitwarden: "Bitwarden" };
type Id = keyof typeof NAMES;

/** 两个密码库走同一条路：自带的和外接的行为要一样 */
function fakeVaults(hob: TestHob, ids: Id[]) {
  const items: Record<Id, Entry[]> = { vault: [], bitwarden: [] }, down = new Set<Id>();
  const base = (id: Id) => ({ pluginId: id, providerName: NAMES[id], service: id });
  const { plugins } = hob.runtime;
  vi.spyOn(plugins, "hasCredentialProvider").mockReturnValue(true);
  vi.spyOn(plugins, "credentialRolesForPlugin").mockReturnValue(["list", "secret", "save"] as never);
  vi.spyOn(plugins, "inspectCredentialProviders").mockImplementation(((_assistant: string, only: { providerId?: string } = {}) => ({
    ready: ids.filter((id) => !only.providerId || id === only.providerId).map((id) => ({ ...base(id), tool: "list", role: "list", capabilities: { canList: true, canSecret: true, canSave: true } })), unavailable: [],
  })) as never);
  vi.spyOn(plugins, "credentialProviders").mockImplementation(((_assistant: string, role: string) => ids.map((id) => ({ ...base(id), role, toolName: role }))) as never);
  vi.spyOn(plugins, "callCredential").mockImplementation((async (provider: { pluginId: Id; role: string }, args: Partial<Entry>) => {
    const { pluginId: id, role } = provider;
    if (down.has(id)) throw new Error("密码库已锁定");
    if (role === "list") return { logins: items[id].map(({ password: _password, ...item }) => ({ ...item, hasPassword: true })) };
    if (role === "secret") return items[id].find((item) => item.id === args.id) ?? {};
    const found = items[id].find((item) => item.id === args.id);
    if (found) Object.assign(found, args); else items[id].push({ ...args, id: `${id}-${items[id].length + 1}` } as Entry);
    return { id: found?.id ?? items[id].at(-1)!.id };
  }) as never);
  return { items, down };
}

/** 问要不要保存的卡，和界面上看到的一样 */
const openCards = (hob: TestHob) => hob.runtime.store.cards().filter((card) => card.status === "open" && card.confirm?.action === LOGIN_SAVE);
const press = (hob: TestHob, card: CardRecord, kind: "confirm" | "cancel", form_value?: Record<string, unknown>) => answerCard(hob.runtime, card.id, { action: { kind }, ...(form_value ? { form_value } : {}) }) as Promise<{ status: number; body: { card: CardRecord } }>;

const login = (extra: object = {}) => ({ screen: "hob", url: "https://shop.example.com/login", username: "lin@example.com", password: "Pw-1", ...extra });

describe.each(["vault", "bitwarden"] as Id[])("登录成功后问要不要保存（%s）", (id) => {
  let hob: TestHob, vaults: ReturnType<typeof fakeVaults>;
  beforeEach(() => { hob = makeHob({}, { memory: "off" }); vaults = fakeVaults(hob, [id]); });
  afterEach(() => { vi.restoreAllMocks(); hob.close(); });
  const saves = () => hob.runtime.loginSaves, cards = () => openCards(hob);

  it("没存过就出卡；保存后告诉助手，再登录不问；换了密码问更新，还是同一条", async () => {
    hob.faux.setResponses([text("存好了。"), text("更新好了。")]);
    await saves().seen(login());
    const [first] = cards();
    expect(first).toMatchObject({ owner: { type: "assistant", assistantId: "hob" }, card: { header: { title: "保存 shop.example.com 的登录？" }, body: { elements: [{ tag: "form", elements: [{ name: "username", default_value: "lin@example.com" }, { name: "password", input_type: "password" }, {}, {}] }] } } });
    expect(JSON.stringify(first)).not.toContain("Pw-1");
    const saved = id === "vault" ? "已存进密码库" : "已存进 Bitwarden";
    expect((await press(hob, first!, "confirm")).body.card).toMatchObject({ status: "done", result: { buttonText: saved } });
    expect(vaults.items[id]).toMatchObject([{ username: "lin@example.com", password: "Pw-1", uris: ["https://shop.example.com"] }]);
    await hob.runtime.router.waitIdle("hob");
    expect(hob.runtime.router.last("hob")?.text).toBe("存好了。");
    expect(JSON.stringify(hob.runtime.router.recentItems("hob", undefined, 0))).not.toContain("Pw-1");

    await saves().seen(login());
    expect(cards()).toEqual([]);

    await saves().seen(login({ password: "Pw-2" }));
    expect(cards()[0]!.card.header!.title).toBe("更新 shop.example.com 的密码？");
    expect((await press(hob, cards()[0]!, "confirm")).body.card.result!.buttonText).toBe(id === "vault" ? "已更新密码库里的密码" : "已更新 Bitwarden 里的密码");
    expect(vaults.items[id]).toMatchObject([{ password: "Pw-2" }]);
    await hob.runtime.router.waitIdle("hob");
  });

  it("密码库锁着或连不上：卡留着写清原因，好了再点一次能存，不多出重复的", async () => {
    vaults.items[id].push({ id: "old", name: "商店", username: "lin@example.com", password: "Pw-0", uris: ["https://shop.example.com"] });
    vaults.down.add(id);
    await saves().seen(login());
    const failed = (await press(hob, cards()[0]!, "confirm")).body.card;
    expect(failed.status).toBe("open");
    expect(JSON.stringify(failed.card)).toMatch(new RegExp(`${NAMES[id]}\\s?(?:已锁定|暂时连不上)`));
    vaults.down.clear();
    expect((await press(hob, cards()[0]!, "confirm")).body.card.status).toBe("done");
    expect(vaults.items[id]).toMatchObject([{ id: "old", name: "商店", password: "Pw-1" }]);
    await hob.runtime.router.waitIdle("hob");
  });

  it("没认出用户名：在卡上填，没填不存", async () => {
    await saves().seen(login({ username: "" }));
    expect(JSON.stringify((await press(hob, cards()[0]!, "confirm", { username: " " })).body.card.card)).toContain("请填写用户名。");
    await press(hob, cards()[0]!, "confirm", { username: "lin" });
    expect(vaults.items[id]).toMatchObject([{ username: "lin", password: "Pw-1" }]);
    await hob.runtime.router.waitIdle("hob");
  });

  it("认错了能改：在卡上填对用户名和密码再存，密码留空就用登录时的；填的密码不进卡片记录", async () => {
    await saves().seen(login({ username: "记住我" }));
    expect(JSON.stringify(cards()[0]!.card)).toMatch(/"name":"username".*"default_value":"记住我".*"input_type":"password"/);
    expect(saveCardValues(hob.runtime, cards()[0]!.id, { values: { username: "lin", password: "Typed-1" } }).status).toBe(200);
    expect(cards()[0]!.values).toEqual({ username: "lin" });
    vaults.down.add(id);
    const failed = (await press(hob, cards()[0]!, "confirm", { username: "lin", password: "Typed-1" })).body.card;
    expect(JSON.stringify(failed.card)).toMatch(/请稍后再试|再保存.*"default_value":"lin"/);
    vaults.down.delete(id);
    // 刚才填的还记着，不用再填一遍
    const done = (await press(hob, cards()[0]!, "confirm", { username: "lin", password: "" })).body.card;
    expect(done).toMatchObject({ status: "done", card: { header: { subtitle: "lin" } } });
    expect(vaults.items[id]).toMatchObject([{ username: "lin", password: "Typed-1" }]);
    expect(JSON.stringify(hob.runtime.store.cards())).not.toContain("Typed-1");
    await hob.runtime.router.waitIdle("hob");

    await saves().seen(login({ username: "li" }));
    await press(hob, cards()[0]!, "confirm", { username: "wang" });
    expect(vaults.items[id][1]).toMatchObject({ username: "wang", password: "Pw-1" });
    await hob.runtime.router.waitIdle("hob");
  });

  it("还没答又登录了一次：还是那张卡，存的是新的密码；重启以后密码不在了，卡作废", async () => {
    await saves().seen(login());
    await saves().seen(login({ password: "Pw-2" }));
    expect(cards()).toHaveLength(1);
    // 界面单独取密码：换了密码，卡换个版本，开着的界面会重新取
    expect(cards()[0]!.version).toBe(2);
    expect(saves().password(cards()[0]!.id)).toBe("Pw-2");
    await press(hob, cards()[0]!, "confirm");
    expect(vaults.items[id]).toMatchObject([{ password: "Pw-2" }]);
    await hob.runtime.router.waitIdle("hob");
    await saves().seen(login({ username: "wang@example.com" }));
    const [card] = cards();
    saves().stop();
    saves().start();
    expect(saves().password(card!.id)).toBeUndefined();
    expect(hob.runtime.store.card(card!.id)).toMatchObject({ status: "done", feedback: { unavailable: "这次登录已经过期，下次登录时会再问。" } });
  });

  it("改密码的页面上没有用户名：按旧密码认出是哪一条", async () => {
    vaults.items[id].push({ id: "a", name: "商店", username: "wang@example.com", password: "Other", uris: ["https://shop.example.com"] }, { id: "b", name: "商店", username: "lin@example.com", password: "Pw-1", uris: ["https://shop.example.com"] });
    await saves().seen(login({ username: "", old: "Pw-1", password: "Pw-2" }));
    await press(hob, cards()[0]!, "confirm");
    expect(vaults.items[id].map(({ password }) => password)).toEqual(["Other", "Pw-2"]);
    await hob.runtime.router.waitIdle("hob");
  });

  it("点「不用」不叫助手；点两次以后，同一个网站同一个账号不再问，别的账号照问", async () => {
    for (let i = 0; i < 2; i++) { await saves().seen(login()); await press(hob, cards()[0]!, "cancel"); }
    expect(hob.runtime.router.isBusy("hob")).toBe(false);
    await saves().seen(login());
    expect(cards()).toEqual([]);
    await saves().seen(login({ username: "wang@example.com" }));
    expect(cards()).toHaveLength(1);
  });

  it("助手在本机地址上试自己做的网页不问；用户自己登录家里的设备照问", async () => {
    await saves().seen(login({ url: "http://192.168.1.8:8080/login", assistant: true }));
    expect(cards()).toEqual([]);
    await saves().seen(login({ url: "http://192.168.1.8:8080/login", assistant: false }));
    expect(cards()[0]!.card.header!.title).toBe("保存 192.168.1.8:8080 的登录？");
  });

  it("登录卡上填的：登录成功直接存，不再问；网站说不对就不存", async () => {
    const card = { candidate: { provider: id, id: "x", providerName: NAMES[id], uris: ["https://shop.example.com"] }, autoSubmit: true, approvalId: "q-1", assistantId: "hob", screenId: "hob", host: "shop.example.com", site: "商店", username: "lin@example.com", password: "Pw-1", provider: id, notes: "备注" };
    saves().expect(card);
    await saves().seen(login());
    expect(vaults.items[id]).toMatchObject([{ name: "商店", username: "lin@example.com", password: "Pw-1", notes: "备注" }]);
    expect(cards()).toEqual([]);

    saves().expect({ ...card, approvalId: "q-2", password: "Pw-bad" });
    saves().forget("q-2");
    expect(vaults.items[id]).toHaveLength(1);
    expect(vaults.items[id][0]!.password).toBe("Pw-1");
  });

  it("分两页登录：第二页用卡上填的密码，只给一次，别的网站拿不到", () => {
    const card = { candidate: { provider: id, id: "x", providerName: NAMES[id], uris: ["https://shop.example.com"] }, autoSubmit: true, approvalId: "q-1", assistantId: "hob", screenId: "hob", host: "shop.example.com", site: "商店", username: "lin@example.com", password: "Pw-1", provider: id };
    saves().expect(card);
    expect(saves().typed("hob", "https://shop.example.com/password")).toBeUndefined();
    saves().half("q-1");
    expect(saves().typed("hob", "https://shop-example.net/password")).toBeUndefined();
    expect(saves().typed("hob", "https://shop.example.com/password")?.password).toBe("Pw-1");
    expect(saves().typed("hob", "https://shop.example.com/password")).toBeUndefined();
  });
});

it("两个话题用着同一块屏幕，一个还挂着登录卡：保存卡出在最近说过话的那个", async () => {
  const hob = makeHob({}, { memory: "off" });
  try {
    fakeVaults(hob, ["vault"]);
    const { runtime } = hob;
    vi.spyOn(runtime.store, "pendingApprovals").mockReturnValue(["tp-old", "tp-now"].map((topicId) => ({ id: `q-${topicId}`, assistantId: "hob", status: "pending", topicId, login: { screenId: "hob" } })) as never);
    vi.spyOn(runtime.router, "last").mockImplementation((_id, place) => ({ text: "", at: place?.topicId === "tp-now" ? "2026-01-02" : "2026-01-01" }));
    const add = vi.spyOn(runtime.router, "addCard").mockResolvedValue(undefined as never);
    await runtime.loginSaves.seen(login());
    expect(add.mock.calls[0]![2]).toEqual({ topicId: "tp-now" });
  } finally { vi.restoreAllMocks(); hob.close(); }
});

describe("用别家账号登录过的网站", () => {
  let hob: TestHob;
  beforeEach(() => { hob = makeHob({}, { memory: "off" }); });
  afterEach(() => { vi.restoreAllMocks(); hob.close(); });
  const via = (extra: object = {}) => ({ screen: "hob", url: "https://notes.example.com/login", hosts: ["notes.example.com", "app.notes.example.com"], via: "id.example.org", username: "lin@example.com", password: "", ...extra });
  const seen = (extra?: object) => hob.runtime.loginSaves.seen(via(extra));

  it("记下哪一家、哪个账号，不出卡；同一个网站只留最近一次，认不出账号的沿用上次的", async () => {
    await seen();
    expect(openCards(hob)).toEqual([]);
    expect(signInFor(hob.home, "www.notes.example.com")).toMatchObject({ via: "id.example.org", username: "lin@example.com" });
    await seen({ hosts: ["app.notes.example.com"], username: undefined });
    expect(signIns(hob.home)).toMatchObject([{ hosts: ["app.notes.example.com"], username: "lin@example.com" }]);
    await seen({ via: "git.example.org", username: undefined });
    expect(signIns(hob.home)).toHaveLength(1);
    expect(signIns(hob.home)[0]).toMatchObject({ via: "git.example.org" });
    expect(signIns(hob.home)[0]).not.toHaveProperty("username");
    forgetSignIn(hob.home, signIns(hob.home)[0]!.id);
    expect(signInFor(hob.home, "notes.example.com")).toBeUndefined();
  });

  it("独立登录的屏幕不记", async () => {
    vi.spyOn(hob.runtime.desktopScreens, "resolve").mockReturnValue({ id: "sc-x", assistantId: "hob", loginIsolation: "isolated" } as never);
    await seen({ screen: "sc-x" });
    expect(signIns(hob.home)).toEqual([]);
  });
});

describe("以前两个密码库一起开着的", () => {
  let hob: TestHob, vaults: ReturnType<typeof fakeVaults>;
  beforeEach(() => { hob = makeHob({}, { memory: "off" }); vaults = fakeVaults(hob, ["bitwarden", "vault"]); });
  afterEach(() => { vi.restoreAllMocks(); hob.close(); });

  it("不问存到哪，存进默认的那个", async () => {
    await hob.runtime.loginSaves.seen(login());
    expect(JSON.stringify(openCards(hob)[0]!.card)).not.toContain("select_static");
    await press(hob, openCards(hob)[0]!, "confirm");
    expect(vaults.items).toMatchObject({ vault: [{ password: "Pw-1" }], bitwarden: [] });
    await hob.runtime.router.waitIdle("hob");
  });

  it("「新登录存到」设过 Bitwarden 的，还存那里", async () => {
    hob.runtime.settings.patch(hob.runtime.settings.get().revision, { general: { passwordsSaveTo: "bitwarden" } });
    await hob.runtime.loginSaves.seen(login());
    await press(hob, openCards(hob)[0]!, "confirm");
    expect(vaults.items).toMatchObject({ vault: [], bitwarden: [{ password: "Pw-1" }] });
    await hob.runtime.router.waitIdle("hob");
  });

  it("密码变了，更新存着它的那一个", async () => {
    vaults.items.bitwarden.push({ id: "b", name: "商店", username: "lin@example.com", password: "旧的", uris: ["https://shop.example.com"] });
    await hob.runtime.loginSaves.seen(login());
    await press(hob, openCards(hob)[0]!, "confirm");
    expect(vaults.items).toMatchObject({ vault: [], bitwarden: [{ id: "b", password: "Pw-1" }] });
    await hob.runtime.router.waitIdle("hob");
  });

  it("Bitwarden 里存过同样的密码也不问", async () => {
    vaults.items.bitwarden.push({ id: "b", name: "商店", username: "lin@example.com", password: "Pw-1", uris: ["https://shop.example.com"] });
    await hob.runtime.loginSaves.seen(login());
    expect(openCards(hob)).toEqual([]);
  });
});
