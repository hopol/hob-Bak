// 助手取用过的密钥，从工具结果里抹掉再交给模型。值只在内存里，每个用户各一份。
import { resolve } from "node:path";

/** 太短的值到处都会撞上，不抹 */
const MIN_HIDDEN = 8;
const given = new Map<string, Map<string, string>>();

export function givenSecrets(home: string): Map<string, string> {
  const key = resolve(home), found = given.get(key);
  if (found) return found;
  const made = new Map<string, string>();
  given.set(key, made);
  return made;
}

export function rememberGivenSecret(home: string, value: string, name: string): void {
  if (value.length >= MIN_HIDDEN) givenSecrets(home).set(value, name);
}

/** 没有要抹的就原样返回同一个对象 */
export function hideGivenSecrets<T>(home: string, value: T): T {
  // 长的先换，免得短的先把它拆开
  const secrets = [...givenSecrets(home)].sort(([a], [b]) => b.length - a.length);
  if (!secrets.length) return value;
  const walk = (item: unknown): unknown => {
    if (typeof item === "string") return secrets.reduce((text, [secret, name]) => text.includes(secret) ? text.replaceAll(secret, () => `[密钥「${name}」，值已隐去]`) : text, item);
    if (Array.isArray(item)) { const next = item.map(walk); return next.some((entry, index) => entry !== item[index]) ? next : item; }
    if (!item || typeof item !== "object" || Object.getPrototypeOf(item) !== Object.prototype) return item;
    const next = Object.entries(item).map(([key, entry]) => [key, walk(entry)] as const);
    return next.some(([key, entry]) => entry !== (item as Record<string, unknown>)[key]) ? Object.fromEntries(next) : item;
  };
  return walk(value) as T;
}
