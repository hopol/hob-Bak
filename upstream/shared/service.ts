// 服务方怎么称呼。可以换成另一份，导出的名字不变
import { t } from "./i18n.ts";

/** 现成给用户用的那几样标上是谁给的，单独当标签用 */
export const provided = (): string => t("管理员提供");
/** 有事找谁，接在「请联系」后面 */
export const staff = (): string => t("管理员");
/** 他提供的模型在服务商页上算哪一家 */
export const sharedName = (): string => t("内置模型");
/**
 * 是否允许通过 ChatGPT 账号登录的 Codex。
 * OpenAI 的条款不允许对外提供的商业服务接入用户用 ChatGPT 账号登录的 Codex；自己部署的 Hob 可以用。
 */
export const codexWithChatGpt = true;
/** 还没有模型时，主对话里带他添加服务商、配置模型。模型由服务方提供的不需要。 */
export const setupGuide = true;
