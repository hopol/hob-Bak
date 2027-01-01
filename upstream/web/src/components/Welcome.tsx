// 第一次打开主对话：一张卡，点一句就开始，不想看的关掉。自己部署、还没有模型的，先走两步：添加服务商、配置模型；官方服务的模型由服务方提供，没有这两步。
import { useEffect, useState, type ReactNode } from "react";
import { t } from "../../../shared/i18n.ts";
import { setupGuide } from "../../../shared/service.ts";
import type { AssistantSummary, ModelInfo, ProviderConnected, ProvidersView } from "../../../shared/types.ts";
import { canUseOwnKeys, WELCOME_CLOSED_KEY } from "../account.ts";
import { brandForRef, BrandIcon } from "../brand-icons.tsx";
import { hasConfiguredChatModel, homeStarters } from "../home.ts";
import { Icon } from "../icons.tsx";
import { Avatar } from "../sprites.tsx";
import { fitThinking, modelName, rosterOptions } from "../model-list.ts";
import { loadModelsResult, loadProviders, openAddProvider, openMake, saveSettings, startWithPrimary, useAppSelect } from "../store.ts";
import { ConnectProvider } from "./ConnectProvider.tsx";
import { ErrorState } from "./ErrorState.tsx";
import { SetupModelCard } from "./HomeBits.tsx";
import { Select } from "./Select.tsx";
import { DelayedSkeleton } from "./Skeleton.tsx";

export function Welcome({ a }: { a: AssistantSummary }) {
  const me = useAppSelect((s) => s.me);
  const ready = useAppSelect((s) => hasConfiguredChatModel(s.settings?.settings?.models, s.me));
  const [guided] = useState(!ready);
  const [closed, setClosed] = useState(() => globalThis.localStorage?.getItem(WELCOME_CLOSED_KEY) === "1");
  const [done, setDone] = useState<ProviderConnected | null>(null);
  const [chosen, setChosen] = useState<string>();
  if (!ready && (!setupGuide || (me?.role === "member" && !canUseOwnKeys(me)))) return <div className="hello"><SetupModelCard /></div>;
  if (closed) return <div className="hello"><Avatar assistantId={a.id} sprite={a.sprite} size={88} free motion="home" />{ready ? null : <SetupModelCard />}</div>;
  const step = !ready ? 0 : chosen === undefined ? 1 : 2;
  return (
    <div className="welcome">
      <div className="b">{guided ? t("你好，我是 {name}。完成三步即可开始使用。", { name: a.name }) : t("你好，我是 {name}。有事直接告诉我即可。", { name: a.name })}</div>
      <div className="b q qfill">
        <div className="welcome-head">
          <div className="qt">{guided ? t("开始使用") : t("也可以从这里开始")}</div>
          <button type="button" aria-label={t("关闭引导")} title={t("关闭引导")} onClick={() => { localStorage.setItem(WELCOME_CLOSED_KEY, "1"); setClosed(true); }}><Icon name="close" size={15} /></button>
        </div>
        {guided ? <div className="opts" role="list">
          <Step n={1} at={step} title={t("添加服务商")} result={done?.name}><Connect onDone={setDone} /></Step>
          <Step n={2} at={step} title={t("配置模型")} result={chosen}><PickModels onDone={setChosen} /></Step>
          <Step n={3} at={step} title={t("开始对话")}><Starts /></Step>
        </div> : <div className="opts"><Starts /></div>}
      </div>
    </div>
  );
}

function Step({ n, at, title, result, children }: { n: number; at: number; title: string; result?: string; children: ReactNode }) {
  const past = at >= n, now = at === n - 1;
  return (
    <div role="listitem" className={past ? "past" : now ? "now" : undefined} aria-current={now ? "step" : undefined}>
      <div className="opt welcome-step"><span className="welcome-n">{past ? <Icon name="check" size={14} /> : n}</span><span>{title}</span>{past && result ? <small>{result}</small> : null}</div>
      {now ? <div className="welcome-body">{children}</div> : null}
    </div>
  );
}

function Connect({ onDone }: { onDone: (done: ProviderConnected) => void }) {
  const [view, setView] = useState<ProvidersView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => { setError(null); void loadProviders().then((result) => (result.ok ? setView(result.view) : setError(result.error))); };
  useEffect(load, []);
  if (error) return <ErrorState title={t("服务商加载失败")} error={error} onRetry={load} />;
  return view ? <ConnectProvider view={view} onManual={() => openAddProvider(true)} onDone={onDone} /> : <DelayedSkeleton kind="detail" />;
}

/** 接好以后两个默认模型已经选上，这里看一眼、要换就换。 */
function PickModels({ onDone }: { onDone: (model: string) => void }) {
  const settings = useAppSelect((s) => s.settings.settings);
  const [models, setModels] = useState<ModelInfo[]>();
  useEffect(() => { void loadModelsResult().then((result) => { if (result.ok) setModels(result.view.models); }); }, []);
  const row = (role: "conversation" | "work", title: string) => {
    const { ref, thinking } = settings.models[role];
    return (
      <div className="welcome-model">
        <span>{title}</span>
        <Select aria-label={title} align="right" value={ref}
          options={rosterOptions(settings.models.roster, ref, models).map((option) => ({ ...option, icon: <BrandIcon size={20} brand={brandForRef(option.value, models ?? [], settings.providers)} /> }))}
          onChange={(next) => void saveSettings({ models: { [role]: { ref: next, thinking: fitThinking(models?.find((model) => model.ref === next), thinking) } } })} />
      </div>
    );
  };
  return (
    <>
      {row("conversation", t("对话模型"))}
      {row("work", t("任务模型"))}
      <button type="button" className="hob-btn hob-btn-primary" onClick={() => onDone(modelName(settings.models.conversation.ref, models))}>{t("下一步")}</button>
    </>
  );
}

function Starts() {
  const row = (line: string, act: () => void) => <button type="button" className="opt welcome-start" key={line} onClick={act}>{line}</button>;
  return <>
    {row(t("新建一个专属助手"), () => openMake("assistant"))}
    {homeStarters().filter((one) => one.id !== "mini-app").map((one) => row(one.prompt, () => startWithPrimary(one.prompt)))}
  </>;
}
