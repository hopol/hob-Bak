// 手机首页（底部「首页」标签）：按单手看一眼的节奏排，不照搬电脑的两栏模块。
// 从上往下：问候和日期；三个数字小方块（等你处理、进行中、今天做完），点了跳到下面那一块；
// 灵感最多三条；等你处理一张张横着滑，选项直接点；进行中一行一件；今天接下来的定时和做完的。
// 跟助手说话的入口固定在标签栏上面，手指够得着，内容从它后面滚过去。
// 方块、区段、行和卡都是两端共用的（HomeBits），这里只排顺序和间距。
import { memo, useEffect, useMemo, useRef } from "react";
import { AgentTag } from "../brand-icons.tsx";
import { currentLocale, t } from "../../../shared/i18n.ts";
import { hasConfiguredChatModel, hasHomeHistory, homeFeed, homeFeedPreview, homeResume, homeStarters, isHomeFeedEnabled, RESUME_LIMIT, RESUME_WITH_FEED_LIMIT, type HomeFeed } from "../home.ts";
import { Icon } from "../icons.tsx";
import { ChannelBadge } from "../channel-icons.tsx";
import { Avatar } from "../sprites.tsx";
import { ensureHomeFeed, jumpToJob, openRoutine, select, shallow, useAppSelect, type State } from "../store.ts";
import { clock } from "../util.ts";
import { sendName } from "./Chat.tsx";
import { greeting } from "./Home.tsx";
import { SetupModelCard, AskCard, HomeSec, HomeTiles, LiveRow, ResumeSection, StarterSection, type HomeTile } from "./HomeBits.tsx";
import { HomeScene } from "./HomeScene.tsx";
import { HomeDiscover } from "./Ideas.tsx";
import { HomeNotice } from "../hosted.tsx";

type Part = "asks" | "live" | "today" | "resume" | "feed";

const pickPhoneHome = (s: State) => ({
  me: s.me,
  assistants: s.assistants,
  assistantTopics: s.assistantTopics,
  groups: s.groups,
  jobs: s.jobs,
  approvals: s.approvals,
  routines: s.routines,
  channels: s.channels,
  apps: s.apps,
  feed: s.feed,
  query: s.query,
  ideas: s.ideas,
  settings: s.settings,
  tick: s.tick,
});

const EMPTY_FEED: HomeFeed = { asks: [], live: [], done: [], routines: [], apps: [], empty: true };

export const PhoneHome = memo(function PhoneHome({ active = true }: { active?: boolean }) {
  const s = useAppSelect(pickPhoneHome, shallow);
  const page = useRef<HTMLElement>(null);
  const cached = useRef<{ now: number; data: HomeFeed }>({ now: Date.now(), data: EMPTY_FEED });
  const { now, data } = useMemo(() => {
    if (!active) return cached.current;
    const ts = Date.now();
    const next = { now: ts, data: homeFeed(s, ts) };
    cached.current = next;
    return next;
  }, [active, s.assistants, s.assistantTopics, s.groups, s.jobs, s.approvals, s.routines, s.apps, s.query, s.tick]);
  const primary = s.assistants.find((a) => a.primary) ?? s.assistants[0];
  const ready = hasConfiguredChatModel(s.settings?.settings?.models, s.me);
  const hour = new Date(now).getHours();
  const date = new Date(now).toLocaleDateString(currentLocale() === "en" ? "en-US" : "zh-CN", { month: "long", day: "numeric", weekday: "long" });
  const jump = (part: Part) => page.current?.querySelector(`[data-part="${part}"]`)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  const next = data.routines[0];
  const tiles: HomeTile[] = [
    ...(data.asks.length ? [{ n: data.asks.length, label: t("等你处理"), hot: true, onClick: () => jump("asks") }] : []),
    ...(data.live.length ? [{ n: data.live.length, label: t("进行中"), onClick: () => jump("live") }] : []),
    ...(data.done.length ? [{ n: data.done.length, label: t("今日已完成"), onClick: () => jump("today") }] : []),
    ...(!data.done.length && next ? [{ n: clock(new Date(next.at)), label: next.routine.name, onClick: () => openRoutine(next.routine.id) }] : []),
  ];
  const excludeTodayDone = useMemo(
    () => new Set(data.done.slice(0, 5).map((job) => job.id)),
    [data.done],
  );
  const isIdle = ready && data.asks.length === 0 && data.live.length === 0;
  const feedEnabled = isHomeFeedEnabled(s.settings?.settings?.general);
  const needHomeFeed = Boolean(active && ready && feedEnabled);
  useEffect(() => {
    if (needHomeFeed) ensureHomeFeed();
  }, [needHomeFeed]);
  const feedPreview = useMemo(
    () => (active && ready ? homeFeedPreview({ feed: s.feed, assistants: s.assistants, feedEnabled }) : []),
    [active, ready, s.feed, s.assistants, feedEnabled],
  );
  const resumeLimit = feedPreview.length > 0 ? RESUME_WITH_FEED_LIMIT : RESUME_LIMIT;
  const resume = useMemo(
    () => (active && isIdle ? homeResume(s, excludeTodayDone, resumeLimit) : []),
    [active, isIdle, s.assistants, s.assistantTopics, s.groups, s.jobs, excludeTodayDone, resumeLimit],
  );
  const hasHistory = useMemo(
    () => (active ? hasHomeHistory(s) : true),
    [active, s.assistants, s.assistantTopics, s.groups, s.jobs, s.approvals],
  );
  const showStarters = isIdle && !hasHistory && !feedPreview.length;
  const summaryCalm = data.asks.length === 0 && (tiles.length > 0 || resume.length > 0 || feedPreview.length > 0)
    ? t("暂无待处理")
    : undefined;

  return (
    <>
    <main className="ph" ref={page}>
      <HomeNotice />
      <header className="ph-head">
        <div className="ph-hi">
          <h1>{greeting(hour)}</h1>
          <p>{date}</p>
        </div>
        <HomeScene assistant={primary} hour={hour} busy={data.live.length > 0} compact />
      </header>

      {ready ? (
          <HomeTiles tiles={tiles} calm={summaryCalm} />
      ) : <SetupModelCard home />}

      {data.asks.length ? (
        <HomeSec part="asks" icon="bell" title={t("等你处理")} count={data.asks.length}>
          <div className="hs-asks ph-asks">
            {data.asks.map((approval) => <AskCard key={approval.id} approval={approval} />)}
          </div>
        </HomeSec>
      ) : null}

      {showStarters ? <StarterSection part="ideas" starters={homeStarters()} /> : ready ? <HomeDiscover part="ideas" ideas={s.ideas} feed={feedPreview} assistants={s.assistants} max={3} now={now} /> : null}

      {data.live.length ? (
        <HomeSec part="live" icon="tasks" title={t("进行中")} count={data.live.length}>
          <div className="hs-live-list">
            {data.live.map((job) => <LiveRow key={job.id} job={job} now={now} />)}
          </div>
        </HomeSec>
      ) : null}

      {isIdle && resume.length ? (
        <ResumeSection part="resume" items={resume} assistants={s.assistants} now={now} />
      ) : null}

      {data.routines.length || data.done.length ? (
        <HomeSec part="today" icon="cal" title={t("今天")}>
          <div className="hs-group hs-today-g">
            {data.routines.slice(0, 3).map((item, idx) => {
              const platform = item.routine.channel ? s.channels?.lines.find((line) => line.id === item.routine.channel)?.platform : undefined;
              return (
                <button key={item.routine.id} className={`hs-row${idx === 0 ? " hs-next-up" : " hs-upcoming"}`} onClick={() => openRoutine(item.routine.id)}>
                  <span className={`hs-ic${idx === 0 ? " next" : " soon"}`}><Icon name="clock" size={idx === 0 ? 15 : 14} /></span>
                  <span className="hs-main"><span className="hs-t">{item.routine.name}{platform ? <ChannelBadge platform={platform} /> : null}</span></span>
                  <span className="hs-time">{clock(new Date(item.at))}</span>
                </button>
              );
            })}
            {data.done.length ? (
              <div className={`hs-done-list${data.routines.length ? " has-up" : ""}`}>
                {data.done.slice(0, 5).map((job) => (
                  <button key={job.id} className="hs-row hs-done" onClick={() => void jumpToJob(job.id)}>
                    <span className="hs-ic done"><Icon name="check" size={14} /></span>
                    <span className="hs-main"><span className="hs-t"><AgentTag agent={job.agent} named={false} />{job.title}</span></span>
                    <span className="hs-time">{clock(new Date(job.endedAt ?? job.createdAt))}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </HomeSec>
      ) : null}
    </main>
    {ready && primary ? (
      <div className="ph-dock">
        <button className="ph-say" onClick={() => void select(primary.id)}>
          <Avatar assistantId={primary.id} sprite={primary.sprite} size={26} />
          <span>{t("向{assistant}说明需求", { assistant: sendName(primary.name) })}</span>
          <Icon name="send" size={16} />
        </button>
      </div>
    ) : null}
    </>
  );
});
