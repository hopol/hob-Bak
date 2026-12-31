// 服务方的登录应用：有的服务要先在它那里登记一个应用才能登录。多人用的服务器上由主人登记一次，
// 填在 设置 → 多用户，大家装上插件直接点登录；自己填了编号的用自己的。
// 密钥只在 Hob 里用来换令牌，不进任何人的目录；一个人用的 Hob 没有这一层。
import type { SignInAppView } from "../../shared/accounts.ts";
import { clientDeclaration } from "./plugin-config.ts";
import { OFFICIAL_SOURCE } from "./plugin-sources.ts";
import { readSecrets, writeSecret } from "./secrets.ts";

interface PluginClient { clientId: string; clientSecret?: string; plugins?: string[]; updatedAt?: string }
const KEY = "plugin-clients";
let home: string | undefined;

/** 多人用的服务器启动时叫一次，给的是主人的目录 */
export function sharePluginClients(ownerHome: string | undefined): void { home = ownerHome; }

const read = (): Record<string, PluginClient> => home ? JSON.parse(readSecrets(home)[KEY] || "{}") as Record<string, PluginClient> : {};
const write = (all: Record<string, PluginClient>) => { if (home) writeSecret(home, KEY, Object.keys(all).length ? JSON.stringify(all) : ""); };

interface Listed { id: string; source: string; community?: unknown; manifest: Record<string, unknown> }
/** 官方市场里要先登记应用才能登录的插件，按登录应用归在一起；登记过的带上编号，密钥只说有没有 */
export function signInApps(catalog: Listed[]): SignInAppView[] {
  const all = read(), found = new Map<string, SignInAppView>();
  for (const plugin of catalog) {
    const id = plugin.source === OFFICIAL_SOURCE && !plugin.community ? clientDeclaration(plugin.manifest)?.id : undefined;
    if (!id) continue;
    const app = found.get(id) ?? { id, plugins: [] }, { displayName } = plugin.manifest;
    app.plugins.push({ id: plugin.id, name: typeof displayName === "string" ? displayName : plugin.id, on: !all[id]?.plugins || all[id].plugins.includes(plugin.id) });
    found.set(id, app);
  }
  for (const [id, { clientId, clientSecret, updatedAt }] of Object.entries(all)) found.set(id, { ...(found.get(id) ?? { id, plugins: [] }), clientId, hasSecret: Boolean(clientSecret), ...(updatedAt ? { updatedAt } : {}) });
  return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** plugins 不写就是用到它的都给；密钥不写就留着原来的。填的内容不对返回 false */
export function saveSignInApp(id: string, input: Record<string, unknown>): boolean {
  const all = read(), text = (value: unknown) => typeof value === "string" ? value.trim() : "", clientId = text(input.clientId);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || !clientId) return false;
  const clientSecret = text(input.clientSecret) || (all[id]?.clientId === clientId ? all[id].clientSecret : undefined);
  all[id] = { clientId, ...(clientSecret ? { clientSecret } : {}), ...(Array.isArray(input.plugins) ? { plugins: input.plugins.map(text).filter(Boolean) } : {}), updatedAt: new Date().toISOString() };
  write(all);
  return true;
}

export function removeSignInApp(id: string): void { const all = read(); delete all[id]; write(all); }

/** 装着的插件里用到这个登录应用的 */
export const usesSignInApp = (manifest: unknown, id: string): boolean => { try { return clientDeclaration(manifest)?.id === id; } catch { return false; } };

/**
 * 这个插件能用的登录应用，写成它那两个配置项的值。
 * 只给官方源里、不是社区投稿的插件：插件自己写着去哪里换令牌，别处来的写成自己的地址就能把密钥拿走。
 */
export function sharedClient(plugin: { id: string; source: string; community?: unknown }, manifest: unknown): Record<string, string> | undefined {
  if (!home || plugin.source !== OFFICIAL_SOURCE || plugin.community) return undefined;
  const declared = clientDeclaration(manifest), client = declared && read()[declared.id];
  if (!client || (client.plugins && !client.plugins.includes(plugin.id))) return undefined;
  return { [declared.clientId]: client.clientId, ...(declared.clientSecret && client.clientSecret ? { [declared.clientSecret]: client.clientSecret } : {}) };
}
