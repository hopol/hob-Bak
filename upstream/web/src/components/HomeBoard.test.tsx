// 「动态」一整页：「聊聊」「收藏」「不感兴趣」收在每条右上角的「…」；不感兴趣的收成一行「已减少这类推荐 · 撤销」；收藏过的带一颗星。
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantSummary, Idea } from "../../../shared/types.ts";
import type { FeedPost } from "../api.ts";

const actions = vi.hoisted(() => ({ chatFeed: vi.fn(), reactFeed: vi.fn(), seenFeed: vi.fn(), starFeed: vi.fn(), chatIdea: vi.fn(), dismissIdea: vi.fn(), startIdea: vi.fn(), openFeedWatch: vi.fn(), unwatchFeed: vi.fn(), openFeed: vi.fn(), clearFeedFocus: vi.fn(), jumpToItem: vi.fn(), photoUrl: (path: string) => path, fileUrl: (path: string) => path, openApps: vi.fn(), openApp: vi.fn(), getKnowledgeEntry: vi.fn(), openEmbeddedImage: vi.fn(), openFilePreview: vi.fn(), setNotice: vi.fn() }));
const feed = vi.hoisted(() => ({ posts: [] as FeedPost[], ideas: [] as Idea[] }));

vi.mock("../store.ts", () => ({
  useApp: () => ({ assistants: [{ id: "hob", name: "Hob", sprite: "hob" }] as AssistantSummary[], feed: feed.posts, feedLoaded: true, feedError: null, feedFocusId: null, ideas: feed.ideas }),
  ...actions,
}));
vi.mock("../sprites.tsx", () => ({ Avatar: () => <span className="avatar" /> }));
vi.mock("./Chat.tsx", () => ({ examples: () => [], sendName: (name: string) => name }));
// 「…」里有哪几项直接摊开来看，点开菜单由 touch-hover 在浏览器里测
vi.mock("./CardMore.tsx", () => ({ CardMore: ({ items }: { items: { label: string }[] }) => <span className="card-more">{items.map((item) => item.label).join(" ")}</span>, onCard: () => () => undefined }));
vi.mock("./Panel.tsx", () => ({ activityParts: () => ["", ""] }));

import type { AppSummary } from "../../../shared/types.ts";
import { Apps, FeedPage, FeedRow, isFeedTextLong } from "./HomeBoard.tsx";

const at = "2026-11-27T01:30:00.000Z";
const posts: FeedPost[] = [
  { id: "f-1", assistantId: "hob", at, text: "周末的路线更新了。", unread: true },
  { id: "f-2", assistantId: "hob", at, text: "这条已经标了不感兴趣。", reaction: "less" },
  { id: "f-3", assistantId: "hob", at, text: "这条收藏了。", starred: true },
];

const renderFeed = () => {
  feed.posts = posts;
  return renderToStaticMarkup(<FeedPage />);
};

describe("动态一整页", () => {
  it("主动做结果标明来源、任务入口和两种反馈", () => {
    feed.posts = [{ id: "f-done", kind: "done", jobId: "t-guide", assistantId: "hob", at, text: "整理了观测条件对比。" }];
    const html = renderToStaticMarkup(<FeedPage />);
    expect(html).toContain("替你做了");
    expect(html).toContain("在对话中查看");
    expect(html).toContain('href="#/chat/hob"');
    expect(html).toContain("有用");
    expect(html).toContain("不再执行此类事项");
    expect(html).not.toContain("不感兴趣");
    feed.posts = [{ ...feed.posts[0], reaction: "stop" }];
    expect(renderToStaticMarkup(<FeedPage />)).toContain("已反馈：不再执行此类事项");
  });
  it("有回到对话的结果：列出文件、换成「去对话」，不再给任务入口；旧的照旧", () => {
    feed.posts = [{ id: "f-new", kind: "done", jobId: "t-guide", itemId: "i-told", files: [{ path: "/srv/out/行李清单.md", name: "行李清单.md", meta: "两页" }, { path: "/srv/out/路线.png", name: "路线.png" }], assistantId: "hob", at, text: "清单整理好了。" }];
    const html = renderToStaticMarkup(<FeedPage />);
    expect(html).toContain("去对话");
    expect(html).not.toContain("聊聊");
    expect(html).not.toContain("在对话中查看");
    expect(html).toContain("filecard");
    expect(html).toContain("行李清单.md");
    expect(html).toContain("imgcard");
    feed.posts = [{ id: "f-old", kind: "done", jobId: "t-guide", assistantId: "hob", at, text: "整理行李清单" }];
    const old = renderToStaticMarkup(<FeedPage />);
    expect(old).toContain("在对话中查看");
    expect(old).toContain("聊聊");
    expect(old).not.toContain("去对话");
  });
  it("每张卡片右上角收着三个动作；不感兴趣的收成一行，可以撤销", () => {
    const html = renderFeed();
    expect(html).toContain("card-more");
    expect(html).toContain("聊聊");
    expect(html).toContain("收藏");
    expect(html).toContain("不感兴趣");
    expect(html).toContain("已减少这类推荐");
    expect(html).toContain("撤销");
    expect(html).not.toContain("这条已经标了不感兴趣。");
  });

  it("收藏过的带一颗星、「…」里换成取消收藏；没看过的带未读点", () => {
    const html = renderFeed();
    expect(html).toContain("hf-starred");
    expect(html).toContain("取消收藏");
    expect(html).toContain("未查看");
  });

  it("动态正文按 Markdown 渲染分段、换行与行内格式", () => {
    feed.posts = [{ id: "f-md", assistantId: "hob", at, text: "第一段 **重点**。\n第二行补充。\n\n- 列表一\n- 列表二" }];
    const html = renderToStaticMarkup(<FeedPage />);
    expect(html).toContain("hf-text md");
    expect(html).toContain("<strong>重点</strong>");
    expect(html).toContain("<br>");
    expect(html).toContain("<ul>");
    expect(html).toContain("<li>列表一</li>");
  });

  it("灵感在动态上面；一条都没有就不出现", () => {
    feed.ideas = [{ id: "i-1", assistantId: "hob", at, text: "周末理一遍书架？", action: "来吧", say: "来吧。", why: "你提过两次。" }];
    const html = renderFeed();
    expect(html).toContain("<h1>发现</h1>");
    expect(html.indexOf("周末理一遍书架？")).toBeLessThan(html.indexOf("周末的路线更新了。"));
    feed.ideas = [];
    expect(renderFeed()).not.toContain("灵感");
  });

  it("没有动态时说实话，不用空卡片占位，不显示副标题说明句", () => {
    feed.posts = [];
    const html = renderToStaticMarkup(<FeedPage />);
    expect(html).toContain("暂无动态");
    expect(html).not.toContain("hf-text");
    expect(html).not.toContain("助手按你聊过的事找来的内容");
  });

  it("短动态不渲染展开按钮，阈值含 2.5rem 迟滞余量且随 rem 缩放", () => {
    expect(isFeedTextLong(220, 16)).toBe(false);
    expect(isFeedTextLong(260, 16)).toBe(false);
    expect(isFeedTextLong(261, 16)).toBe(true);
    expect(isFeedTextLong(325, 20)).toBe(false);
    expect(isFeedTextLong(326, 20)).toBe(true);

    feed.posts = [{ id: "f-short", assistantId: "hob", at, text: "简短三条以内的日常动态。" }];
    const html = renderToStaticMarkup(<FeedPage />);
    expect(html).not.toContain("hf-toggle");
    expect(html).not.toContain("展开全文");
    expect(html).not.toContain("collapsed");
  });
});

describe("动态正文展开/收起交互", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  });

  class MiniNode {
    nodeType: number;
    parentNode: MiniElement | null = null;
    childNodes: MiniNode[] = [];
    ownerDocument: MiniDocument;
    constructor(nodeType: number, doc: MiniDocument) {
      this.nodeType = nodeType;
      this.ownerDocument = doc;
    }
    get firstChild() { return this.childNodes[0] ?? null; }
    get nextSibling(): MiniNode | null {
      if (!this.parentNode) return null;
      const i = this.parentNode.childNodes.indexOf(this);
      return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
    }
    appendChild(child: MiniNode) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this as unknown as MiniElement;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child: MiniNode, ref: MiniNode | null) {
      if (!ref) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this as unknown as MiniElement;
      const i = this.childNodes.indexOf(ref);
      if (i < 0) this.childNodes.push(child);
      else this.childNodes.splice(i, 0, child);
      return child;
    }
    removeChild(child: MiniNode) {
      const i = this.childNodes.indexOf(child);
      if (i >= 0) this.childNodes.splice(i, 1);
      child.parentNode = null;
      return child;
    }
    get textContent(): string {
      return this.childNodes.map((child) => child.textContent).join("");
    }
    set textContent(v: string) {
      this.childNodes = v ? [new MiniText(String(v), this.ownerDocument)] : [];
    }
  }

  class MiniText extends MiniNode {
    nodeValue: string;
    constructor(text: string, doc: MiniDocument) { super(3, doc); this.nodeValue = text; }
    set data(v: string) { this.nodeValue = v; }
    override get textContent() { return this.nodeValue; }
  }

  class MiniElement extends MiniNode {
    tagName: string;
    nodeName: string;
    attributes = new Map<string, string>();
    style: Record<string, string> = {};
    listeners = new Map<string, Array<(event: unknown) => void>>();
    innerHTML = "";
    scrollHeight = 0;
    rectTop = 0;
    scrollIntoView = vi.fn();
    constructor(tag: string, doc: MiniDocument) {
      super(1, doc);
      this.tagName = tag.toUpperCase();
      this.nodeName = this.tagName;
    }
    get className() { return this.attributes.get("class") ?? ""; }
    set className(v: string) { this.attributes.set("class", v); }
    get firstElementChild(): MiniElement | null {
      return (this.childNodes.find((n) => n instanceof MiniElement) as MiniElement | undefined) ?? null;
    }
    setAttribute(k: string, v: string) { this.attributes.set(k, String(v)); }
    getAttribute(k: string) { return this.attributes.get(k) ?? null; }
    removeAttribute(k: string) { this.attributes.delete(k); }
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type: string, fn: (event: unknown) => void) {
      const list = this.listeners.get(type);
      if (list) this.listeners.set(type, list.filter((item) => item !== fn));
    }
    getBoundingClientRect() {
      return { top: this.rectTop, bottom: this.rectTop + this.scrollHeight, left: 0, right: 400, width: 400, height: this.scrollHeight };
    }
    closest(selector: string): MiniElement | null {
      let cur: MiniElement | null = this;
      while (cur) {
        if (selector.startsWith(".") && cur.className.split(/\s+/).includes(selector.slice(1))) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    findAll(pred: (el: MiniElement) => boolean): MiniElement[] {
      const out: MiniElement[] = [];
      const walk = (n: MiniNode) => {
        if (n instanceof MiniElement && pred(n)) out.push(n);
        for (const c of n.childNodes) walk(c);
      };
      walk(this);
      return out;
    }
  }

  class MiniDocument extends MiniNode {
    defaultView: Record<string, unknown> = {};
    documentElement: MiniElement;
    body: MiniElement;
    activeElement: MiniElement | null = null;
    constructor() {
      super(9, null as unknown as MiniDocument);
      this.ownerDocument = this;
      this.documentElement = new MiniElement("html", this);
      this.body = new MiniElement("body", this);
      this.appendChild(this.documentElement);
      this.documentElement.appendChild(this.body);
    }
    createElement(tag: string) { return new MiniElement(tag, this); }
    createElementNS(_ns: string, tag: string) { return new MiniElement(tag, this); }
    createTextNode(text: string) { return new MiniText(text, this); }
    createComment() { return new MiniNode(8, this); }
    addEventListener() {}
    removeEventListener() {}
  }

  it("长动态默认折叠并显示「展开全文」，点击切换为「收起」，收起且顶部滚出视口时滚回卡片", async () => {
    vi.useFakeTimers();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const doc = new MiniDocument();
    let triggerResize: (() => void) | undefined;
    const win = {
      document: doc,
      Element: MiniElement,
      HTMLElement: MiniElement,
      HTMLIFrameElement: class {},
      HTMLImageElement: class {},
      Node: MiniNode,
      setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
      clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
      addEventListener() {},
      removeEventListener() {},
    };
    doc.defaultView = win;
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("Element", MiniElement);
    vi.stubGlobal("HTMLElement", MiniElement);
    vi.stubGlobal("HTMLIFrameElement", win.HTMLIFrameElement);
    vi.stubGlobal("HTMLImageElement", win.HTMLImageElement);
    vi.stubGlobal("Node", MiniNode);
    vi.stubGlobal("getComputedStyle", () => ({ fontSize: "16px" }));
    vi.stubGlobal("ResizeObserver", class {
      constructor(cb: () => void) { triggerResize = cb; }
      observe() {}
      disconnect() {}
    });

    const { createRoot } = await import("react-dom/client");
    const host = doc.createElement("div");
    host.className = "feed-card";
    doc.body.appendChild(host);
    const root = createRoot(host as unknown as Element);

    const post: FeedPost = {
      id: "f-long",
      assistantId: "hob",
      at,
      text: Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 段正文内容。`).join("\n\n"),
    };

    await act(async () => {
      root.render(createElement(FeedRow, { post, page: true }));
    });
    const wrap = host.findAll((el) => el.className.split(/\s+/).includes("hf-text-wrap"))[0]!;
    expect(wrap.className).not.toContain("collapsed");
    expect(host.findAll((el) => el.className.split(/\s+/).includes("hf-toggle"))).toHaveLength(0);

    // 模拟真实渲染超过 13.75rem + 2.5rem = 260px
    wrap.scrollHeight = 480;
    await act(async () => {
      triggerResize?.();
    });
    expect(wrap.className).toContain("collapsed");
    let btn = host.findAll((el) => el.className.split(/\s+/).includes("disclosure-row"))[0]!;
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(btn.textContent).toContain("展开全文");

    // React 19 事件委托挂载在 root 容器（host）上，找到 button 上的 React props 回调触发真实点击
    const getOnClick = (el: MiniElement) => {
      const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
      return key ? (el as unknown as Record<string, { onClick?: () => void }>)[key]?.onClick : undefined;
    };

    await act(async () => {
      getOnClick(btn)?.();
    });
    expect(wrap.className).not.toContain("collapsed");
    btn = host.findAll((el) => el.className.split(/\s+/).includes("disclosure-row"))[0]!;
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(btn.textContent).toContain("收起");

    // 模拟整张卡片顶部已滚出视口上方，点击「收起」应调用 scrollIntoView
    host.rectTop = -180;
    await act(async () => {
      getOnClick(btn)?.();
    });
    expect(wrap.className).toContain("collapsed");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(btn.textContent).toContain("展开全文");
    expect(host.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

    await act(async () => {
      root.unmount();
    });
  });
});

describe("首页应用快捷入口", () => {
  const mkApp = (id: string, name: string, extra: Partial<AppSummary> = {}): AppSummary => ({
    id,
    name,
    summary: "",
    assistantId: "hob",
    status: "running",
    since: at,
    autostart: true,
    ...extra,
  });

  it("统一用图标+名称+必要副文案，不再嵌网页缩略图 iframe 或孤立状态点", () => {
    const html = renderToStaticMarkup(
      <Apps
        apps={[
          mkApp("daka", "每日打卡", { web: { access: "private" }, url: "http://example.test/daka/", visitsToday: 4, icon: { kind: "image", url: "mock/app-icons/daka.svg" } }),
          mkApp("orders", "小店订单", { icon: { kind: "preset", name: "orders", color: "orange" } }),
          mkApp("stock", "库存盘点", { web: { access: "private" }, unavailable: "端口未映射" }),
        ]}
      />,
    );
    expect(html).toContain("app-icon");
    expect(html).toContain("每日打卡");
    expect(html).toContain("今日 4 次访问");
    expect(html).toContain("小店订单");
    expect(html).toContain("库存盘点");
    expect(html).toContain("地址无法打开");
    expect(html).toContain("ha-sub warn");
    expect(html).not.toContain("ha-frame");
    expect(html).not.toContain("ha-dot");
    expect(html).not.toContain("<iframe");
  });
});
