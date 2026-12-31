// 每个助手现在在做什么：给应用里的 list_assistants 用。会被反复问，只看内存里正在跑的和最近一天的，不翻历史。
import { asksUser } from "../../shared/activity-text.ts";
import { t } from "../../shared/i18n.ts";
import type { ActivityLine, Iso } from "../../shared/types.ts";
import type { HobRuntime } from "./runtime.ts";

type Step = "think" | "read" | "run" | "edit" | "write" | "search" | "say";
const STEPS: Record<ActivityLine["verb"], Step> = { $: "run", 跑: "run", 读: "read", 改: "edit", 写: "write", 搜: "search", 说: "say" };

export interface AssistantDoing {
  title: string;
  status: "running" | "queued" | "waiting";
  since: Iso;
  step?: Step;
  group?: string;
  /** 把事转过来的助手的 id */
  from?: string;
}

export interface AssistantNow {
  id: string;
  name: string;
  duty: string;
  /** 头像，做成 data 地址 */
  avatar?: string;
  url: string;
  primary?: true;
  hidden?: true;
  status: "asking" | "working" | "queued" | "idle";
  doing: AssistantDoing[];
  /** 等用户回答的那件事 */
  asking?: { title: string; since: Iso; group?: string };
  done: { title: string; at: Iso }[];
}

export function assistantsNow(runtime: HobRuntime, avatars = true): AssistantNow[] {
  const { store } = runtime;
  const jobs = runtime.jobs.bootstrapJobs(new Date(Date.now() - 24 * 3600_000).toISOString());
  const turns = runtime.router.turnsNow();
  const asks = store.pendingApprovals().filter((ask) => ask.status === "pending" && asksUser(ask));
  const handed = store.delegations().filter((item) => item.status === "running" || item.status === "waiting");
  const group = (id?: string) => { const name = id && store.group(id)?.name; return name ? { group: name } : {}; };
  return store.assistants().map((assistant): AssistantNow => {
    const from = (test: (item: (typeof handed)[number]) => boolean) => { const item = handed.find((one) => one.to === assistant.id && test(one)); return item ? { from: item.from } : {}; };
    const mine = jobs.filter((job) => job.assistantId === assistant.id);
    const doing: AssistantDoing[] = [
      ...turns.filter((turn) => turn.assistantId === assistant.id).map(({ place, activity }) => ({
        title: place.groupId ? t("在群里讨论") : t("正在回复"), status: "running" as const, since: activity?.startedAt ?? new Date().toISOString(),
        step: activity?.state === "tool" ? "run" as const : "think" as const, ...group(place.groupId), ...from((item) => !item.turnFinished),
      })),
      ...mine.filter((job) => job.status === "running" || job.status === "queued" || job.status === "waiting").map((job) => {
        const verb = job.activity.at(-1)?.verb;
        return { title: job.title, status: job.status as AssistantDoing["status"], since: job.startedAt ?? job.createdAt, step: verb ? STEPS[verb] : "think", ...group(job.groupId), ...from((item) => item.jobIds.includes(job.id)) };
      }),
    ];
    const ask = asks.find((item) => item.assistantId === assistant.id);
    return {
      id: assistant.id, name: assistant.name, duty: assistant.duty, ...(avatars ? { avatar: runtime.avatarGen.avatarData(assistant.sprite) } : {}), url: `${runtime.apps.hobBase()}/#/chat/${encodeURIComponent(assistant.id)}`,
      ...(assistant.primary ? { primary: true } : {}), ...(assistant.hidden ? { hidden: true } : {}),
      status: ask ? "asking" : doing.some((item) => item.status !== "queued") ? "working" : doing.length ? "queued" : "idle",
      doing,
      ...(ask ? { asking: { title: ask.title, since: ask.createdAt, ...group(ask.groupId) } } : {}),
      done: mine.filter((job) => job.status === "done" && job.endedAt).sort((a, b) => b.endedAt!.localeCompare(a.endedAt!)).slice(0, 5).map((job) => ({ title: job.title, at: job.endedAt! })),
    };
  });
}
