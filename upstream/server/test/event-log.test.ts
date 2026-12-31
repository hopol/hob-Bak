import { describe, expect, it } from "vitest";
import type { EventSync, HobEvent } from "../../shared/types.ts";
import { Bus } from "../src/bus.ts";
import { EventLog } from "../src/event-log.ts";

const make = () => {
  const bus = new Bus();
  const log = new EventLog(bus);
  const emit = (...events: object[]) => { for (const event of events) bus.emit(event as HobEvent); };
  const since = (cursor: string) => {
    const got: string[] = [];
    log.attach(cursor, (data) => got.push(data))();
    return JSON.parse(got[0]) as EventSync;
  };
  return { log, emit, since };
};
const delta = (itemId: string, from: number, text: string) => ({ type: "delta", assistantId: "a", itemId, from, text });
const item = (id: string, text: string) => ({ type: "item", assistantId: "a", item: { id, kind: "assistant", text } });

describe("断线后补漏掉的事件", () => {
  it("只补游标之后的；状态只补最新一条，正文接成一段，任务过程只说哪些任务有过", () => {
    const { log, emit, since } = make();
    const start = log.cursor();
    emit(item("m1", ""), delta("m1", 0, "今天"));
    const middle = log.cursor();
    emit(
      { type: "job", job: { id: "t-1", status: "running" } },
      { type: "job_step", jobId: "t-1", step: { id: "s1" } },
      delta("m1", 2, "下午"),
      delta("m1", 4, "三点"),
      { type: "activity", jobId: "t-1", line: { text: "读文件" }, stats: {} },
      { type: "job", job: { id: "t-1", status: "done" } },
    );
    expect(since(middle)).toMatchObject({
      type: "synced", seq: 8, replayed: true, jobs: ["t-1"],
      events: [delta("m1", 0, "今天下午三点"), { type: "job", job: { id: "t-1", status: "done" } }],
    });
    // 从头补：先有这条回复，再有它的字
    expect(since(start).events).toEqual([item("m1", ""), delta("m1", 0, "今天下午三点"), { type: "job", job: { id: "t-1", status: "done" } }]);
    // 写完的整条正文代替前面一段段的
    emit(item("m1", "今天下午三点"));
    expect(since(middle).events).toEqual([item("m1", "今天下午三点"), { type: "job", job: { id: "t-1", status: "done" } }]);
    expect(since(log.cursor())).toMatchObject({ replayed: true, events: [], jobs: [] });
  });

  it("出错重试从头再写时，补的是重写的那一段", () => {
    const { log, emit, since } = make();
    const start = log.cursor();
    emit(delta("m1", 0, "第一次写的"), delta("m1", 0, "重"), delta("m1", 1, "写"));
    expect(since(start).events).toEqual([delta("m1", 0, "重写")]);
  });

  it("第一次连、服务重启过、隔得太久放不下了，都说补不了", () => {
    const { log, emit, since } = make();
    expect(since("")).toMatchObject({ replayed: false });
    const old = log.cursor();
    expect(since(make().log.cursor())).toMatchObject({ replayed: false });
    expect(since(`${old.split(".")[0]}.99`)).toMatchObject({ replayed: false });
    for (let i = 0; i < 9; i++) emit(item(`m${i}`, "长".repeat(50_000)));
    expect(since(old)).toEqual({ type: "synced", epoch: old.split(".")[0], seq: 9, replayed: false });
    emit({ type: "rules" });
    expect(since(`${old.split(".")[0]}.9`)).toMatchObject({ replayed: true, events: [{ type: "rules" }] });
  });

  it("会补的客户端收到的事件带编号，老客户端收到的和原来一样", () => {
    const { log, emit } = make();
    const now: string[] = [], legacy: string[] = [];
    log.attach("", (data) => now.push(data));
    log.attach(null, (data) => legacy.push(data));
    emit({ type: "rules" });
    expect(now.slice(1).map((data) => JSON.parse(data))).toEqual([{ type: "rules", seq: 1 }]);
    expect(legacy.map((data) => JSON.parse(data))).toEqual([{ type: "rules" }]);
  });
});
