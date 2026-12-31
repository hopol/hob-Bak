import { freezeCard } from "simple-intelligent-ui";
import { LOGIN_SAVE } from "../../shared/cards.ts";
import { sendName, t } from "../../shared/i18n.ts";
import type { Card, CardActionRequest, CardRecord, FillLoginCandidate, Place } from "../../shared/types.ts";
import { nextCardVersion } from "./app-cards.ts";
import { publicCardRecord } from "./cards.ts";
import { userDb } from "./db.ts";
import { desktopScreenUsers, rememberFilledSecret } from "./desktop-tools.ts";
import { newId } from "./ids.ts";
import { credentialCandidates, entryProviders, findMatchingCredential, hideSecrets, isIsolatedScreen, matchingCandidates, savedUriFor, siteNameOf } from "./login.ts";
import type { HobRuntime } from "./runtime.ts";
import { button, finish, openCards, save } from "./setup-cards.ts";
import { rememberSignIn } from "./sign-ins.ts";
import { isPublicAddress } from "./sandbox/public-address.ts";
import { credentialUriText, displayHostOf, urisMatchUrl } from "./uri-match.ts";

/** 云桌面有这个能力，就会告诉 Hob 谁在网页上登录成功了（desktopd/logins.mjs） */
export const LOGINS_CAPABILITY = "logins";
const SKIPS = "system/login-skips.json";
const DAY = 24 * 60 * 60_000, EXPECT_MS = 10 * 60_000;

/** 云桌面报来的一次登录。`assistant`：助手刚动过这个网页，多半是它填的。`via`：用这一家的账号登录了 `hosts`，没有密码 */
interface SeenLogin { screen: string; url: string; username: string; password: string; old?: string; assistant?: boolean; hosts?: string[]; via?: string }
/** 用户在登录卡上填的：登录成功才存 */
export interface ExpectedLogin { candidate: Pick<FillLoginCandidate, "provider" | "id" | "providerName" | "uris">; autoSubmit: boolean; half?: boolean; approvalId: string; assistantId: string; screenId: string; host: string; pageUrl?: string; site: string; username: string; password: string; provider: string; notes?: string }
/** 一张问要不要保存的卡。密码只在这里，不进卡片记录 */
interface Pending { cardId: string; assistantId: string; url: string; host: string; username: string; password: string; existing?: { provider: string; id: string; username: string }; timer: NodeJS.Timeout }

const local = (host: string) => { const name = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, ""); return !name.includes(".") || /\.(?:local|lan|internal|test|localhost)$/i.test(name) || (/^[\d.]+$|:/.test(name) && !isPublicAddress(name)); };

/** 认出来的用户名、密码可能不对，都能在卡上改。`now`：填过的用户名 */
function saveCard({ host, username, existing }: Pending, now: { username?: string; error?: string } = {}): Card {
  const name = now.username ?? username;
  return {
    schema: "2.0",
    header: { title: existing ? t("更新 {host} 的密码？", { host }) : t("保存 {host} 的登录？", { host }) },
    body: { elements: [
      ...(now.error ? [{ tag: "callout" as const, tone: "danger" as const, content: now.error }] : []),
      { tag: "form" as const, name: "login", elements: [
        { tag: "input" as const, name: "username", label: t("用户名"), placeholder: t("用户名或邮箱"), required: true, ...(name ? { default_value: name } : {}) },
        // 密码不放进卡片记录，界面打开卡时来取（password）；取不到的留空也能存
        { tag: "input" as const, name: "password", label: t("密码"), placeholder: t("留空则使用登录时的密码"), input_type: "password" as const },
        button(t("不用"), "cancel"),
        { ...button(existing ? t("更新") : t("保存"), "confirm", "primary_filled"), form_action_type: "submit" as const },
      ] },
    ] },
  };
}

/**
 * 网页上登录成功、密码库里还没有的：在对话里出一张确认卡问用户要不要保存，存好以后告诉助手。
 * 由程序来问，助手看不到密码。密码只放在这个进程的内存里，一天没人理就丢；不写事件、日志、会话和数据目录。
 */
export class LoginSaves {
  private readonly pending = new Set<Pending>();
  private readonly expected = new Map<string, ExpectedLogin & { timer: NodeJS.Timeout }>();
  private readonly saving = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  constructor(private readonly runtime: HobRuntime) {}

  /** 重启以后密码已经不在了，上次没答的卡不能再点 */
  start(): void {
    for (const card of openCards(this.runtime)) if (card.confirm?.action === LOGIN_SAVE && !card.confirm.args.file) this.expire(card);
  }

  stop(): void {
    for (const { timer } of [...this.expected.values(), ...this.pending.values()]) clearTimeout(timer);
    this.expected.clear();
    this.pending.clear();
  }

  /** 云桌面说有新的，或者刚连上：取回来逐条处理 */
  take(): Promise<void> {
    return this.queue = this.queue.then(async () => {
      const response = await this.runtime.desktop.request("/api/logins/take", { method: "POST" });
      const { logins } = await response.json() as { logins?: SeenLogin[] };
      for (const login of logins ?? []) await this.seen(login).catch((error) => console.error(`处理网页登录失败：${hideSecrets(error, [login.password])}`));
    }).catch((error) => { console.error(`读取网页登录失败：${error instanceof Error ? error.message : String(error)}`); });
  }

  /** 登录卡上填好、已经填进网页的：等它登录成功再存。一直没等到结果就问用户 */
  expect(login: ExpectedLogin): void {
    // 上一次填的没登录成功，用户又填了一次
    for (const item of this.expected.values()) if (item.approvalId === login.approvalId || (item.screenId === login.screenId && item.host === login.host)) this.forget(item.approvalId);
    const timer = setTimeout(() => {
      this.expected.delete(login.approvalId);
      void this.ask(login.assistantId, login.screenId, login.pageUrl ?? savedUriFor(login.host), login.host, login.username, login.password).catch(() => {});
    }, EXPECT_MS);
    timer.unref();
    this.expected.set(login.approvalId, { ...login, timer });
  }

  /** 用户刚在卡上填过、分两页的登录还没填到密码的那一次。只给一次：填过还回到登录页就是密码不对，要请用户重填 */
  typed(screenId: string, url: string): ExpectedLogin | undefined {
    const login = [...this.expected.values()].find((item) => item.half && item.screenId === screenId && urisMatchUrl(item.candidate.uris, url));
    if (login) login.half = false;
    return login;
  }

  /** 卡上填的只填进了用户名，密码在下一页 */
  half(approvalId: string): void {
    const login = this.expected.get(approvalId);
    if (login) login.half = true;
  }

  /** 网站说密码不对，或者卡作废了：不存 */
  forget(approvalId: string): void {
    clearTimeout(this.expected.get(approvalId)?.timer);
    this.expected.delete(approvalId);
  }

  async seen({ screen, url, username, password, old, assistant, hosts, via }: SeenLogin): Promise<void> {
    const { runtime } = this, meta = runtime.desktopScreens.resolve(screen), host = displayHostOf(url);
    if (!meta || !host) return;
    // 独立登录的屏幕多半是换号用的，不记
    if (via && hosts?.length) return void (isIsolatedScreen(runtime, screen) || rememberSignIn(runtime.home, { hosts, via, username }));
    if (!password) return;
    // 助手的浏览器命令输出里抹掉它
    rememberFilledSecret(runtime, screen, password, ...(old ? [old] : []));
    const card = [...this.expected.values()].find((item) => item.screenId === screen && item.password === password);
    if (card) {
      this.forget(card.approvalId);
      try { this.settle(card, await this.store(card.assistantId, { ...card, username: card.username })); return; }
      catch { /* 没存上：下面改成问用户，他可以再试 */ }
    } else if (assistant && local(host) && !this.told(meta.assistantId, password)) return; // 助手在试自己做的网页
    await this.ask(meta.assistantId, screen, url, host, username, password, old);
  }

  /** 卡上显示的密码：只给界面，不进卡片记录 */
  password(cardId: string): string | undefined {
    return [...this.pending.values()].find((entry) => entry.cardId === cardId)?.password;
  }

  async answer(record: CardRecord, input: CardActionRequest): Promise<{ status: number; body: unknown }> {
    const entry = [...this.pending.values()].find(({ cardId }) => cardId === record.id), kind = (input.action as { kind?: unknown }).kind;
    const result = { action: input.action, buttonText: input.button_text || (kind === "confirm" ? t("保存") : t("不用")) };
    if (!entry) return { status: 200, body: { card: this.expire(record) } };
    if (kind === "cancel") {
      const skips = this.skips(), key = `${entry.host} ${entry.username}`;
      userDb(this.runtime.home).write(SKIPS, { ...skips, [key]: (skips[key] ?? 0) + 1 });
      this.drop(entry);
      // 什么都没变，不用叫助手
      return { status: 200, body: { card: publicCardRecord(save(this.runtime, record, { status: "done", result: { ...result, buttonText: t("没有保存") }, card: { ...record.card, header: { title: entry.host }, body: { elements: [] } } })) } };
    }
    if (kind !== "confirm") return { status: 400, body: { error: t("卡片操作无效") } };
    if (this.saving.has(record.id)) return { status: 409, body: { error: t("正在处理中，请稍候") } };
    const typed = input.form_value?.password;
    const username = String({ ...record.values, ...input.form_value }.username ?? entry.username).trim();
    if (typeof typed === "string" && typed) entry.password = typed;
    const again = (error: string) => ({ status: 200, body: { card: publicCardRecord(save(this.runtime, record, { card: saveCard(entry, { username, error }) })) } });
    if (!username) return again(t("请填写用户名。"));
    this.saving.add(record.id);
    try {
      // 出卡以后用户可能换了密码库，按现在用着的存
      const saves = (id?: string) => this.runtime.plugins.credentialProviders(entry.assistantId, "save").some((item) => item.pluginId === id);
      const existing = saves(entry.existing?.provider) ? entry.existing : undefined;
      const text = await this.store(entry.assistantId, { host: entry.host, pageUrl: entry.url, site: "", username, password: entry.password, provider: existing?.provider ?? entryProviders(this.runtime, entry.assistantId)[0]?.provider, existing: username === entry.username ? existing?.id : undefined });
      this.drop(entry);
      return { status: 200, body: { card: await finish(this.runtime, record, `用户保存了 ${entry.host} 的登录（账号 ${username}${entry.username && username !== entry.username ? "，用户在卡上改过" : ""}）：${text}。以后登录这个网站，调 login 就能用。`, { result: { ...result, buttonText: text }, card: { ...record.card, header: { title: entry.host, subtitle: username }, body: { elements: [] } } }) } };
    } catch (error) {
      // 卡留着，写上原因，用户可以再试
      return again(hideSecrets(error, [entry.password]));
    } finally { this.saving.delete(record.id); }
  }

  private skips(): Record<string, number> {
    const value = userDb(this.runtime.home).read<unknown>(SKIPS, {});
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, number> : {};
  }

  private drop(entry: Pending): void {
    clearTimeout(entry.timer);
    this.pending.delete(entry);
  }

  private expire(card: CardRecord): CardRecord {
    const next = { ...freezeCard(card, t("这次登录已经过期，下次登录时会再问。")), version: nextCardVersion(card) } as CardRecord;
    this.runtime.store.saveCard(next);
    this.runtime.bus.emit({ type: "card", card: publicCardRecord(next) });
    return publicCardRecord(next);
  }

  /** 卡出在哪段对话：正开着这块屏幕的那一段；用户自己登录的，看全部对话。有好几段的，出在最近说过话的那一段 */
  private place(assistantId: string, screenId: string): Place {
    const { router, store } = this.runtime;
    const using = (desktopScreenUsers(this.runtime)[screenId] ?? []).filter((user) => user.assistantId === assistantId).map((user) => user.place);
    const places: Place[] = using.length ? using : [{}, ...store.assistantTopics(assistantId).filter(({ closedAt }) => !closedAt).map(({ id }) => ({ topicId: id }))];
    return places.map((place) => ({ place, at: router.last(assistantId, place)?.at ?? "" })).sort((a, b) => b.at.localeCompare(a.at))[0]!.place;
  }

  /** 用户在和助手的对话里说过这个密码 */
  private told(assistantId: string, password: string): boolean {
    const { router, store } = this.runtime, since = Date.now() - DAY;
    const said = (items: { kind: string }[]) => items.some((item) => item.kind === "user" && String((item as { text?: string }).text ?? "").includes(password));
    return said(router.recentItems(assistantId, undefined, since))
      || store.assistantTopics(assistantId).some((topic) => said(router.recentItems(assistantId, { topicId: topic.id }, since)))
      || store.groups().some((group) => said(router.recentGroupItems(group.id, since)));
  }

  /** 密码库里没有，或者密码变了，才问 */
  private async ask(assistantId: string, screenId: string, url: string, host: string, username: string, password: string, old?: string): Promise<void> {
    const { runtime } = this;
    // 没连上的也照常问，保存时再说
    if (!entryProviders(runtime, assistantId).length && !runtime.plugins.vaultName(assistantId)) return;
    let existing: Pending["existing"];
    const same = (name: string) => !username || name.trim().toLowerCase() === username.toLowerCase();
    // 密码库暂时读不到：照常问，保存时再说
    const candidates = matchingCandidates(await credentialCandidates(runtime, assistantId, host, old ? undefined : username || undefined, url).catch(() => []), url);
    const reader = (id: string) => runtime.plugins.credentialProviders(assistantId, "secret").find((provider) => provider.pluginId === id);
    for (const item of candidates) {
      if (!old && !same(item.username)) continue;
      const provider = reader(item.provider);
      const stored = provider ? await runtime.plugins.callCredential(provider, { id: item.id }).then((value) => value?.password, () => undefined) : undefined;
      if (stored === password && same(item.username)) return;
      // 改密码的页面上没有用户名，按旧密码认是哪一条
      if (!existing && (old ? stored === old || (username && same(item.username)) : true)) existing = { provider: item.provider, id: item.id, username: item.username };
    }
    const name = username || existing?.username || "";
    if ((this.skips()[`${host} ${name}`] ?? 0) >= 2) return;
    // 同一个账号又登录了一次：还是那张卡，换成新的密码
    const open = [...this.pending.values()].find((item) => item.assistantId === assistantId && item.host === host && item.username === name);
    if (open) {
      const changed = open.password !== password, card = runtime.store.card(open.cardId);
      Object.assign(open, { url, password });
      // 正开着的界面重新取一次密码
      if (changed && card) save(runtime, card, {});
      return;
    }
    const entry: Pending = {
      cardId: newId("c-"), assistantId, url, host, username: name, password, ...(existing ? { existing } : {}),
      timer: setTimeout(() => { this.drop(entry); const card = runtime.store.card(entry.cardId); if (card?.status === "open") this.expire(card); }, DAY).unref(),
    };
    this.pending.add(entry);
    try {
      await runtime.router.addCard(assistantId, { id: entry.cardId, owner: { type: "assistant", assistantId }, confirm: { action: LOGIN_SAVE, args: {} }, card: saveCard(entry), status: "open", createdAt: new Date().toISOString() }, this.place(assistantId, screenId));
    } catch (error) { this.drop(entry); throw error; }
  }

  /** 存进密码库；同网站同用户名的更新原来那条。返回给界面看的一句 */
  private async store(assistantId: string, login: { host: string; pageUrl?: string; site: string; username: string; password: string; provider?: string; notes?: string; existing?: string }): Promise<string> {
    const { plugins } = this.runtime, provider = plugins.credentialProviders(assistantId, "save").find((item) => item.pluginId === login.provider);
    if (!provider) {
      const name = plugins.vaultName(assistantId);
      throw new Error(name ? t("{provider}暂时连不上，请稍后再试。", { provider: sendName(name).trimStart() }) : t("密码库没有启用，请到「设置 → 密码」启用后再保存。"));
    }
    const found = await findMatchingCredential(this.runtime, assistantId, provider.pluginId, login.pageUrl, login.host, login.username);
    const id = found?.id ?? login.existing;
    const saved = await plugins.callCredential(provider, {
      ...(id ? { id } : {}),
      name: found?.name || siteNameOf(login.site, login.host),
      uris: found?.uris.length ? found.uris.map(credentialUriText) : [savedUriFor(login.host, login.pageUrl)],
      username: login.username,
      password: login.password,
      ...(login.notes ? { notes: login.notes } : {}),
    }).catch((error) => {
      // 插件的报错多半是技术细节，记在日志里；给用户的话说能做什么
      console.error(`${provider.providerName} 没有保存：${hideSecrets(error, [login.password])}`);
      throw new Error(t("{provider}没有保存成功，请稍后再试。", { provider: sendName(provider.providerName).trimStart() }));
    });
    if (!id && typeof saved?.id !== "string") throw new Error(t("密码库没有返回保存结果。"));
    return id ? t("已更新{provider}里的密码", { provider: sendName(provider.providerName) }) : t("已存进{provider}", { provider: sendName(provider.providerName, false) });
  }

  /** 登录卡上那一行换成存好了 */
  private settle(card: ExpectedLogin, result: string): void {
    const { store, groups, bus } = this.runtime, approval = store.approval(card.approvalId);
    if (!approval?.login?.entry) return;
    const next = { ...approval, login: { ...approval.login, entry: { ...approval.login.entry, saved: true, result } } };
    store.saveApproval(next);
    if (next.groupId) groups.publish(next.groupId);
    bus.emit({ type: "approval", approval: next });
  }
}

