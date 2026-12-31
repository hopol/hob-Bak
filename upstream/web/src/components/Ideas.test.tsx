// 首页的「发现」那一块，和「发现」页里的灵感卡片长什么样。
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AssistantSummary, Idea } from "../../../shared/types.ts";

vi.mock("../store.ts", () => ({
  chatIdea: vi.fn(), dismissIdea: vi.fn(), openFeed: vi.fn(), startIdea: vi.fn(),
}));
vi.mock("../sprites.tsx", () => ({ Avatar: () => <span className="avatar" /> }));
// 「…」里有哪几项直接摊开来看
vi.mock("./CardMore.tsx", () => ({ CardMore: ({ items }: { items: { label: string }[] }) => <span>{items.map((item) => item.label).join(" ")}</span>, onCard: () => () => undefined }));
vi.mock("./HomeBits.tsx", () => ({ HomeSec: ({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) => <section><h2>{title}{aside}</h2>{children}</section> }));

import { HomeDiscover, IdeaCards } from "./Ideas.tsx";

const idea = (id: string, extra: Partial<Idea> = {}): Idea => ({ id, assistantId: "hob", at: "2026-12-03T02:00:00.000Z", text: `想法 ${id}`, action: "来吧", say: "来吧。", ...extra });

const posts = (...ids: string[]) => ids.map((id) => ({ post: { id, assistantId: "hob", at: "2026-12-03T02:00:00.000Z", text: `动态 ${id}` }, assistant: { id: "hob", name: "Hob", sprite: "hob" } as AssistantSummary }));

describe("首页的「发现」", () => {
  const render = (ideas: Idea[], feed: ReturnType<typeof posts>, max: number) => renderToStaticMarkup(<HomeDiscover ideas={ideas} feed={feed} assistants={[]} max={max} now={0} />);
  const rows = (html: string) => [...html.matchAll(/data-(?:idea|feed-preview)="([^"]+)"/g)].map((match) => match[1]);
  const three = [idea("1", { why: "因为甲" }), idea("2"), idea("3")];

  it("灵感和动态合成几行，动态最多占一半，哪边不够另一边补上", () => {
    expect(rows(render(three, posts("a", "b"), 4))).toEqual(["1", "2", "a", "b"]);
    expect(rows(render(three, posts("a", "b"), 3))).toEqual(["1", "2", "a"]);
    expect(rows(render(three, [], 4))).toEqual(["1", "2", "3"]);
    expect(rows(render([], posts("a", "b"), 3))).toEqual(["a", "b"]);
    expect(render([], [], 4)).toBe("");
  });

  it("灵感带着点了会做什么，动态带着出处；来由留给「发现」页", () => {
    const html = render(three, posts("a"), 4);
    for (const piece of ["想法 1", "来吧", "动态 a", "动态 · Hob", "全部"]) expect(html).toContain(piece);
    expect(html).not.toContain("因为甲");
  });
});

describe("「发现」里的灵感", () => {
  it("一张卡：名字、那句话、来由、一个动作，聊聊和不需要收在「…」里", () => {
    const html = renderToStaticMarkup(<IdeaCards ideas={[idea("1", { why: "因为甲" })]} assistants={[{ id: "hob", name: "Hob", sprite: "hob" } as AssistantSummary]} />);
    for (const piece of ["Hob", "想法 1", "因为甲", "来吧", "聊聊 不需要"]) expect(html).toContain(piece);
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  it("超过三张时先收着，带「全部 N 条」", () => {
    const four = ["1", "2", "3", "4"].map((id) => idea(id));
    const render = (ideas: typeof four) => renderToStaticMarkup(<IdeaCards ideas={ideas} assistants={[]} />);
    expect(render(four)).toContain("全部 4 条");
    expect(render(four.slice(0, 3))).not.toContain("全部");
  });
});
