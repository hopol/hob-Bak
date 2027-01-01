// 添加服务商时排在前面的几家，和它们拿 Key 的页面。其余的在「更多」里
import { currentLocale } from "./i18n.ts";

export const KEY_PAGES: Record<string, string> = {
  openai: "https://platform.openai.com/api-keys",
  anthropic: "https://console.anthropic.com/settings/keys",
  google: "https://aistudio.google.com/apikey",
  deepseek: "https://platform.deepseek.com/api_keys",
  openrouter: "https://openrouter.ai/keys",
  xai: "https://console.x.ai",
  groq: "https://console.groq.com/keys",
  mistral: "https://console.mistral.ai/api-keys",
  "moonshotai-cn": "https://platform.moonshot.cn/console/api-keys",
  "minimax-cn": "https://platform.minimaxi.com/user-center/basic-information/interface-key",
  "zai-coding-cn": "https://open.bigmodel.cn/usercenter/apikeys",
};
const FIRST = ["openai", "anthropic", "google", "deepseek", "openrouter", "xai"], FIRST_ZH = ["deepseek", "zai-coding-cn", "moonshotai-cn", "minimax-cn", "openai", "anthropic", "google", "openrouter"];

/** 还没添加的内置服务商，常用的在前；popular 是前面那一段有几家。 */
export function rankProviders<T extends { id: string }>(list: T[]): { list: T[]; popular: number } {
  const order = currentLocale() === "zh-CN" ? FIRST_ZH : FIRST;
  const front = order.flatMap((id) => list.filter((one) => one.id === id));
  return { list: [...front, ...list.filter((one) => !front.includes(one))], popular: front.length };
}
