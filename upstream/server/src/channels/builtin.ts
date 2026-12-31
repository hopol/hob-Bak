// 内置的聊天平台。和插件是同一个接口，Hob 里没有按平台名写的分支。
import { discordPlatform } from "./discord.ts";
import { feishuPlatform } from "./feishu.ts";
import { linePlatform } from "./line.ts";
import { messengerPlatform } from "./messenger.ts";
import { slackPlatform } from "./slack.ts";
import { telegramPlatform } from "./telegram.ts";
import { weixinPlatform } from "./weixin.ts";
import { whatsappPlatform } from "./whatsapp.ts";
import type { ChannelPlatform } from "./types.ts";

export const BUILTIN_PLATFORMS: readonly ChannelPlatform[] = [
  telegramPlatform(),
  discordPlatform(),
  slackPlatform(),
  feishuPlatform(),
  weixinPlatform(),
  whatsappPlatform(),
  linePlatform(),
  messengerPlatform(),
];
