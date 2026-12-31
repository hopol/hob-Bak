// 演示数据：官网截图用的一套（?mock=1&scene=readme-site-*）。几个助手、几件日常的事，中英文各一份。
import type { Approval, AssistantSummary, CardRecord, Delegation, GroupItem, GroupSummary, Item, Job, Routine } from "../../shared/types.ts";

export const SITE_SCENES = ["readme-site-chat", "readme-site-live", "readme-site-desktop", "readme-site-home", "readme-site-cards", "readme-site-phone", "readme-site-channels", "readme-site-agent"] as const;

type SiteDb = {
  assistants: AssistantSummary[]; groups: GroupSummary[]; groupItems: Record<string, GroupItem[]>; items: Record<string, Item[]>;
  jobs: Record<string, Job>; approvals: Record<string, Approval>; delegations: Record<string, Delegation>; cards: Record<string, CardRecord>; routines: Routine[]; siteScript?: { items: Item[]; job: Job; approval: Approval };
};

export function applySiteDemo(scene: string, db: SiteDb, L: (zh: string, en: string) => string, at: (days: number, h: number, m?: number) => string, ago: (minutes: number) => string) {
  const cast: [string, string, string, string, string, string, boolean][] = [
    ["hob", "Hob", L("主助手", "Main assistant"), "hob", L("回信草稿已写好，等你确认。", "The reply is drafted and waiting for you."), ago(1), true],
    ["page", L("写作", "Writing"), L("邮件、通讯和文章", "Emails, newsletters, articles"), "page", L("本周通讯的初稿写好了，共 640 字。", "This week's newsletter draft is ready, 640 words."), ago(12), true],
    ["travel", L("旅行", "Travel"), L("行程、机票和酒店", "Trips, flights and hotels"), "bag", L("往返机票降到 ¥1,280，比上周少 ¥210。", "Return flights are down to $184, $31 less than last week."), ago(34), true],
    ["bird", L("研究", "Research"), L("比较产品，跟踪行业动态", "Comparisons and industry news"), "f-scope1:blue", L("三款投影仪比较完了，推荐第二款。", "Compared three projectors. I'd go with the second."), at(0, 9, 5), false],
    ["coin", L("记账", "Budget"), L("账单和预算", "Bills and budgets"), "f-scope1:green", L("上个月支出比预算少 12%。", "Last month came in 12% under budget."), at(1, 21, 10), false],
    ["house", L("家务", "Household"), L("缴费、维修和提醒", "Bills, repairs, reminders"), "f-photo1:orange", L("净水器滤芯已下单，周四送到。", "Water filter ordered. It arrives Thursday."), at(1, 18, 20), false],
  ];
  const base = db.assistants.find((a) => a.id === "hob")!, apps = db.items.hob!;
  const agentJobs = Object.values(db.jobs).filter((job) => job.agent), agentAsk = db.approvals["ap-agent"];
  db.assistants.splice(0, db.assistants.length, ...cast.map(([id, name, duty, sprite, text, when, pinned]): AssistantSummary => ({
    ...base, id, name, duty, sprite: sprite as AssistantSummary["sprite"], primary: id === "hob", pinned, hidden: false, notify: true, last: { text, at: when }, unread: id === "travel" ? 1 : 0, busy: false, activity: null, todos: undefined,
    suggestions: { hob: undefined, page: [L("把标题改得更具体一些", "Make the headline more specific")], travel: [L("降到 ¥1,200 以下时告诉我", "Tell me when it drops below $170")], bird: [L("第二款有哪些常见问题？", "What do owners complain about most?")] }[id],
  })));
  // 「渠道」那张图里有两个群也接着机器人，别的场景只有助手
  db.groups.splice(0, db.groups.length, ...(scene === "readme-site-channels" ? ([["g-launch", L("新品发布", "Product launch")], ["g-trip", L("周末露营", "Camping weekend")]] as const).map(([id, name]): GroupSummary => ({ id, name, purpose: name, ownerId: "hob", members: ["hob", "page"], createdAt: at(9, 10), unread: 0, busy: [] })) : []));
  for (const map of [db.groupItems, db.items, db.jobs, db.approvals, db.delegations]) for (const key of Object.keys(map)) delete map[key];

  const job = (id: string, assistantId: string, title: string, minutes: number, patch: Partial<Job>): Job => (db.jobs[id] = {
    id, assistantId, title, instruction: title, status: "running", createdAt: ago(minutes), startedAt: ago(minutes), stats: { reads: 6, commands: 2, edits: 1 }, activity: [], ...patch,
  });
  job("t-quotes", "hob", L("比较三份摄影报价", "Compare the photography quotes"), 7, { status: "done", endedAt: ago(3), durationMs: 240_000, summary: L("三份报价已按同样的条件比较。", "Compared all three quotes on the same terms.") });
  job("t-bills", "hob", L("下载今年的电费账单", "Download this year's power bills"), 3, { activity: [{ at: ago(1), verb: "读", text: L("账单记录 · 第 1 页", "Billing history, page 1") }] });
  if (scene === "readme-site-home") {
    job("t-projector", "bird", L("整理投影仪的用户评价", "Sum up projector reviews"), 6, { activity: [{ at: ago(1), verb: "搜", text: L("投影仪 白天亮度 评价", "projector daylight brightness reviews") }] });
    job("t-receipts", "coin", L("归类 11 月的票据", "Sort November's receipts"), 9, { activity: [{ at: ago(2), verb: "读", text: L("票据/11 月", "receipts/november") }] });
  }

  const asst = (id: string, when: string, text: string, routine?: { id: string; name: string }): Item => ({ kind: "assistant", id, at: when, text, ...(routine ? { routine } : {}) });
  db.approvals["ap-reply"] = {
    id: "ap-reply", assistantId: "hob", status: "pending", source: "router", createdAt: ago(1),
    title: L("回复林野影像，预约周四下午通话？", "Reply to Northlight and set up a call for Thursday afternoon?"), detail: L("回信草稿已写好，你同意后才会发送。", "The reply is drafted. It goes out only after you approve."),
    options: [{ key: "A", label: L("发送", "Send") }, { key: "B", label: L("暂不发送", "Not now") }, { key: "C", label: L("以后这类邮件直接发送", "Always send replies like this"), always: true }],
  };
  db.approvals["ap-news"] = {
    id: "ap-news", assistantId: "page", status: "pending", source: "router", createdAt: ago(12),
    title: L("今天发出本周的通讯吗？", "Send this week's newsletter today?"), detail: L("共 640 字，收件人 1,204 位。", "640 words, 1,204 subscribers."),
    options: [{ key: "A", label: L("发送", "Send") }, { key: "B", label: L("我先看一遍", "Let me read it first") }],
  };
  db.routines.splice(0, db.routines.length, ...([
    ["r-brief", "hob", L("早报", "Morning brief"), "30 7 * * *", 7, 30, true], ["r-inbox", "hob", L("整理收件箱", "Sort the inbox"), "0 9 * * *", 9, 0, true], ["r-flight", "travel", L("查看机票价格", "Check flight prices"), "0 12 * * *", 12, 0, false],
    ["r-shop", "coin", L("核对店铺订单", "Check shop orders"), "0 17 * * *", 17, 0, false], ["r-lock", "house", L("提醒倒垃圾", "Bin day reminder"), "30 20 * * *", 20, 30, false],
  ] as const).map(([id, assistantId, name, cron, h, m, ran]): Routine => ({ id, assistantId, name, instruction: name, schedules: [cron], active: true, createdAt: at(20, 10), runs: ran ? [{ jobId: "t-quotes", at: at(0, h, m), status: "done" }] : [] })));

  // 手机屏幕窄，表格放不下，只留结论
  const phone = (globalThis.innerWidth ?? 1280) < 500;
  const table = L("\n\n| 摄影师 | 报价 | 修图 | 交片时间 |\n| --- | --- | --- | --- |\n| **林野影像** | ¥4,800 | 已包含 | 当天出初片 |\n| 白日工作室 | ¥4,200 | 每张 ¥60 | 5 天 |\n| 远山摄影 | ¥6,500 | 已包含 | 7 天 |",
    "\n\n| Photographer | Quote | Retouching | Delivery |\n| --- | --- | --- | --- |\n| **Northlight Studio** | $960 | Included | Same-day previews |\n| Day & Field | $780 | $15 per photo | 5 days |\n| Harbor Photo | $1,300 | Included | 7 days |");
  const quotes: Item[] = [
    { kind: "user", id: "s-1", at: ago(8), text: L("下个月的新品发布要请一位摄影师，三家的报价都在邮箱里。帮我比较一下，选一家。", "I need a photographer for next month's launch. Three quotes are in my inbox. Compare them and pick one.") },
    ...(phone ? [] : [asst("s-2", ago(7), L("好，我先读完三封邮件和附件，再按同样的条件比较。", "I'll read all three emails and their attachments, then compare them on the same terms."))]),
    { kind: "job", id: "s-3", at: ago(7), jobId: "t-quotes" },
    asst("s-4", ago(2), L("建议选**林野影像**：价格居中，当天就能拿到初片，修图也包含在内。白日工作室加上修图费后反而更贵。", "Go with **Northlight Studio**. It's mid-priced, sends previews the same day and includes retouching. Day & Field ends up costing more once you add retouching.") + (phone ? "" : table)),
    { kind: "question", id: "s-5", at: ago(1), approvalId: "ap-reply" },
  ];
  const brief: Item[] = [
    asst("b-1", at(0, 7, 30), L(
      "早上好，今天有三件事：\n\n1. **10:30** 和设计组确认首页，会议链接在日历里。\n2. **体检预约**今天 18:00 截止，周六上午还有两个空位。\n3. **15:00 后有雨**，接孩子时记得带伞。\n\n昨晚交代的电费账单已经下载好，存进了「家庭」文件夹。",
      "Good morning. Three things today:\n\n1. **10:30** Homepage review with the design team. The link is in your calendar.\n2. **Your check-up** has to be booked by 6 pm. Two slots are left on Saturday morning.\n3. **Rain after 3 pm.** Take an umbrella for the school run.\n\nThe power bills you asked for last night are in the Household folder.",
    ), { id: "r-brief", name: L("早报", "Morning brief") }),
    { kind: "user", id: "b-2", at: at(0, 7, 41), text: L("体检约周六九点。", "Book the check-up for 9 on Saturday.") },
    asst("b-3", at(0, 7, 43), L("约好了：周六 9:00，已加入日历。周五晚上我会提醒你空腹。", "Booked for Saturday at 9:00 and added to your calendar. I'll remind you on Friday evening not to eat after 10.")),
  ];
  const bills: Item[] = [
    { kind: "user", id: "d-1", at: ago(4), text: L("登录电力公司的网站，把今年的账单都下载下来。", "Sign in to the power company's site and download all of this year's bills.") },
    asst("d-2", ago(3), L("正在云桌面里打开。登录前会先请你批准，密码由 Hob 填写，我看不到。", "Opening it on the cloud desktop. You approve the sign-in first, and Hob fills in the password without showing it to me.")),
    { kind: "job", id: "d-3", at: ago(3), jobId: "t-bills" },
  ];
  db.items.hob = scene === "readme-site-desktop" ? bills : scene === "readme-site-phone" ? brief : quotes;
  // 应用那一段只换助手和定时任务，对话还是「做一个打卡页」
  if (scene === "readme-apps") {
    db.items.hob = apps;
    for (const id of Object.keys(db.jobs)) delete db.jobs[id];
    delete db.approvals["ap-reply"];
    db.assistants[0]!.last = { text: L("打卡页做好了，会一直开着。", "The check-in page is ready and stays up."), at: at(3, 21, 40) };
  }
  if (scene === "readme-site-cards") {
    for (const id of Object.keys(db.jobs)) delete db.jobs[id];
    delete db.approvals["ap-reply"];
    db.assistants[0]!.last = { text: L("找到两家还有位置的餐厅。", "Two places still have a table for 12."), at: ago(1) };
    db.cards["c-places"] = {
      id: "c-places", owner: { type: "assistant", assistantId: "hob" }, status: "open", createdAt: ago(3),
      card: { schema: "2.0", header: { title: L("还有 12 人位置的餐厅", "Places with a table for 12") }, body: { elements: [{
        tag: "table",
        columns: [{ name: "place", display_name: L("餐厅", "Restaurant") }, { name: "price", display_name: L("人均", "Per person") }, { name: "walk", display_name: L("离公司", "From the office") }, { name: "room", display_name: L("包间", "Private room") }],
        rows: [
          { place: L("南巷家常菜", "Oak & Olive"), price: L("¥138", "$42"), walk: L("步行 6 分钟", "6 min walk"), room: L("有", "Yes") },
          { place: L("云麓小馆", "The Garden Room"), price: L("¥168", "$55"), walk: L("步行 14 分钟", "14 min walk"), room: L("有", "Yes") },
          { place: L("河岸烧烤", "Riverside Grill"), price: L("¥120", "$38"), walk: L("车程 10 分钟", "10 min drive"), room: L("没有", "No") },
        ],
      }] } },
    } as CardRecord;
    db.approvals["ap-dinner"] = {
      id: "ap-dinner", assistantId: "hob", status: "pending", source: "router", createdAt: ago(1), options: [],
      title: L("订位前确认三项", "Three things before I book"),
      questions: [
        { title: L("订哪一家", "Which one"), options: [{ key: "A", label: L("南巷家常菜，近，有包间", "Oak & Olive: close by, private room") }, { key: "B", label: L("云麓小馆，菜式更多", "The Garden Room: bigger menu") }], recommended: "A" },
        { title: L("给餐厅的备注", "Note for the restaurant"), options: [], input: "text", placeholder: L("例如：两位吃素", "e.g. two vegetarians") },
        { title: L("日期", "Date"), options: [], input: "date", placeholder: L("选择日期", "Choose a date") },
      ],
    };
    db.items.hob = [
      { kind: "user", id: "c-1", at: ago(4), text: L("帮我订一次团队聚餐，12 个人。", "Book a team dinner for 12.") },
      { kind: "card", id: "c-2", at: ago(3), cardId: "c-places" },
      { kind: "question", id: "c-3", at: ago(1), approvalId: "ap-dinner" },
    ];
  }
  // 任务交给电脑上的编程助手：对话和任务用 mock.ts 里「job-agent-ask」那一份
  if (scene === "readme-site-agent") {
    for (const id of Object.keys(db.jobs)) delete db.jobs[id];
    delete db.approvals["ap-reply"];
    for (const job of agentJobs) db.jobs[job.id] = job;
    if (agentAsk) db.approvals[agentAsk.id] = agentAsk;
    db.items.hob = apps;
    db.assistants[0]!.last = { text: L("Claude Code 要运行一条命令，等你确认。", "Claude Code wants to run a command and is waiting for you."), at: ago(1) };
  }
  // 录屏里主助手先什么都没做，用户说了以后任务和确认才出现（mock.ts 的 playSiteJob）
  if (scene === "readme-site-live") {
    db.siteScript = { items: quotes, job: db.jobs["t-quotes"]!, approval: db.approvals["ap-reply"]! };
    delete db.jobs["t-quotes"]; delete db.jobs["t-bills"]; delete db.approvals["ap-reply"];
    db.items.hob = [];
    db.assistants[0]!.last = undefined;
  }
  db.items.page = [asst("p-1", ago(12), L("本周通讯的初稿写好了，共 640 字。", "This week's newsletter draft is ready, 640 words.")), { kind: "question", id: "p-2", at: ago(12), approvalId: "ap-news" }];
}

/** 云桌面里的演示页面：电力公司的账单，助手一行一行点下载。done：前几行已经下载好。接管以后停在原处。 */
export function siteDesktopFrame(elapsed: number): { done: number; x: number; y: number; at: number; click: boolean } {
  const ms = Math.max(0, elapsed), row = Math.min(7, 2 + Math.floor(ms / 2200)), clicked = ms % 2200 > 1100 && row < 7;
  return { done: Math.min(7, row + (clicked ? 1 : 0)), x: 1104, y: 338 + row * 56, at: row * 2 + (clicked ? 1 : 0), click: clicked };
}
export function siteDesktopBills(zh: boolean) {
  const L = (a: string, b: string) => (zh ? a : b);
  return {
    tabTitle: L("我的账单 · 晴川电力", "Billing · Clearwater Power"),
    address: L("my.qingchuan-power.example/bills", "my.clearwater.example/billing"),
    brand: L("晴川电力", "Clearwater Power"),
    navUsage: L("用电", "Usage"),
    navBilling: L("账单", "Billing"),
    navPayments: L("缴费", "Payments"),
    navAccount: L("我的账户", "My account"),
    heading: L("2026 年账单", "2026 bills"),
    note: L("每月 3 日出上月账单", "A new bill is posted on the 3rd of each month"),
    colMonth: L("月份", "Month"),
    colUsage: L("用电量", "Usage"),
    colAmount: L("金额", "Amount"),
    downloaded: L("已下载", "Downloaded"),
    downloadPdf: L("下载 PDF", "Download PDF"),
    months: zh ? ["11 月", "10 月", "9 月", "8 月", "7 月", "6 月", "5 月", "4 月"] : ["November", "October", "September", "August", "July", "June", "May", "April"],
    usage: [312, 286, 274, 401, 438, 335, 268, 251],
    price: zh ? ["¥168.50", "¥154.40", "¥148.00", "¥216.50", "¥236.50", "¥180.90", "¥144.70", "¥135.50"] : ["$56.17", "$51.47", "$49.33", "$72.17", "$78.83", "$60.30", "$48.23", "$45.17"],
  };
}
export const isSiteDesktop = () => new URLSearchParams(globalThis.location?.search ?? "").get("scene") === "readme-site-desktop";
