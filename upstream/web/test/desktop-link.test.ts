import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 只够搬画面用的假 DOM */
class El {
  className = "";
  width = 1280;
  height = 800;
  children: El[] = [];
  parentElement: El | null = null;
  constructor(readonly tag: string) {}
  append(child: El) { child.remove(); this.children.push(child); child.parentElement = this; }
  replaceChildren(...next: El[]) { for (const child of [...this.children]) child.remove(); for (const child of next) this.append(child); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((el) => el !== this); this.parentElement = null; }
  removeAttribute() {}
  getContext() { return { getImageData: () => ({ data: [0, 0, 0, 0] }) }; }
  querySelector(): El | null { return this.children.find((el) => el.tag === "canvas") ?? null; }
}

const made: FakeRfb[] = [];
class FakeRfb extends EventTarget {
  viewOnly = false;
  qualityLevel = 0;
  constructor(host: El, readonly ws: FakeSocket) { super(); host.append(new El("canvas")); made.push(this); }
  disconnect = vi.fn(() => { this.dispatchEvent(new Event("disconnect")); });
}
class FakeSocket extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  sent: unknown[] = [];
  constructor(readonly url: string) { super(); }
  send(data: unknown) { this.sent.push(data); }
}

vi.mock("@novnc/novnc", () => ({ default: FakeRfb }));
vi.stubGlobal("location", { protocol: "http:", host: "127.0.0.1:1" });
vi.stubGlobal("WebSocket", FakeSocket);
vi.stubGlobal("document", { hidden: false, createElement: (tag: string) => new El(tag) });
const { desktopHeld, desktopLive, openDesktopLink } = await import("../src/desktop-link.ts");

const open = (screen: string, target: El, options: { preview?: boolean; over?: boolean; quality?: number; on?: Record<string, (event: Event) => void> } = {}) =>
  openDesktopLink(target as unknown as HTMLElement, { id: "client", screen, quality: 3, on: {}, ...options });
const texts = (rfb: FakeRfb) => rfb.ws.sent.filter((data) => typeof data === "string");

beforeEach(() => { vi.useFakeTimers(); made.length = 0; });
afterEach(() => { vi.runOnlyPendingTimers(); vi.useRealTimers(); });

describe("一块屏幕一条连接", () => {
  it("小屏、接管、全屏来回换都用同一条，只告诉服务端在不在看；画面归最上面的，关了还回来", async () => {
    const [side, full] = [new El("div"), new El("div")];
    const mini = open("a", side, { preview: true });
    made[0].dispatchEvent(new Event("connect"));
    expect(texts(made[0])).toEqual([]);

    mini.close();
    const connected = vi.fn();
    const take = open("a", side, { quality: 6, on: { connect: connected } });
    await Promise.resolve();
    expect(take.carried).toBe(true);
    expect(connected).toHaveBeenCalledOnce();
    take.setViewOnly(false);
    expect(made[0]).toMatchObject({ viewOnly: false, qualityLevel: 6 });

    const fullscreen = open("a", full, { over: true, quality: 6 });
    expect([side.children.length, full.children.length, made[0].viewOnly]).toEqual([0, 1, true]);
    fullscreen.close();
    expect([side.children.length, full.children.length, made[0].viewOnly]).toEqual([1, 0, false]);

    take.close();
    const back = open("a", side, { preview: true });
    vi.advanceTimersByTime(600);
    expect(texts(made[0])).toEqual(["watch", "preview"]);
    expect(made).toHaveLength(1);
    back.close();
    vi.advanceTimersByTime(600);
    expect(desktopLive("a")).toBe(false);
  });

  it("线路没回音：十来秒内按断开处理，画面停在最后一帧，重连时先垫着", () => {
    const side = new El("div");
    const lost = vi.fn();
    const link = open("b", side, { on: { disconnect: lost } });
    made[0].dispatchEvent(new Event("connect"));
    // 有回音就一直连着
    for (let i = 0; i < 10; i++) { vi.advanceTimersByTime(3_000); made[0].ws.dispatchEvent(new Event("message")); }
    expect(lost).not.toHaveBeenCalled();
    vi.advanceTimersByTime(12_000);
    expect(lost).toHaveBeenCalled();
    expect(desktopLive("b")).toBe(false);
    expect(desktopHeld("b")).toBe(true);
    expect(side.children[0].children[0]).toMatchObject({ tag: "canvas", className: "desktop-still" });
    link.close();
    expect(open("b", side).carried).toBe(true);
    expect(made).toHaveLength(2);
  });
});
