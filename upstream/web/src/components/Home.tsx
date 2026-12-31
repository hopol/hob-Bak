// 桌面首页：没打开对话时中间这一块。上面是大标题的问候和日期，右边「编辑首页」；
// 下面是输入框，输入框左上角换这句话发给哪个助手，正下方是灵感，最多四条；
// 再下面一行四格数字（等你处理、进行中、今天做完、下一个定时），点了滚到对应模块或打开定时；
// 最下面是用户自己排的模块（HomeBoard），和手机首页用同一套元素。左栏已经列过的助手、任务、定时不在这里重复成列表。
import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { currentLocale, t } from "../../../shared/i18n.ts";
import { hasConfiguredChatModel, hasHomeHistory, homeFeed, homeFeedPreview, homeResume, homeStarters, idleSlotPosition, isHomeFeedEnabled, RESUME_LIMIT, RESUME_WITH_FEED_LIMIT, type HomeLayout, type HomeModuleId } from "../home.ts";
import { Icon } from "../icons.tsx";
import { Avatar } from "../sprites.tsx";
import { ensureHomeFeed, loadHomeLayout, openRoutine, saveHomeLayout, select, send, setNotice, shallow, useAppSelect, type State } from "../store.ts";
import { clock } from "../util.ts";
import { sendName } from "./Chat.tsx";
import { HomeBoard } from "./HomeBoard.tsx";
import { HomeDiscover } from "./Ideas.tsx";
import { SetupModelCard, HomeTiles, StarterSection, type HomeTile } from "./HomeBits.tsx";
import { HomeScene } from "./HomeScene.tsx";
import { Select } from "./Select.tsx";
import { HomeNotice } from "../hosted.tsx";

const pickHomePage = (s: State) => ({
  me: s.me,
  assistants: s.assistants,
  assistantTopics: s.assistantTopics,
  groups: s.groups,
  jobs: s.jobs,
  approvals: s.approvals,
  routines: s.routines,
  apps: s.apps,
  feed: s.feed,
  query: s.query,
  ideas: s.ideas,
  settings: s.settings,
  tick: s.tick,
});

export function greeting(hour = new Date().getHours()): string {
  if (hour < 6) return t("夜深了");
  if (hour < 11) return t("早上好");
  if (hour < 13) return t("中午好");
  if (hour < 18) return t("下午好");
  return t("晚上好");
}

export function Home({ covered = false }: { covered?: boolean } = {}) {
  const s = useAppSelect(pickHomePage, shallow);
  const [text, setDraft] = useState("");
  const [to, setTo] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [layout, setLayout] = useState(loadHomeLayout);
  const touched = useRef(false);
  useEffect(() => {
    if (touched.current) saveHomeLayout(layout);
  }, [layout]);
  const changeLayout = (next: (current: HomeLayout) => HomeLayout) => {
    touched.current = true;
    setLayout(next);
  };
  // 方案 C：首帧先画出问候语、输入框和四格数字，让左栏 180ms 退场动画在 Frame 0 零阻塞启动，下一帧淡入 HomeBoard
  const [boardReady, setBoardReady] = useState(() => typeof window === "undefined");
  useEffect(() => {
    if (boardReady) return;
    let live = true;
    const raf = window.requestAnimationFrame(() => {
      if (!live) return;
      startTransition(() => setBoardReady(true));
    });
    return () => {
      live = false;
      window.cancelAnimationFrame(raf);
    };
  }, [boardReady]);
  const input = useRef<HTMLTextAreaElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const primary = s.assistants.find((a) => a.primary) ?? s.assistants[0];
  // 发给谁：默认主助手；在输入框里换了、就发给那个助手
  const target = s.assistants.find((a) => a.id === to) ?? primary;
  const { now, data } = useMemo(() => {
    const ts = Date.now();
    return { now: ts, data: homeFeed(s, ts) };
  }, [s.assistants, s.assistantTopics, s.groups, s.jobs, s.approvals, s.routines, s.apps, s.query, s.tick]);
  const hour = new Date(now).getHours();
  const date = new Date(now).toLocaleDateString(currentLocale() === "en" ? "en-US" : "zh-CN", { month: "long", day: "numeric", weekday: "long" });
  // 一句话发出去：换成那个助手、进它的主对话（和输入框回车同一条路）
  const ask = (assistantId: string, body: string) => {
    const line = body.trim();
    if (!line) return;
    void select(assistantId);
    void send(line);
  };
  const submit = () => {
    if (!target) return;
    ask(target.id, text);
    setDraft("");
    input.current?.focus();
  };
  // 摘要里每项点了滚到对应模块或打开下一个定时
  const reveal = (id: HomeModuleId) => page.current?.querySelector(`[data-module="${id}"]`)?.scrollIntoView({
    block: "start",
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  });
  const next = data.routines[0];
  const tiles: HomeTile[] = [
    ...(data.asks.length ? [{ n: data.asks.length, label: t("等你处理"), hot: true, onClick: () => reveal("asks") }] : []),
    ...(data.live.length ? [{ n: data.live.length, label: t("进行中"), onClick: () => reveal("live") }] : []),
    ...(data.done.length ? [{ n: data.done.length, label: t("今日已完成"), onClick: () => reveal("today") }] : []),
    ...(next ? [{ n: clock(new Date(next.at)), label: next.routine.name, onClick: () => openRoutine(next.routine.id) }] : []),
  ];
  // 输入框平时一行高，空文本直接清内联高度跳过 scrollHeight，避免挂载时同步强制回流；打字后再按内容长高到 6 行
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    if (!text) {
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [text]);
  // 主助手在前，收起的助手排在最后
  const options = useMemo(
    () => [...s.assistants]
      .sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)) || Number(Boolean(a.hidden)) - Number(Boolean(b.hidden)))
      .map((a) => ({ value: a.id, label: a.name, meta: a.duty, icon: <Avatar assistantId={a.id} sprite={a.sprite} size={20} /> })),
    [s.assistants],
  );
  const ready = hasConfiguredChatModel(s.settings?.settings?.models, s.me);
  // 首帧即确定列数（0/1/2），让头部和输入框坐标零跳动，同时避免对 .home-in 使用 :has(.hboard)
  const hasModule: Record<HomeModuleId, boolean> = {
    asks: data.asks.length > 0,
    live: data.live.length > 0,
    today: data.done.length > 0 || data.routines.length > 0,
    apps: data.apps.length > 0,
  };
  const todayVisible = (layout.main.includes("today") || layout.side.includes("today")) && hasModule.today;
  const excludeTodayDone = useMemo(
    () => (todayVisible ? new Set(data.done.slice(0, 5).map((job) => job.id)) : undefined),
    [todayVisible, data.done],
  );
  const isIdle = ready && !editing && !hasModule.asks && !hasModule.live;
  const idleSlot = isIdle ? idleSlotPosition(layout) : null;
  const feedEnabled = isHomeFeedEnabled(s.settings?.settings?.general);
  const needHomeFeed = Boolean(!covered && ready && feedEnabled);
  useEffect(() => {
    if (needHomeFeed) ensureHomeFeed();
  }, [needHomeFeed]);
  const feedPreview = useMemo(
    () => (ready ? homeFeedPreview({ feed: s.feed, assistants: s.assistants, feedEnabled }) : []),
    [ready, s.feed, s.assistants, feedEnabled],
  );
  const resumeLimit = feedPreview.length > 0 ? RESUME_WITH_FEED_LIMIT : RESUME_LIMIT;
  const resume = useMemo(
    () => (isIdle && idleSlot ? homeResume(s, excludeTodayDone, resumeLimit) : []),
    [isIdle, idleSlot, s.assistants, s.assistantTopics, s.groups, s.jobs, excludeTodayDone, resumeLimit],
  );
  const hasHistory = useMemo(
    () => hasHomeHistory(s),
    [s.assistants, s.assistantTopics, s.groups, s.jobs, s.approvals],
  );
  // 还没说过话：只摆三件点了就开始的事，随包带的灵感等说过话再出来
  const showStarters = isIdle && !hasHistory && !feedPreview.length;
  const summaryCalm = data.asks.length === 0 && (tiles.length > 0 || resume.length > 0 || feedPreview.length > 0)
    ? t("暂无待处理")
    : undefined;
  const hasIdleContent = Boolean(idleSlot && resume.length > 0);
  const shownCols = editing
    ? 2
    : (["main", "side"] as const).filter(
        (col) => layout[col].some((id) => hasModule[id]) || (hasIdleContent && idleSlot?.column === col),
      ).length;
  const hasVisibleModule = (["main", "side"] as const).some((col) => layout[col].some((id) => hasModule[id]));
  const isWelcome = showStarters && !hasVisibleModule;

  return (
    <main className={`home${editing ? " editing" : ""}`} inert={covered} aria-hidden={covered || undefined}>
      <div className={`home-in${shownCols === 0 ? " home-empty" : shownCols === 1 ? " home-single" : ""}${isWelcome ? " home-welcome" : ""}`} ref={page}>
        <HomeNotice />
        <div className="home-head">
          <div className="home-hi">
            <h1>{greeting(hour)}</h1>
            <p className="home-date">{date}</p>
            {ready ? <HomeTiles tiles={tiles} calm={summaryCalm} /> : null}
          </div>
          <div className="home-art">
            <button className={`home-edit${editing ? " on" : ""}`} onClick={() => setEditing(!editing)}>
              {editing ? t("完成") : <><Icon name="edit" size={14} />{t("编辑首页")}</>}
            </button>
            <HomeScene assistant={primary} hour={hour} busy={data.live.length > 0} />
          </div>
        </div>
        {ready ? (
          <>
            <div className="comp home-ask">
              <div className="comp-main">
                {target ? (
                  <Select
                    className="home-who"
                    value={target.id}
                    onChange={(id) => { setTo(id); input.current?.focus(); }}
                    options={options}
                    aria-label={t("发给哪个助手")}
                  />
                ) : null}
                <textarea
                  ref={input}
                  className="ta"
                  rows={1}
                  value={text}
                  placeholder={target?.primary ? t("向{assistant}说明需求，由它安排", { assistant: sendName(target.name) }) : t("向{assistant}说明需求", { assistant: sendName(target?.name ?? "Hob") })}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      submit();
                    }
                  }}
                />
                <button className="sendbtn" title={t("发送")} disabled={!text.trim()} onClick={submit}>
                  <Icon name="send" size={17} />
                </button>
              </div>
            </div>
          </>
        ) : <SetupModelCard home />}
        {showStarters ? <StarterSection starters={homeStarters()} /> : ready ? <HomeDiscover ideas={s.ideas} feed={feedPreview} assistants={s.assistants} max={4} now={now} /> : null}
        {boardReady ? (
          <HomeBoard
            editing={editing}
            feed={data}
            assistants={s.assistants}
            resume={resume}
            now={now}
            layout={layout}
            onChangeLayout={changeLayout}
            animateIn
          />
        ) : null}
      </div>
    </main>
  );
}
