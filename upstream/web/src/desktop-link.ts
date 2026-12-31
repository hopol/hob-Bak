import RFB from "@novnc/novnc";
import { desktopVncUrl } from "./desktop-vnc.ts";

/**
 * 一块屏幕的画面。同一块屏幕在页面里只有一条连接：小屏、展开、接管、全屏换来换去，画面搬过去接着用，不重新连。
 * 几个组件同时要（全屏盖在右栏上），画面给最上面那个，它关了再还回来。
 */
export interface DesktopLink {
  /** 打开时手上就有画面（接过来的，或垫着断开前最后一帧），不用显示「正在连接」 */
  carried: boolean;
  rfb: RFB;
  setViewOnly(viewOnly: boolean): void;
  /** 组件不用它了：等一小会儿看有没有人接手，没有就断开 */
  close(): void;
}

interface Holder {
  target: HTMLElement;
  /** 右栏小屏：只看画面，不算「在看」，屏幕到点照样回收 */
  preview: boolean;
  /** 盖在别的画面上面（全屏） */
  over: boolean;
  quality: number;
  viewOnly: boolean;
}
interface Live {
  rfb: RFB;
  ws: WebSocket;
  host: HTMLDivElement;
  screen: string;
  ready: boolean;
  watching: boolean;
  canvas?: HTMLCanvasElement;
  holders: Holder[];
  heardAt: number;
  /** 问过一声还没有回音：什么时候问的 */
  askedAt?: number;
  idle?: ReturnType<typeof setTimeout>;
  probe: ReturnType<typeof setInterval>;
}

const lives = new Map<string, Live>();
/** 正看着时断开的画面：原地停在最后一帧，重连上再换掉 */
const held = new Map<string, { host: HTMLDivElement; at: number }>();
const HANDOVER_MS = 500;
const HELD_MS = 30_000;
const PROBE_MS = 4_000;
const DEAD_MS = 5_000;
/** RFB 的 FramebufferUpdateRequest：要左上角 1×1 的画面，服务端一定会回。没有回音就是路上断了。 */
const PROBE = new Uint8Array([3, 0, 0, 0, 0, 0, 0, 1, 0, 1]);

/** 这块屏幕现在有没有正连着的画面。 */
export function desktopLive(screen: string): boolean {
  return Boolean(lives.get(screen)?.ready);
}

/** 手上有没有这块屏幕的画面：连着的，或刚断开停在最后一帧的。 */
export function desktopHeld(screen: string): boolean {
  const still = held.get(screen);
  return desktopLive(screen) || Boolean(still && Date.now() - still.at < HELD_MS);
}

function connect(id: string, screen: string, target: HTMLElement): Live {
  const host = document.createElement("div");
  host.className = "desktop-link";
  const still = desktopHeld(screen) ? held.get(screen)?.host.querySelector("canvas") : undefined;
  held.delete(screen);
  target.replaceChildren(host);
  if (still) holdLastFrame(still, host);
  const ws = new WebSocket(desktopVncUrl(id, screen, true));
  const live: Live = { rfb: new RFB(host, ws), ws, host, screen, ready: false, watching: false, holders: [], heardAt: Date.now(), probe: setInterval(() => probe(live), PROBE_MS / 2) };
  ws.addEventListener("message", () => { live.heardAt = Date.now(); live.askedAt = undefined; });
  live.rfb.addEventListener("connect", () => {
    live.ready = true;
    live.canvas = host.querySelector<HTMLCanvasElement>("canvas:not(.desktop-still)") ?? undefined;
    settle(live);
  });
  live.rfb.addEventListener("disconnect", () => drop(live));
  lives.set(screen, live);
  return live;
}

/** 画面交给最上面的组件，按它的要求设好；换用法只告诉服务端「在不在看」。 */
function settle(live: Live): void {
  const top = live.holders.findLast((holder) => holder.over) ?? live.holders.at(-1);
  if (!top) return;
  if (live.host.parentElement !== top.target) top.target.replaceChildren(live.host);
  live.rfb.viewOnly = top.viewOnly;
  live.rfb.scaleViewport = true;
  live.rfb.resizeSession = false;
  live.rfb.qualityLevel = top.quality;
  live.rfb.compressionLevel = top.quality > 3 ? 2 : 9;
  const watching = live.holders.some((holder) => !holder.preview);
  if (live.ready && watching !== live.watching) {
    live.watching = watching;
    live.ws.send(watching ? "watch" : "preview");
  }
}

/** 画面不动时也问一声：路上断了，浏览器自己要很久才知道，画面就一直停在那儿。 */
function probe(live: Live): void {
  if (!live.ready || document.hidden) { live.askedAt = undefined; return; }
  if (live.askedAt !== undefined) {
    if (Date.now() - live.askedAt < DEAD_MS) return;
    // noVNC 要等对方应一声才算断开，线已经不通了，不等它
    drop(live);
    live.rfb.dispatchEvent(new CustomEvent("disconnect"));
    live.rfb.disconnect();
  } else if (Date.now() - live.heardAt >= PROBE_MS && live.ws.readyState === WebSocket.OPEN) {
    live.askedAt = Date.now();
    live.ws.send(PROBE);
  }
}

function drop(live: Live): void {
  clearTimeout(live.idle);
  clearInterval(live.probe);
  if (held.get(live.screen)?.host === live.host) return;
  if (lives.get(live.screen) !== live) { live.host.remove(); return; }
  lives.delete(live.screen);
  const canvas = live.canvas;
  if (!live.ready || !canvas) { live.host.remove(); return; }
  canvas.removeAttribute("style");
  canvas.className = "desktop-still";
  live.host.replaceChildren(canvas);
  held.set(live.screen, { host: live.host, at: Date.now() });
}

export function openDesktopLink(target: HTMLElement, { id, screen, quality, preview = false, over = false, on }: { id: string; screen: string; quality: number; preview?: boolean; over?: boolean; on: Record<string, (event: Event) => void> }): DesktopLink {
  const carried = desktopHeld(screen);
  const existing = lives.get(screen);
  const live = existing ?? connect(id, screen, target);
  clearTimeout(live.idle);
  const holder: Holder = { target, preview, over, quality, viewOnly: true };
  live.holders.push(holder);
  settle(live);
  const { rfb } = live;
  for (const [type, fn] of Object.entries(on)) rfb.addEventListener(type, fn);
  let closed = false;
  if (live.ready) queueMicrotask(() => { if (!closed) on.connect?.(new Event("connect")); });
  return {
    rfb,
    carried,
    setViewOnly(viewOnly) { holder.viewOnly = viewOnly; settle(live); },
    close() {
      if (closed) return;
      closed = true;
      for (const [type, fn] of Object.entries(on)) rfb.removeEventListener(type, fn);
      live.holders = live.holders.filter((entry) => entry !== holder);
      if (lives.get(screen) !== live) return;
      if (live.holders.length) { settle(live); return; }
      rfb.viewOnly = true;
      live.idle = setTimeout(() => { lives.delete(screen); rfb.disconnect(); }, HANDOVER_MS);
    },
  };
}

/** 新画面画出来之前盖着断开前的最后一帧。 */
function holdLastFrame(still: HTMLCanvasElement, host: HTMLElement): void {
  host.append(still);
  const since = Date.now();
  const timer = setInterval(() => {
    const canvas = host.querySelector<HTMLCanvasElement>("canvas:not(.desktop-still)");
    // 没画过的地方是透明的
    const painted = canvas?.width && canvas.getContext("2d")!.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data[3];
    if (!painted && Date.now() - since < 8_000) return;
    clearInterval(timer);
    still.remove();
  }, 50);
}
