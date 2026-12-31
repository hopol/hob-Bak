// 灵感：助手想到、要用户点头才开始的事。首页和动态合成一小块「发现」，一条一张卡：灵感点了就开始，动态点了去看那一条；「发现」页里还能聊聊、去掉。
import { plainText } from "../../../shared/plain-text.ts";
import { useState } from "react";
import { t } from "../../../shared/i18n.ts";
import type { AssistantSummary, Idea } from "../../../shared/types.ts";
import { Icon } from "../icons.tsx";
import { Avatar } from "../sprites.tsx";
import type { HomeFeedPreviewItem } from "../home.ts";
import { chatIdea, dismissIdea, openFeed, startIdea } from "../store.ts";
import { fmtWhen } from "../util.ts";
import { CardMore, onCard } from "./CardMore.tsx";
import { HomeSec } from "./HomeBits.tsx";

/** 宽屏上收着时放几张，和样式里 .idea-row 的列数一致 */
const ROW = 3;

/**
 * 首页的「发现」：灵感和动态一条一张卡，左边的图标分得出是哪种。灵感下面写着点了会做什么，点了就开始。
 * 动态最多两行（手机一行），其余位置给灵感；哪边不够另一边补上；都没有就整节不出现。
 */
export function HomeDiscover({ ideas, feed, assistants, max, now, part }: { ideas: Idea[]; feed: HomeFeedPreviewItem[]; assistants: AssistantSummary[]; max: number; now: number; part?: string }) {
  const posts = feed.slice(0, Math.max(Math.floor(max / 2), max - ideas.length));
  const picked = ideas.slice(0, max - posts.length);
  if (!picked.length && !posts.length) return null;
  return (
    <HomeSec part={part} className="home-disc" icon="spark" title={t("发现")} aside={<button type="button" className="hs-link" onClick={() => openFeed()}>{t("全部")}</button>}>
      <div className="disc-rows">
        {picked.map((idea) => (
          <HomeIdea key={idea.id} idea={idea} />
        ))}
        {posts.map(({ post, assistant }) => (
          <button key={post.id} type="button" className="disc-row" data-feed-preview={post.id} onClick={() => openFeed(post.id)}>
            <span className="disc-ic is-post"><Icon name="news" size={16} /></span>
            <span className="disc-main">
              <span className="disc-t">{plainText(post.text)}</span>
              <span className="disc-by">{t("动态")} · {assistant.name} · {fmtWhen(post.at, new Date(now))}{post.unread ? <span className="hf-new" role="img" aria-label={t("未查看")} /> : null}</span>
            </span>
          </button>
        ))}
      </div>
    </HomeSec>
  );
}

function HomeIdea({ idea }: { idea: Idea }) {
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className="disc-row" data-idea={idea.id} disabled={busy} onClick={() => { setBusy(true); void startIdea(idea.id).finally(() => setBusy(false)); }}>
      <span className="disc-ic is-idea"><Icon name="bulb" size={16} /></span>
      <span className="disc-main">
        <span className="disc-t">{plainText(idea.text)}</span>
        <span className="disc-go">{idea.action}<Icon name="chev" size={14} /></span>
      </span>
    </button>
  );
}

function IdeaCard({ idea, owner }: { idea: Idea; owner: AssistantSummary | undefined }) {
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    await startIdea(idea.id);
    setBusy(false);
  };
  return (
    <article className="idea" onClick={onCard(() => void chatIdea(idea))}>
      <div className="idea-head">
        <Avatar assistantId={idea.assistantId} sprite={owner?.sprite ?? "hob"} size={28} />
        <span className="hf-name">{owner?.name ?? idea.assistantId}</span>
        <CardMore items={[{ label: t("聊聊"), run: () => void chatIdea(idea) }, { label: t("不需要"), run: () => void dismissIdea(idea.id) }]} />
      </div>
      <p className="idea-text">{plainText(idea.text)}</p>
      {idea.why ? <p className="idea-why">{plainText(idea.why)}</p> : null}
      <button type="button" className="idea-go" disabled={busy} onClick={() => void start()}>{idea.action}<Icon name="chev" size={14} /></button>
    </article>
  );
}

/**
 * 「发现」页上面那一节：能直接开始、聊聊、去掉；一条都没有就整节不出现。
 * 宽屏上只占一行三张，其余点「全部」展开，好让动态在第一屏就看得到；窄的地方是一排横着滑。
 */
export function IdeaCards({ ideas, assistants }: { ideas: Idea[]; assistants: AssistantSummary[] }) {
  const [all, setAll] = useState(false);
  if (!ideas.length) return null;
  return (
    <HomeSec className="idea-cards" icon="bulb" title={t("灵感")} aside={ideas.length > ROW ? (
      <button type="button" className="hs-link idea-all" aria-expanded={all} onClick={() => setAll(!all)}>{all ? t("收起") : t("全部 {n} 条", { n: ideas.length })}</button>
    ) : undefined}>
      <div className={`idea-row${all ? " all" : ""}`}>
        {ideas.map((idea) => (
          <div className="feed-card" key={idea.id}>
            <IdeaCard idea={idea} owner={assistants.find((a) => a.id === idea.assistantId)} />
          </div>
        ))}
      </div>
    </HomeSec>
  );
}
