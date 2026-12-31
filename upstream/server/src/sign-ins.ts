// 用别家账号登录过的网站。云桌面看着网页的跳转认出来（desktopd/logins.mjs），这里没有密码；
// 下次要登录这个网站，告诉助手上次用的是哪一家、哪个账号。
import type { SignIn } from "../../shared/types.ts";
import { userDb } from "./db.ts";
import { newId } from "./ids.ts";

const PATH = "system/sign-ins.json", MAX = 500;
const plain = (host: string) => host.toLowerCase().replace(/^www\./, "");

/** 新的在前 */
export function signIns(home: string): SignIn[] {
  const value = userDb(home).read<unknown>(PATH, []);
  return Array.isArray(value) ? value as SignIn[] : [];
}

export const signInFor = (home: string, host: string): SignIn | undefined => signIns(home).find((one) => one.hosts.some((item) => plain(item) === plain(host)));

/** 同一个网站只留最近一次 */
export function rememberSignIn(home: string, { hosts, via, username }: Pick<SignIn, "hosts" | "via" | "username">): void {
  const before = signIns(home), same = (one: SignIn) => one.hosts.some((item) => hosts.some((host) => plain(host) === plain(item)));
  // 这次没认出账号的，还是同一家就沿用上次的
  const name = username || before.find((one) => same(one) && one.via === via)?.username;
  userDb(home).write(PATH, [{ id: newId("si-"), hosts, via, ...(name ? { username: name } : {}), at: new Date().toISOString() }, ...before.filter((one) => !same(one))].slice(0, MAX));
}

export function forgetSignIn(home: string, id: string): void {
  userDb(home).write(PATH, signIns(home).filter((one) => one.id !== id));
}
