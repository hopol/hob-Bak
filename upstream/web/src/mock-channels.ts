// 聊天渠道的演示数据：三种来路的平台（填令牌、扫码登录、平台推网址）和各种状态的线路。
import type { AssistantSummary, AssistantTopicSummary, CardRecord, ChannelLineView, ChannelLoginResult, ChannelPlatformView, ChannelsView, ChannelTakeoverTopic, GroupItem, GroupSummary, HobEvent, Item, OwnerNodeRef, Routine } from "../../shared/types.ts";
import { ApiError, type HobApi } from "./api.ts";
import { nodeKey } from "./channels-view.ts";

type ChannelApi = Pick<HobApi, "channels" | "testChannel" | "createChannel" | "startChannelLogin" | "pollChannelLogin" | "submitChannelLogin" | "cancelChannelLogin" | "patchChannel" | "deleteChannel" | "regenerateChannelPairing" | "clearChannelOwner" | "bindChannel" | "setChannelPublicUrl">;

export const QR =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 33 33" shape-rendering="crispEdges"><path fill="#ffffff" d="M0 0h33v33H0z"/><path stroke="#111111" d="M2 2.5h7m1 0h2m2 0h1m2 0h2m2 0h1m2 0h7M2 3.5h1m5 0h1m3 0h3m3 0h3m3 0h1m5 0h1M2 4.5h1m1 0h3m1 0h1m1 0h2m3 0h1m3 0h1m1 0h2m1 0h1m1 0h3m1 0h1M2 5.5h1m1 0h3m1 0h1m2 0h1m4 0h2m1 0h4m1 0h1m1 0h3m1 0h1M2 6.5h1m1 0h3m1 0h1m2 0h1m2 0h4m1 0h2m3 0h1m1 0h3m1 0h1M2 7.5h1m5 0h1m1 0h2m1 0h1m1 0h2m1 0h2m2 0h1m1 0h1m5 0h1M2 8.5h7m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h7M11 9.5h1m1 0h1m1 0h1m5 0h2M2 10.5h1m1 0h1m3 0h2m1 0h2m1 0h1m1 0h3m3 0h1m2 0h1m2 0h1m1 0h1M2 11.5h1m2 0h1m1 0h1m2 0h2m3 0h2m1 0h2m1 0h2m1 0h1m4 0h2M2 12.5h1m1 0h1m1 0h1m1 0h3m3 0h5m2 0h2m3 0h3m1 0h1M2 13.5h1m1 0h3m2 0h4m7 0h2m1 0h3m1 0h1M2 14.5h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h3m1 0h3m2 0h2m1 0h2m4 0h1M3 15.5h1m1 0h3m1 0h4m1 0h4m2 0h3m1 0h2m3 0h2M3 16.5h4m1 0h1m2 0h1m2 0h2m1 0h1m1 0h1m1 0h3m2 0h1m3 0h1M2 17.5h2m3 0h1m1 0h2m2 0h1m1 0h2m1 0h1m2 0h2m2 0h2M4 18.5h1m1 0h4m2 0h5m3 0h1m1 0h1m1 0h2m4 0h1M4 19.5h1m7 0h2m3 0h1m1 0h4m1 0h2m2 0h3M2 20.5h2m4 0h1m1 0h1m4 0h4m2 0h1m3 0h1m1 0h1m2 0h1M5 21.5h1m1 0h1m5 0h1m4 0h1m1 0h1m2 0h4M2 22.5h4m1 0h2m6 0h3m4 0h6m1 0h1M10 23.5h2m2 0h2m1 0h2m1 0h1m1 0h1m3 0h3m1 0h1M2 24.5h7m1 0h1m1 0h3m2 0h2m1 0h1m1 0h1m1 0h1m1 0h1m3 0h1M2 25.5h1m5 0h1m2 0h1m1 0h1m1 0h1m1 0h1m2 0h3m3 0h1m2 0h1M2 26.5h1m1 0h3m1 0h1m2 0h1m3 0h1m1 0h1m3 0h7m1 0h2M2 27.5h1m1 0h3m1 0h1m2 0h2m1 0h2m1 0h2m1 0h4m2 0h3m1 0h1M2 28.5h1m1 0h3m1 0h1m1 0h1m5 0h2m1 0h1m3 0h1m1 0h2m2 0h2M2 29.5h1m5 0h1m2 0h1m1 0h3m5 0h1m5 0h1M2 30.5h7m1 0h1m1 0h1m3 0h3m3 0h2m2 0h1m3 0h1"/></svg>';
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export function mockChannels({ db, emit, L, scene }: {
  db: { assistants: AssistantSummary[]; assistantTopics: AssistantTopicSummary[]; groups: GroupSummary[]; routines?: Routine[]; items: Record<string, Item[]>; groupItems: Record<string, GroupItem[]>; cards?: Record<string, CardRecord> };
  emit: (event: HobEvent) => void;
  L: (zh: string, en: string) => string;
  scene: string;
}): ChannelApi {
  const platforms: ChannelPlatformView[] = [
    { id: "telegram", name: "Telegram", threads: true, config: [{ key: "token", title: L("机器人令牌", "Bot token"), description: L("找 @BotFather 新建一个机器人，它会给你。", "Create a bot with @BotFather to get one."), sensitive: true, required: true }] },
    {
      id: "discord", name: "Discord", threads: true,
      config: [
        { key: "token", title: L("机器人令牌", "Bot token"), description: L("在 Discord 开发者后台 Bot 页面重置并复制的令牌", "The token copied after resetting it on the Bot page of the Discord Developer Portal"), sensitive: true, required: true },
        { key: "channelId", title: L("话题频道编号", "Topic channel ID"), description: L("可选。填写服务器文字频道编号后，启用话题的对话会在该频道中使用话题串（Thread）；留空则使用私聊。", "Optional. Enter a server text channel ID to mirror topics as Discord threads there. Leave blank to use DMs.") },
      ],
      setup: L(
        "1. 打开 [Discord 开发者后台](https://discord.com/developers/applications)，点击 **New Application** 创建应用并填写名称。\n2. 进入左侧 **Bot** 页面，点击 **Reset Token** 获取机器人令牌，复制到下方。\n3. 在同一页面找到 **Privileged Gateway Intents**，开启 **Message Content Intent** 并保存（在服务器频道中使用时需要开启；仅私聊时可不开）。\n4. 保存后打开测试结果或线路页中的邀请链接，将机器人添加到所在服务器（Discord 要求至少存在一个共同服务器，才能向机器人发送私信）。\n5. 在 Discord 中私聊该机器人，发送 Hob 显示的配对码。",
        "1. Open the [Discord Developer Portal](https://discord.com/developers/applications), select **New Application**, and give it a name.\n2. Open **Bot** in the left sidebar, select **Reset Token**, and paste the token below.\n3. On the same page under **Privileged Gateway Intents**, turn on **Message Content Intent** and save (required in server channels; optional for DMs only).\n4. After saving, open the invite link shown in the test result or line page to add the bot to a server you are in (Discord requires at least one shared server before you can DM a bot).\n5. Send the pairing code shown in Hob to the bot in a Discord direct message.",
      ),
    },
    {
      id: "slack", name: "Slack", threads: true,
      config: [
        { key: "botToken", title: "Bot Token", description: L("在 OAuth & Permissions 页面安装应用后获取的 Bot User OAuth Token（以 xoxb- 开头）", "The Bot User OAuth Token copied after installing the app on OAuth & Permissions (starts with xoxb-)"), sensitive: true, required: true },
        { key: "appToken", title: "App-Level Token", description: L("在 Basic Information 页面生成的 App-Level Token，需勾选 connections:write（以 xapp- 开头）", "The App-Level Token created on Basic Information with connections:write scope (starts with xapp-)"), sensitive: true, required: true },
      ],
      setup: L(
        "1. 打开[一键创建 Slack 应用](https://api.slack.com/apps?new_app=1)，选择工作区后按提示创建应用（已预填所需权限、事件、斜杠命令与 Socket Mode）。\n2. 进入 **Basic Information → App-Level Tokens**，点击 **Generate Token and Scopes**，勾选 `connections:write` 并生成 **App-Level Token**（`xapp-` 开头）。\n3. 进入 **OAuth & Permissions**，点击 **Install to Workspace** 完成授权，复制 **Bot User OAuth Token**（`xoxb-` 开头）。\n4. 将两个令牌填写到下方并保存。\n5. 在 Slack 侧栏 Apps 中打开该机器人，通过私聊发送 Hob 显示的配对码。",
        "1. Open the [pre-filled Slack app manifest](https://api.slack.com/apps?new_app=1), choose a workspace, and create the app (scopes, events, slash commands, and Socket Mode are already filled in).\n2. Go to **Basic Information → App-Level Tokens**, select **Generate Token and Scopes**, add `connections:write`, and generate an **App-Level Token** (`xapp-`).\n3. Go to **OAuth & Permissions**, select **Install to Workspace**, and copy the **Bot User OAuth Token** (`xoxb-`).\n4. Paste both tokens below and save.\n5. Open the app under Apps in Slack and send it the pairing code shown in Hob in a direct message.",
      ),
    },
    { id: "weixin", name: L("微信", "WeChat"), hasLogin: true, config: [] },
    {
      id: "feishu", name: L("飞书", "Feishu"), hasLogin: true, threads: true, config: [{ key: "appId", title: "App ID" }, { key: "secret", title: "App Secret", sensitive: true }],
      setup: L("1. 打开[飞书开放平台](https://open.feishu.cn/app)，点「创建企业自建应用」。\n2. 进「权限管理」，点「批量导入/导出权限」，把下面这段粘进去：\n\n   ```json\n   {\"scopes\":{\"tenant\":[\"im:message\",\"im:resource\",\"im:chat\"],\"user\":[]}}\n   ```\n\n3. 把 App ID 和 App Secret 抄到下面，点「下一步」。", "1. Open the [Feishu developer console](https://open.feishu.cn/app) and create a custom app.\n2. Under Permissions, select Batch import and paste this:\n\n   ```json\n   {\"scopes\":{\"tenant\":[\"im:message\",\"im:resource\",\"im:chat\"],\"user\":[]}}\n   ```\n\n3. Copy the App ID and App Secret into the fields below, then select Next."),
    },
    {
      id: "whatsapp", name: "WhatsApp",
      config: [
        { key: "phoneNumberId", title: "Phone number ID", description: L("在 Meta for Developers 的 WhatsApp API Setup 页面获取。", "Found on the WhatsApp API Setup page in Meta for Developers."), required: true },
        { key: "token", title: "System User token", description: L("填写长期 System User access token，请勿使用临时测试令牌。", "Enter a long-lived System User access token rather than a temporary test token."), sensitive: true, required: true },
        { key: "appSecret", title: "App Secret", description: L("在 Meta for Developers 的应用设置 → 基本设置中获取。", "Found under App Settings → Basic in Meta for Developers."), sensitive: true, required: true },
      ],
      setup: L(
        "1. 打开 [Meta for Developers](https://developers.facebook.com/apps)，创建或选择一个应用，并添加 **WhatsApp** 产品。\n2. 在 **WhatsApp → API Setup** 复制 **Phone number ID**；在 **Business Settings → Users → System Users** 创建 System User，授予 WhatsApp 资产权限并生成长期 **System User access token**。\n3. 在 **应用设置 → 基本设置** 复制 **App Secret**，将三项填写到下方并保存。\n4. 保存后复制线路页显示的 Callback URL 和验证令牌，在 Meta 的 **WhatsApp → Configuration → Webhook** 中填写并订阅 `messages`。没有公网 HTTPS 地址时，请先在「设置 → 渠道」填写「Hob 的网址」。",
        "1. Open [Meta for Developers](https://developers.facebook.com/apps), create or choose an app, and add the **WhatsApp** product.\n2. Copy the **Phone number ID** from **WhatsApp → API Setup**. Under **Business Settings → Users → System Users**, create a System User with WhatsApp asset access and generate a long-lived **System User access token**.\n3. Copy the **App Secret** from **App Settings → Basic**, then paste all three values below and save.\n4. After saving, copy the Callback URL and verify token shown on the line page into Meta under **WhatsApp → Configuration → Webhook**, and subscribe to `messages`. If Hob doesn't have a public HTTPS address yet, set Hob's URL under Settings → Channels first.",
      ),
    },
    {
      id: "line", name: "LINE",
      config: [
        { key: "token", title: "Channel access token", description: L("在 LINE Developers Console 的 Messaging API 页面签发。", "Issued on the Messaging API tab in the LINE Developers Console."), sensitive: true, required: true },
        { key: "secret", title: "Channel secret", description: L("在 LINE Developers Console 的 Basic settings 页面复制。", "Copied from the Basic settings tab in the LINE Developers Console."), sensitive: true, required: true },
      ],
      setup: L(
        "1. 打开 [LINE Developers Console](https://developers.line.biz/console/)，创建 Provider 和 Messaging API channel。\n2. 在 **Basic settings** 复制 **Channel secret**；在 **Messaging API → Channel access token** 点击 Issue，复制长期 **Channel access token**。\n3. 将两项填写到下方并保存。没有公网 HTTPS 地址时，请先在「设置 → 渠道」填写「Hob 的网址」。\n4. 保存后 Hob 会自动登记 Webhook URL 并测试连通性；请在 LINE Developers Console 确认 **Use webhook** 已开启。",
        "1. Open the [LINE Developers Console](https://developers.line.biz/console/), then create a Provider and a Messaging API channel.\n2. Copy the **Channel secret** under **Basic settings**, then select Issue under **Messaging API → Channel access token** to copy a long-lived **Channel access token**.\n3. Paste both values below and save. If Hob doesn't have a public HTTPS address yet, set Hob's URL under Settings → Channels first.\n4. After saving, Hob registers the Webhook URL automatically and tests connectivity. Confirm **Use webhook** is turned on in the LINE Developers Console.",
      ),
    },
    {
      id: "messenger", name: "Messenger",
      config: [
        { key: "pageToken", title: "Page access token", description: L("在 Meta for Developers 的 Messenger 设置中为 Page 生成。", "Generated for your Page under Messenger settings in Meta for Developers."), sensitive: true, required: true },
        { key: "appSecret", title: "App Secret", description: L("在 Meta for Developers 的应用设置 → 基本设置中获取。", "Found under App Settings → Basic in Meta for Developers."), sensitive: true, required: true },
      ],
      setup: L(
        "1. 打开 [Meta for Developers](https://developers.facebook.com/apps)，创建或选择一个应用，添加 **Messenger** 产品，并将 Page 连接到应用。\n2. 在 **Messenger → Settings** 为该 Page 生成 **Page access token**；在 **应用设置 → 基本设置** 复制 **App Secret**，将两项填写到下方并保存。\n3. 保存后复制线路页显示的 Callback URL 和验证令牌，在 Meta 的 **Webhooks** 中为该 Page 填写并订阅 `messages` 和 `messaging_postbacks`。没有公网 HTTPS 地址时，请先在「设置 → 渠道」填写「Hob 的网址」。",
        "1. Open [Meta for Developers](https://developers.facebook.com/apps), create or choose an app, add the **Messenger** product, and connect your Page.\n2. Generate a **Page access token** for the Page under **Messenger → Settings**, copy the **App Secret** under **App Settings → Basic**, then paste both below and save.\n3. After saving, copy the Callback URL and verify token from the line page into Meta **Webhooks** for this Page and subscribe to `messages` and `messaging_postbacks`. If Hob doesn't have a public HTTPS address yet, set Hob's URL under Settings → Channels first.",
      ),
    },
  ];
  const me = { userId: "10086", name: L("小林", "Sam"), chatId: "10086" };
  const pairing = () => ({ code: "7K4M9P2X", expiresAt: minutesAgo(-23 * 60), url: "https://chat.example.test/hob_inbox_bot?start=7K4M9P2X", qrSvg: QR });
  let publicUrl: string | undefined = "https://hob.example.test";
  const lines: ChannelLineView[] = [
    { id: "ln-ok", platform: "telegram", config: {}, secrets: { token: true }, botName: "@hob_planner_bot", owner: me, node: { kind: "assistant", assistantId: db.assistants.some((item) => item.id === "planner") ? "planner" : "page" }, createdAt: minutesAgo(9000), threads: true, status: { state: "online", notes: [L("机器人未开启话题模式，所有话题显示在同一个聊天中，发送 /topics 可切换。", "Topics are off for this bot, so they share one chat. Switch with /topics.")] } },
    { id: "ln-down", platform: "weixin", config: {}, secrets: {}, botName: L("微信小助手", "WeChat helper"), owner: me, node: { kind: "assistant", assistantId: "hob" }, createdAt: minutesAgo(4000), waiting: 2, status: { state: "error", detail: L("微信登录已失效，请在「设置 → 渠道」中重新登录。", "The sign-in expired. Sign in again.") } },
    { id: "ln-hook", platform: "feishu", config: { appId: "cli_demo" }, secrets: { secret: true }, botName: L("家里的机器人", "Home bot"), owner: me, ...(db.groups.some((item) => item.id === "g-home") ? { node: { kind: "group", groupId: "g-home" } } : {}), createdAt: minutesAgo(3000), threads: true, webhook: "https://hob.example.test/api/channels/hook/ln-hook", status: { state: "online" } },
    { id: "ln-discord", platform: "discord", config: {}, secrets: { token: true }, botName: "@hob_studio_bot", owner: me, createdAt: minutesAgo(2000), threads: true, status: { state: "online" } },
    { id: "ln-slack", platform: "slack", config: {}, secrets: { botToken: true, appToken: true }, botName: "@hob_workspace", owner: me, createdAt: minutesAgo(1500), threads: true, status: { state: "online" } },
    { id: "ln-wa", platform: "whatsapp", config: { phoneNumberId: "100200300400" }, secrets: { token: true, appSecret: true }, botName: "Hob Cloud", owner: me, createdAt: minutesAgo(900), webhook: "https://hob.example.test/api/channels/hook/ln-wa", status: { state: "online" } },
    { id: "ln-line", platform: "line", config: {}, secrets: { token: true, secret: true }, botName: "Hob LINE", owner: me, createdAt: minutesAgo(600), webhook: "https://hob.example.test/api/channels/hook/ln-line", status: { state: "online" } },
    { id: "ln-msgr", platform: "messenger", config: {}, secrets: { pageToken: true, appSecret: true }, botName: "Hob Page", owner: me, createdAt: minutesAgo(300), webhook: "https://hob.example.test/api/channels/hook/ln-msgr", status: { state: "online" } },
    { id: "ln-new", platform: "telegram", config: {}, secrets: { token: true }, botName: "@hob_inbox_bot", pairing: pairing(), createdAt: minutesAgo(1), status: { state: "online" } },
  ];
  const logins = new Map<string, { platform: string; lineId?: string; polls: number; card?: string }>();
  // 接入卡演示里「已经建好、还在连」的那条线路
  if (scene === "setup-cards") {
    delete lines.find((line) => line.id === "ln-down")!.node;
    lines.push({ id: "ln-setup", platform: "weixin", config: {}, secrets: {}, botName: L("微信助手", "WeChat bot"), owner: me, node: { kind: "assistant", assistantId: "hob" }, createdAt: minutesAgo(1), status: { state: "connecting" } });
  }
  /** 接入卡做到了哪一步，写回卡片 */
  const onCard = (id: string, patch: { line: string; botName?: string; outcome?: "joined" }) => {
    const card = db.cards![id]!;
    if (card.setup?.kind !== "channel") return;
    Object.assign(card, { version: (card.version ?? 1) + 1, setup: { ...card.setup, ...patch }, ...(patch.outcome ? { status: "done" } : {}) });
    emit({ type: "card", card: structuredClone(card) });
  };
  const nodeOf = (card?: string) => {
    const setup = card ? db.cards?.[card]?.setup : undefined;
    return setup?.kind === "channel" ? { node: setup.node } : {};
  };
  const find = (id: string) => {
    const line = lines.find((item) => item.id === id);
    if (!line) throw new ApiError(404, L("线路不存在。", "This line no longer exists."));
    return line;
  };

  const badges = (publish: boolean) => {
    const badge = (node: OwnerNodeRef, parent?: OwnerNodeRef) => {
      const of = (key: OwnerNodeRef) => lines.find((line) => line.node && nodeKey(line.node) === nodeKey(key)), above = parent && of(parent), line = above ?? of(node);
      return line && { platform: line.platform, lineId: line.id, ...(above ? { follow: true as const } : {}) };
    };
    for (const item of db.assistants) { item.channel = badge({ kind: "assistant", assistantId: item.id }); if (publish) emit({ type: "assistant", assistant: { ...item } }); }
    for (const item of db.assistantTopics) { item.channel = badge({ kind: "assistantTopic", assistantId: item.assistantId, topicId: item.id }, { kind: "assistant", assistantId: item.assistantId }); if (publish) emit({ type: "assistant_topic", topic: { ...item } }); }
    for (const item of db.groups) { item.channel = item.parentId ? badge({ kind: "groupTopic", topicId: item.id }, { kind: "group", groupId: item.parentId }) : badge({ kind: "group", groupId: item.id }); if (publish) emit({ type: "group", group: { ...item } }); }
  };
  const changed = (line: ChannelLineView) => { badges(true); return { line: structuredClone(line) }; };
  const view = (): ChannelsView => structuredClone({ ...(publicUrl ? { publicUrl } : {}), baseUrl: publicUrl ?? "https://hob.example.test", platforms, lines });

  const said: Item[] = [
    {
      kind: "user",
      id: "cv-1",
      at: minutesAgo(14),
      text: L(
        "下周三下午我有两个会撞在一起了，帮我看看怎么挪最省事，顺便把要提前准备的材料列一张小清单给我。",
        "Two meetings overlap next Wednesday afternoon. Help me find the easiest way to shift them and list what to prepare.",
      ),
      via: "telegram",
    },
    {
      kind: "assistant",
      id: "cv-2",
      at: minutesAgo(13),
      text: L(
        "看过了你的日程：14:00 的季度复盘人最多，建议不动；14:30 的供应商对账只有双方，往后挪到 16:00 最稳妥，中间还能留半小时整理纪要。\n\n下面这张卡片里列好了改期前需要确认的三件事：",
        "Reviewed your calendar: keep the 14:00 quarterly review and move the 14:30 vendor sync to 16:00, leaving 30 minutes for notes.\n\nHere is a checklist of three items to confirm before rescheduling:",
      ) +
        "\n\n" +
        [
          `<card title="${L("下周三改期核对", "Wednesday reschedule check")}" subtitle="${L("日程统筹 · 14:30 → 16:00", "Planner · 14:30 → 16:00")}" badge="${L("待确认", "Review")}">`,
          `<stat label="${L("冲突时段", "Overlap")}" value="14:30–15:30" />`,
          `<text>${L("1. 通知对方把对账改到 16:00\n2. 导出上月对账单 PDF\n3. 提前 15 分钟发会议链接", "1. Confirm 16:00 with the vendor\n2. Export last month's statement PDF\n3. Send the meeting link 15 minutes early")}</text>`,
          "</card>",
        ].join("\n"),
      via: "telegram",
    },
    {
      kind: "assistant",
      id: "cv-3",
      at: minutesAgo(10),
      text: [
        `<card title="${L("会议室已预留", "Room reserved")}" subtitle="${L("3 楼东侧 · 16:00–17:00", "3F East · 16:00–17:00")}" badge="${L("已完成", "Done")}" tone="success">`,
        `<text>${L("已同步更新日历并附带对账清单链接。", "Calendar updated with the statement checklist link.")}</text>`,
        "</card>",
      ].join("\n"),
      via: "telegram",
    },
    { kind: "user", id: "cv-4", at: minutesAgo(6), text: L("好", "OK"), via: "weixin" },
    { kind: "assistant", id: "cv-5", at: minutesAgo(5), text: L("收到", "Got it"), via: "weixin" },
  ];
  // README 那张图：八个平台都接好，每个接一个助手或群，两种语言各自把当地常用的排在前面
  if (scene === "readme-site-channels") {
    const nodes: [OwnerNodeRef, string][] = [...db.assistants.map((item): [OwnerNodeRef, string] => [{ kind: "assistant", assistantId: item.id }, item.name]), ...db.groups.map((item): [OwnerNodeRef, string] => [{ kind: "group", groupId: item.id }, item.name])];
    const order = L("weixin feishu telegram discord slack whatsapp line messenger", "telegram slack whatsapp discord line messenger weixin feishu").split(" ");
    lines.splice(0, lines.length, ...order.map((platform, i): ChannelLineView => ({ ...lines.find((line) => line.platform === platform)!, waiting: undefined, botName: i ? `Hob ${nodes[i]![1]}` : L("Hob", "@sam_hob_bot"), node: nodes[i]![0], status: { state: "online" } })));
  }
  if (scene.startsWith("channels-")) {
    badges(false);
    for (const item of db.routines ?? []) if (item.id === "r-morning") item.channel = "ln-ok";
    if (scene === "channels-via") db.items.planner = said;
    else for (const key of ["planner", "planner@tp-move"]) for (const item of db.items[key] ?? []) if (item.kind === "user" || item.kind === "assistant") item.via = "telegram";
    for (const item of (db.groupItems["g-home"] ?? []).slice(-4)) if (item.kind === "user" || item.kind === "assistant") item.via = "feishu";
  }

  const qrStep = (sessionId: string, name = platforms.find((item) => item.id === logins.get(sessionId)!.platform)!.name): ChannelLoginResult => ({ sessionId, step: { kind: "qr", qrSvg: QR, message: L(`用手机上的${name}扫这个二维码`, `Scan this code with ${name} on your phone`) } });
  /** 登录登好了：线路在了，从接入卡来的话卡也完成了 */
  const signedIn = (sessionId: string): ChannelLoginResult => {
    const { platform, lineId, card } = logins.get(sessionId)!;
    const line: ChannelLineView = lineId ? find(lineId) : { id: `ln-${lines.length}`, platform, config: {}, secrets: {}, owner: me, createdAt: minutesAgo(0), status: { state: "online" } };
    line.status = { state: "online" };
    delete line.waiting;
    if (!lineId) lines.push(Object.assign(line, nodeOf(card), card ? { botName: L("新机器人", "New bot") } : {}));
    if (card) onCard(card, { line: line.id, botName: line.botName, outcome: "joined" });
    return { sessionId, step: { kind: "done" }, ...changed(line) };
  };
  return {
    channels: async () => view(),
    testChannel: async () => ({ ok: true, botName: "@hob_demo_bot" }),
    createChannel: async ({ platform, values, botName, card }) => {
      const fields = platforms.find((item) => item.id === platform)!.config;
      const line: ChannelLineView = {
        id: `ln-${lines.length}`, platform, botName: botName ?? "@hob_demo_bot", pairing: pairing(), createdAt: minutesAgo(0), status: { state: "online" },
        ...nodeOf(card),
        config: Object.fromEntries(fields.filter((field) => !field.sensitive).map((field) => [field.key, values[field.key] ?? ""])), secrets: Object.fromEntries(fields.filter((field) => field.sensitive).map((field) => [field.key, true])),
      };
      lines.push(line);
      if (card) onCard(card, { line: line.id });
      return changed(line);
    },
    startChannelLogin: async ({ platform, lineId, card, again, values }) => {
      // 演示 channel-expired：这张卡发出太久了，要点「重新开始」才给新的二维码
      if (!again && card?.endsWith("channel-expired")) throw new ApiError(410, L("二维码已过期，请点击「重新开始」。", "This QR code has expired. Select Start over."));
      const same = card && !again && !Object.keys(values ?? {}).length ? [...logins].find(([, login]) => login.card === card)?.[0] : undefined;
      if (same) return qrStep(same);
      const sessionId = `login-${logins.size}`;
      logins.set(sessionId, { platform: platform ?? find(lineId!).platform, lineId, card, polls: 0 });
      // 自己填的应用不用再扫码
      return Object.keys(values ?? {}).length ? signedIn(sessionId) : qrStep(sessionId);
    },
    pollChannelLogin: async (sessionId) => {
      const login = logins.get(sessionId)!;
      return (login.polls += 1) < 3 ? qrStep(sessionId) : { sessionId, step: { kind: "code", message: L("手机上显示了一串数字，填到这里", "Enter the digits shown on your phone"), needsInput: { key: "code", label: L("验证码", "Code") } } };
    },
    submitChannelLogin: async (sessionId) => signedIn(sessionId),
    cancelChannelLogin: async () => ({ ok: true }),
    patchChannel: async (id, { disabled, name }) => {
      const line = find(id);
      if (name !== undefined) line.name = name.trim() || undefined;
      if (disabled !== undefined) Object.assign(line, { disabled: disabled || undefined, status: { state: disabled ? "disabled" : "online" } });
      return changed(line);
    },
    deleteChannel: async (id) => {
      lines.splice(lines.indexOf(find(id)), 1);
      badges(true);
      return { ok: true };
    },
    regenerateChannelPairing: async (id) => changed(Object.assign(find(id), { pairing: pairing() })),
    clearChannelOwner: async (id) => changed(Object.assign(find(id), { owner: undefined, pairing: pairing() })),
    bindChannel: async (id, { node, takeover }) => {
      const line = find(id);
      const below: ChannelTakeoverTopic[] = lines.filter((item) => item !== line).flatMap(({ id: lineId, platform, botName, node: own }) => {
        if (own?.kind === "assistantTopic" && node?.kind === "assistant" && own.assistantId === node.assistantId) return [{ node: own, topicId: own.topicId, name: db.assistantTopics.find((item) => item.id === own.topicId)?.name ?? own.topicId, lineId, platform, botName }];
        const topic = own?.kind === "groupTopic" && node?.kind === "group" ? db.groups.find((item) => item.id === own.topicId && item.parentId === node.groupId) : undefined;
        return own && topic ? [{ node: own, topicId: topic.id, name: topic.name, lineId, platform, botName }] : [];
      });
      if (below.length && !takeover) throw new ApiError(409, L("下面的话题已经接了线路。", "Topics below already have their own lines."), { takeover: below });
      for (const { lineId } of below) delete find(lineId).node;
      line.node = node ?? undefined;
      return changed(line);
    },
    setChannelPublicUrl: async (url) => {
      publicUrl = url || undefined;
      return view();
    },
  };
}
