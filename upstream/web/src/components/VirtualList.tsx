import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ScrollTarget } from "../store.ts";

export interface VirtualRow {
  key: string;
  itemIds: readonly string[];
  domIds?: readonly string[];
  estHeight: number;
  node: ReactNode;
}

export interface VirtualViewportProps {
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  expectRef?: React.RefObject<number>;
  pinnedRef?: React.RefObject<boolean>;
  resetKey?: string;
  targetKey?: string | null;
  scrollTarget?: ScrollTarget | null;
  hasMoreAfter?: boolean;
}

const OVERSCAN_PX = 900;
const HYSTERESIS_PX = 350;
const INITIAL_PX = 2400;
/** 这么久没有滚动就算停下了 */
const REST_MS = 120;

/** 每个滚动容器顶部留白少留了多少（滚动途中的差值先记在这里，停下来再归位）；算「离顶还有多远」时要加上。 */
export const heldAbove = new WeakMap<HTMLElement, number>();

function computeOffsets(rows: readonly VirtualRow[], heights: Map<string, number>): Float64Array {
  const tops = new Float64Array(rows.length + 1);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    tops[i + 1] = tops[i]! + (heights.get(row.key) ?? row.estHeight);
  }
  return tops;
}

function computeTailRange(rows: readonly VirtualRow[], tops: Float64Array): { start: number; end: number } {
  const n = rows.length;
  if (!n) return { start: 0, end: 0 };
  const total = tops[n]!;
  let start = n - 1;
  while (start > 0 && total - tops[start]! < INITIAL_PX) start -= 1;
  return { start, end: n };
}

function computeTargetRange(rows: readonly VirtualRow[], tops: Float64Array, targetIdx: number): { start: number; end: number } {
  const n = rows.length;
  if (!n || targetIdx < 0 || targetIdx >= n) return computeTailRange(rows, tops);
  let start = targetIdx;
  while (start > 0 && (tops[targetIdx]! - tops[start]! < OVERSCAN_PX + 300 || targetIdx - start < 8)) start -= 1;
  let end = targetIdx + 1;
  while (end < n && (tops[end]! - tops[targetIdx + 1]! < OVERSCAN_PX + 300 || end - (targetIdx + 1) < 8)) end += 1;
  return { start, end };
}

function findTargetIndex(rows: readonly VirtualRow[], target: ScrollTarget | null | undefined, targetKey: string | null | undefined): number {
  if (!target || !target.ready || !targetKey || target.key !== targetKey) return -1;
  if (target.domId) return rows.findIndex((r) => r.domIds?.includes(target.domId!));
  if (target.itemId) return rows.findIndex((r) => r.itemIds.includes(target.itemId!));
  return -1;
}

function findPrependShift(rows: readonly VirtualRow[], prevFirstKey: string | undefined, prevFirstItemId: string | undefined): number {
  if (!prevFirstKey || !rows.length || rows[0]!.key === prevFirstKey) return 0;
  const byKey = rows.findIndex((r) => r.key === prevFirstKey);
  if (byKey > 0) return byKey;
  if (prevFirstItemId) {
    const byItem = rows.findIndex((r) => r.itemIds.includes(prevFirstItemId));
    if (byItem > 0) return byItem;
  }
  return 0;
}

function getListStart(scrollEl: HTMLElement, topSpacer: HTMLElement | null): number {
  if (!topSpacer) return 0;
  return scrollEl.scrollTop + (topSpacer.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top);
}

interface Anchor {
  id: string;
  /** 在滚动内容里的位置（不是屏幕位置），这样中间又滚了一段也不影响比较 */
  at: number;
}

const contentTop = (el: HTMLElement, node: HTMLElement) => node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;

/** 屏幕上最靠上的那条消息，它上面的内容怎么变，它都该待在原地。 */
function findAnchor(el: HTMLElement): Anchor | null {
  const top = el.getBoundingClientRect().top;
  for (const node of el.querySelectorAll<HTMLElement>("[data-item-id]")) {
    if (node.getBoundingClientRect().bottom > top) return { id: node.dataset.itemId!, at: contentTop(el, node) };
  }
  return null;
}

function clampRangeForView(rows: readonly VirtualRow[], tops: Float64Array, viewTop: number, viewBottom: number): { start: number; end: number } {
  const n = rows.length;
  if (!n) return { start: 0, end: 0 };
  const wantTop = viewTop - OVERSCAN_PX;
  const wantBottom = viewBottom + OVERSCAN_PX;
  let start = 0;
  while (start < n - 1 && tops[start + 1]! < wantTop) start += 1;
  let end = start + 1;
  while (end < n && tops[end]! < wantBottom) end += 1;
  return { start, end };
}

export function VirtualList({
  rows,
  scrollRef,
  expectRef,
  pinnedRef,
  resetKey = "",
  targetKey,
  scrollTarget,
}: { rows: readonly VirtualRow[] } & VirtualViewportProps) {
  // 无滚动容器（单测 SSR renderToStaticMarkup 等）直接渲染原始列表，保持 zero overhead
  if (!scrollRef) {
    return <>{rows.map((row) => <Fragment key={row.key}>{row.node}</Fragment>)}</>;
  }
  return (
    <VirtualizedBody
      rows={rows}
      scrollRef={scrollRef}
      expectRef={expectRef}
      pinnedRef={pinnedRef}
      resetKey={resetKey}
      targetKey={targetKey}
      scrollTarget={scrollTarget}
    />
  );
}

function VirtualizedBody({
  rows,
  scrollRef,
  expectRef,
  pinnedRef,
  resetKey,
  targetKey,
  scrollTarget,
}: { rows: readonly VirtualRow[]; scrollRef: React.RefObject<HTMLDivElement | null>; resetKey: string } & Omit<VirtualViewportProps, "scrollRef" | "resetKey">) {
  const heightsRef = useRef<Map<string, number>>(new Map());
  const topSpacerRef = useRef<HTMLDivElement>(null);
  const bottomSpacerRef = useRef<HTMLDivElement>(null);
  const rowNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const metaRef = useRef<{
    resetKey: string;
    len: number;
    firstKey?: string;
    firstItemId?: string;
    appliedTargetNonce: number;
  }>({ resetKey: "", len: 0, appliedTargetNonce: -1 });
  const anchorRef = useRef<Anchor | null>(null);
  /** 顶部留白比算出来的多多少 */
  const slackRef = useRef(0);
  const movingRef = useRef(false);

  const tops = computeOffsets(rows, heightsRef.current);
  const targetIdx = findTargetIndex(rows, scrollTarget, targetKey);
  const [range, setRange] = useState<{ start: number; end: number }>(() =>
    targetIdx !== -1 ? computeTargetRange(rows, tops, targetIdx) : computeTailRange(rows, tops),
  );

  // 同步计算本次渲染要画的窗口，避免切换会话/跳转/前插分页时出现一帧空洞或锚点卸载
  const prev = metaRef.current;
  let curStart = Math.max(0, Math.min(range.start, rows.length));
  let curEnd = Math.max(curStart, Math.min(range.end, rows.length));
  let nextAppliedTargetNonce = prev.appliedTargetNonce;

  if (prev.resetKey !== resetKey) {
    heightsRef.current.clear();
    const freshTops = computeOffsets(rows, heightsRef.current);
    const next = targetIdx !== -1 ? computeTargetRange(rows, freshTops, targetIdx) : computeTailRange(rows, freshTops);
    curStart = next.start;
    curEnd = next.end;
    if (targetIdx !== -1 && scrollTarget) nextAppliedTargetNonce = scrollTarget.nonce;
  } else if (targetIdx !== -1 && scrollTarget && scrollTarget.nonce !== prev.appliedTargetNonce) {
    const next = computeTargetRange(rows, tops, targetIdx);
    curStart = next.start;
    curEnd = next.end;
    nextAppliedTargetNonce = scrollTarget.nonce;
  } else {
    const prependShift = findPrependShift(rows, prev.firstKey, prev.firstItemId);
    if (prependShift > 0) {
      curStart = Math.max(0, curStart + prependShift - (curStart === 0 ? 12 : 0));
      curEnd = Math.min(rows.length, Math.max(curEnd + prependShift, curStart + 1));
    } else if (curEnd === prev.len && rows.length > prev.len && (pinnedRef?.current || rows.length - prev.len <= 4)) {
      curEnd = rows.length;
    }
  }

  // 让 ResizeObserver / scroll 回调永远拿到最新的 rows 与区间
  const activeTops = prev.resetKey !== resetKey ? computeOffsets(rows, heightsRef.current) : tops;
  const topPad = activeTops[curStart] ?? 0;
  const latestRef = useRef({ rows, curStart, curEnd, topPad });
  latestRef.current = { rows, curStart, curEnd, topPad };
  // 换了会话、跳到某条消息时位置由别处定，旧锚点和记着的差值作废
  const moved = prev.resetKey !== resetKey || prev.appliedTargetNonce !== nextAppliedTargetNonce;
  const topHeight = curStart === 0 || moved ? topPad : Math.max(0, topPad + slackRef.current);
  const bottomPad = Math.max(0, (activeTops[rows.length] ?? 0) - (activeTops[curEnd] ?? 0));

  const syncRangeFromScroll = () => {
    const el = scrollRef.current;
    const { rows: curRows, curStart: s, curEnd: e } = latestRef.current;
    const n = curRows.length;
    if (!el || !n) return;
    const curTops = computeOffsets(curRows, heightsRef.current);
    const listStart = getListStart(el, topSpacerRef.current);
    const viewTop = el.scrollTop - listStart - slackRef.current;
    const viewBottom = viewTop + el.clientHeight;
    const needTop = s > 0 && curTops[s]! > viewTop - (OVERSCAN_PX - HYSTERESIS_PX);
    const needBottom = e < n && curTops[e]! < viewBottom + (OVERSCAN_PX - HYSTERESIS_PX);
    const excessTop = s > 0 && curTops[s]! < viewTop - (OVERSCAN_PX + HYSTERESIS_PX * 2);
    const excessBottom = e < n && curTops[e]! > viewBottom + (OVERSCAN_PX + HYSTERESIS_PX * 2);
    if (!needTop && !needBottom && !excessTop && !excessBottom) return;
    const next = clampRangeForView(curRows, curTops, viewTop, viewBottom);
    setRange((r) => (r.start === next.start && r.end === next.end ? r : next));
  };
  const syncRef = useRef(syncRangeFromScroll);
  syncRef.current = syncRangeFromScroll;

  const observerRef = useRef<ResizeObserver | null>(null);
  const observedRef = useRef<Set<HTMLDivElement>>(new Set());

  // 上面的内容变高变矮（新挂上的消息量出真实高度、图片晚到、前面插进一页、栏宽变了），把滚动位置让回去，正在看的那条不动。
  // 贴底时不管，由 Chat 的 useStickToBottom 跟到底。
  // 滚动途中不碰滚动位置，iPhone 上一碰惯性就断：差值先从顶部留白里扣，留白不够或者停下来了才真的让位。
  const setTopPad = (height: number) => {
    if (topSpacerRef.current) topSpacerRef.current.style.height = `${height}px`;
    slackRef.current = height - latestRef.current.topPad;
    if (scrollRef.current) heldAbove.set(scrollRef.current, -slackRef.current);
  };
  const holdRef = useRef(() => {});
  holdRef.current = () => {
    const el = scrollRef.current;
    if (!el) return;
    const anchor = anchorRef.current;
    if (anchor && !pinnedRef?.current) {
      const node = el.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(anchor.id)}"]`);
      const shift = node ? contentTop(el, node) - anchor.at : 0;
      if (Math.abs(shift) >= 0.5) {
        const pad = latestRef.current.topPad + slackRef.current;
        if (movingRef.current && latestRef.current.curStart > 0 && pad >= shift) setTopPad(pad - shift);
        else {
          el.scrollTop += shift;
          if (expectRef) expectRef.current = el.scrollTop;
        }
      }
    }
    anchorRef.current = findAnchor(el);
  };

  const restRef = useRef(() => {});
  restRef.current = () => {
    movingRef.current = false;
    const el = scrollRef.current;
    const slack = slackRef.current;
    if (!el || !slack) return;
    setTopPad(latestRef.current.topPad);
    el.scrollTop -= slack;
    if (expectRef) expectRef.current = el.scrollTop;
    anchorRef.current = findAnchor(el);
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // 回调在排版之后、绘制之前跑，在这里让位画面上看不到跳
    const ro = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        const key = (target as HTMLElement).dataset.vkey;
        const height = target.getBoundingClientRect().height;
        if (key && height > 0) heightsRef.current.set(key, height);
      }
      holdRef.current();
      syncRef.current();
    });
    observerRef.current = ro;
    for (const node of rowNodesRef.current.values()) {
      ro.observe(node);
      observedRef.current.add(node);
    }
    let touching = false;
    let timer = 0;
    const waitForRest = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { if (!touching) restRef.current(); }, REST_MS);
    };
    const onScroll = () => {
      movingRef.current = true;
      anchorRef.current = findAnchor(el);
      syncRef.current();
      waitForRest();
    };
    const onTouch = (event: TouchEvent) => {
      touching = event.touches.length > 0;
      if (!touching) waitForRest();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    for (const type of ["touchstart", "touchend", "touchcancel"] as const) el.addEventListener(type, onTouch, { passive: true });
    return () => {
      window.clearTimeout(timer);
      el.removeEventListener("scroll", onScroll);
      for (const type of ["touchstart", "touchend", "touchcancel"] as const) el.removeEventListener(type, onTouch);
      ro.disconnect();
      observedRef.current.clear();
      observerRef.current = null;
    };
  }, [scrollRef, expectRef, pinnedRef]);

  useLayoutEffect(() => {
    // 留白先对上再量别的：总高度一旦短一截，浏览器会把滚动位置压回去
    if (moved) anchorRef.current = null;
    setTopPad(topHeight);

    // 测量当前挂在 DOM 上的每行真实高度，供后续滚动/翻页计算精确使用
    const activeNodes = new Set<HTMLDivElement>();
    for (let i = curStart; i < curEnd && i < rows.length; i++) {
      const row = rows[i]!;
      const node = rowNodesRef.current.get(row.key);
      if (!node) continue;
      activeNodes.add(node);
      const h = node.getBoundingClientRect().height;
      if (h > 0) heightsRef.current.set(row.key, h);
    }
    const ro = observerRef.current;
    if (ro) {
      for (const node of observedRef.current) {
        if (!activeNodes.has(node)) {
          ro.unobserve(node);
          observedRef.current.delete(node);
        }
      }
      for (const node of activeNodes) {
        if (!observedRef.current.has(node)) {
          ro.observe(node);
          observedRef.current.add(node);
        }
      }
    }

    holdRef.current();

    // 清理已经不在当前会话里的缓存，防止长期切换对话无限增长
    if (heightsRef.current.size > rows.length + 120) {
      const keep = new Set(rows.map((r) => r.key));
      for (const key of heightsRef.current.keys()) if (!keep.has(key)) heightsRef.current.delete(key);
    }

    metaRef.current = {
      resetKey,
      len: rows.length,
      firstKey: rows[0]?.key,
      firstItemId: rows[0]?.itemIds[0],
      appliedTargetNonce: nextAppliedTargetNonce,
    };

    if (range.start !== curStart || range.end !== curEnd) {
      setRange({ start: curStart, end: curEnd });
    }
  });

  const visible: ReactNode[] = [];
  for (let i = curStart; i < curEnd && i < rows.length; i++) {
    const row = rows[i]!;
    visible.push(
      <div
        key={row.key}
        className="vrow"
        data-vkey={row.key}
        ref={(el) => {
          if (el) rowNodesRef.current.set(row.key, el);
          else rowNodesRef.current.delete(row.key);
        }}
      >
        {row.node}
      </div>,
    );
  }

  return (
    <>
      <div ref={topSpacerRef} className="vspacer" aria-hidden="true" style={{ height: topHeight }} />
      {visible}
      <div ref={bottomSpacerRef} className="vspacer" aria-hidden="true" style={{ height: bottomPad }} />
    </>
  );
}
