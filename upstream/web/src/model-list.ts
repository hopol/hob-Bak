// 设置 → 模型「添加模型」和思考档的纯函数：按名字 / ref 过滤，按服务商分组，按模型的档收思考档。界面直接用，测试单独跑。
import { t } from "../../shared/i18n.ts";
import { guessModelScores } from "../../shared/model-note.ts";
import type { ModelInfo, RosterEntry, ThinkingLevel } from "../../shared/types.ts";

/** 思考档从低到高，和引擎的顺序一致（fitThinking 用）。 */
export const THINKING_ORDER: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** 这个模型能选的思考档（引擎给的）：不会推理的模型只有 off。 */
export function thinkingLevels(model: ModelInfo | undefined): ThinkingLevel[] {
  return model?.thinkingLevels ?? ["off"];
}

/** 换了模型后原来的档不在新模型的档里：往下取最近的一档；一档都没有才是 off。 */
export function fitThinking(model: ModelInfo | undefined, wants: ThinkingLevel): ThinkingLevel {
  const levels = thinkingLevels(model);
  if (!model || levels.includes(wants)) return wants;
  const rank = THINKING_ORDER.indexOf(wants);
  return [...levels].reverse().find((level) => THINKING_ORDER.indexOf(level) <= rank) ?? "off";
}

/** 按名字 / ref 过滤，不区分大小写；空串就是全部。 */
export function filterModels(models: ModelInfo[], query: string): ModelInfo[] {
  const q = query.trim().toLowerCase();
  if (!q) return models;
  return models.filter((model) => model.name.toLowerCase().includes(q) || model.ref.toLowerCase().includes(q));
}

/** 按服务商分组，服务商按第一次出现的顺序，组内保持原顺序。 */
export function groupByProvider(models: ModelInfo[]): { provider: string; models: ModelInfo[] }[] {
  const groups: { provider: string; models: ModelInfo[] }[] = [];
  for (const model of models) {
    let group = groups.find((item) => item.provider === model.provider);
    if (!group) {
      group = { provider: model.provider, models: [] };
      groups.push(group);
    }
    group.models.push(model);
  }
  return groups;
}

export const SHARED_PROVIDER = "hob-shared";
export const isShared = (ref: string) => ref.startsWith(`${SHARED_PROVIDER}/`);

/** 模型的名字。管理员撤掉的共用模型照实说停了，不把内部编号摆出来；列表还没取到时先用编号。 */
export function modelName(ref: string, models: ModelInfo[] | undefined): string {
  const found = models?.find((model) => model.ref === ref)?.name;
  return found ?? (models && isShared(ref) ? t("{name}（已停止提供）", { name: ref.split("/").at(-1)! }) : ref);
}

/** 可用模型里现在真能用的。停了的共用模型还留在名单里等管理员放回来，但不能让人选：选了会改用别的模型。 */
export function usableRoster<T extends { ref: string }>(roster: T[], models: ModelInfo[] | undefined): T[] {
  return models ? roster.filter((entry) => models.some((model) => model.ref === entry.ref)) : roster;
}

/** 加进可用模型时的样子：用途先按名字推测，思考强度取中。 */
export function rosterEntry(model: ModelInfo): RosterEntry {
  return { ref: model.ref, note: "", ...(isShared(model.ref) ? {} : { scores: guessModelScores(model), scoresConfirmed: false }), ...(model.reasoning ? { thinking: fitThinking(model, "medium") } : {}) };
}

/** 选模型时怎么列：按服务商分组，先列可用模型里的，其余的数一下有几个；搜索时全部都找，不分在不在可用模型里。 */
export function pickGroups(roster: readonly { ref: string }[], models: ModelInfo[], query: string, opened: readonly string[]) {
  const order = new Map(roster.map((entry, index) => [entry.ref, index]));
  const at = (model: ModelInfo) => order.get(model.ref) ?? Number.POSITIVE_INFINITY;
  return groupByProvider(filterModels(models, query))
    .map(({ provider, models: all }) => {
      const sorted = [...all].sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
      const shown = query.trim() || opened.includes(provider) ? sorted : sorted.filter((model) => order.has(model.ref));
      return { provider, name: all[0]!.providerName ?? provider, models: shown, more: sorted.length - shown.length, first: at(sorted[0]!) };
    })
    .sort((a, b) => (a.first === b.first ? 0 : a.first - b.first));
}

/** 模型下拉的选项：现在能用的；已经选了、后来用不了或者从可用模型里去掉的，照实列在最后，不显示成空。 */
export function rosterOptions(roster: { ref: string }[], current: string | undefined, models: ModelInfo[] | undefined) {
  const options = usableRoster(roster, models).map((entry) => ({ value: entry.ref, label: modelName(entry.ref, models) }));
  if (!current || options.some((option) => option.value === current)) return options;
  const name = modelName(current, models);
  return [...options, { value: current, label: models && isShared(current) && !models.some((model) => model.ref === current) ? name : t("{name}（不在可用模型里）", { name }) }];
}
