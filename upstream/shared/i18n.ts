import { userState } from "./user-state.ts";
import { EN, type PluralTranslation, type TranslationEntry, type TranslationValues } from "./i18n-en.ts";

export type Locale = "zh-CN" | "en";
export type { PluralTranslation, TranslationEntry, TranslationValues };

/** 前端、服务端各自的英文词条在启动时并进来（见 web/src/i18n/en、server/src/i18n/en）。 */
export function addEnglish(entries: Record<string, TranslationEntry>): void {
  Object.assign(EN, entries);
}

export function setLocale(locale: Locale): void {
  userState().locale = locale;
}

export function currentLocale(): Locale {
  return userState().locale;
}

function replaceValues(text: string, values: TranslationValues): string {
  return text.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (whole, key: string) => {
    const value = values[key];
    return value === undefined ? whole : String(value);
  });
}

/** Translate a Chinese source string. Missing English entries intentionally fall back to Chinese. */
export function t(source: string, values: TranslationValues = {}, locale: Locale = currentLocale()): string {
  if (locale === "zh-CN") return replaceValues(source, values);
  const entry: TranslationEntry | undefined = EN[source];
  if (!entry) return replaceValues(source, values);
  if (typeof entry === "string") return replaceValues(entry, values);
  const n = Number(values.n ?? 0);
  const plural = new Intl.PluralRules("en").select(n);
  return replaceValues((plural === "one" ? entry.one : entry.other), values);
}

/**
 * 同一句中文在不同地方意思不同时用它，比如「收藏」既是页面名（Favorites），又是消息上的按钮（Favorite）。
 * 英文词条登记成「语境|原文」；中文照原文，英文没登记这个语境时退回原文那一条。
 */
export function tIn(context: string, source: string, values: TranslationValues = {}, locale: Locale = currentLocale()): string {
  const key = `${context}|${source}`;
  return locale !== "zh-CN" && EN[key] !== undefined ? t(key, values, locale) : t(source, values, locale);
}

export function localeFromBrowser(languages: readonly string[] = []): Locale {
  // 只看浏览器的首选语言：英文为先、中文排第二的人想要的是英文
  return languages[0]?.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

export function localeName(locale: Locale): string {
  return locale === "en" ? "English" : "中文";
}

/**
 * 名字嵌进中文句子：中文名直接连着写，英文名和前后的汉字之间留一个空格（「给 Hob 发消息」「给服务器发消息」）。
 * tail=false：后面紧跟标点或句子结束，不留后空格。
 */
export function sendName(name: string, tail = true): string {
  // 中英文之间补空格是中文排版的规矩，英文句子里的空格由译文自己带
  if (currentLocale() === "en") return name;
  const latin = (c: string | undefined) => Boolean(c && /[A-Za-z0-9]/.test(c));
  return `${latin(name[0]) ? " " : ""}${name}${tail && latin(name.at(-1)) ? " " : ""}`;
}
