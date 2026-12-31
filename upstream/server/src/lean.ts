import type { AssistantSummary, Bootstrap, Job, PluginCatalogView, Routine } from "../../shared/types.ts";

/**
 * `?lean=1`：列表和首屏只带它们画得到的，长的正文等点开时再取。瘦过的带 `lean: true`。
 * 不带这个参数的照旧给全：旧版 App 会拿列表里的「任务内容」直接编辑，给一半会被它存回来。
 */

/** 任务内容、完整结论、过程行在任务详情（GET /api/jobs/:id/transcript）里 */
export function leanJob(job: Job): Job {
  return { ...job, lean: true, instruction: "", activity: job.activity.slice(job.endedAt ? -1 : -8), ...(job.summary ? { summary: [...job.summary.slice(0, 400)].slice(0, 200).join("") } : {}) };
}

/** 任务内容、检查脚本、检查和运行历史在 GET /api/routines/:id 里 */
export function leanRoutine(routine: Routine): Routine {
  return {
    ...routine, lean: true, instruction: "", runs: routine.runs.slice(0, 1),
    ...(routine.check ? { check: { ...routine.check, script: "" } } : {}),
    ...(routine.checks ? { checks: { ...routine.checks, history: undefined } } : {}),
  };
}

/** 长职责和补充提示词在助手档案里 */
const leanAssistant = ({ instructions: _instructions, dutyLong: _dutyLong, ...rest }: AssistantSummary): AssistantSummary => ({ ...rest, lean: true });

export function leanBootstrap(boot: Bootstrap, cutoff: string): Bootstrap {
  return {
    ...boot,
    assistants: boot.assistants.map(leanAssistant),
    jobs: boot.jobs.map(leanJob),
    routines: boot.routines.map(leanRoutine),
    // 对话里的转交卡跟着那一页消息来；这里只要还在进行的和刚结束的（角标用），结束多久算刚结束和任务一样
    delegations: boot.delegations?.filter((one) => !one.endedAt || one.endedAt > cutoff),
    // 生成过程只有系列页看：GET /api/avatars
    ...(boot.avatars ? { avatars: { ...boot.avatars, runs: [] } } : {}),
  };
}

const LISTED = ["name", "displayName", "description", "version", "icon"];
const LISTED_HOB = ["summary", "publisher", "maintainer", "categories", "icon", "permissions", "unofficial", "providers", "reviewedVersion", "requires"];
const pick = (from: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((key) => from[key] !== undefined).map((key) => [key, from[key]]));

/** 市场列表的一行；介绍、风险说明、要填的配置在 GET /api/plugins/catalog/:id 里 */
export function leanCatalogPlugin(item: PluginCatalogView["plugins"][number]): PluginCatalogView["plugins"][number] {
  const manifest = item.manifest ?? {}, hob = (manifest.extensions as Record<string, unknown> | undefined)?.["com.hob.plugins"];
  return { ...item, lean: true, manifest: { ...pick(manifest, LISTED), ...(hob && typeof hob === "object" ? { extensions: { "com.hob.plugins": pick(hob as Record<string, unknown>, LISTED_HOB) } } : {}) } };
}
