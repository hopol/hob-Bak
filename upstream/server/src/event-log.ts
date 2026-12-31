import { randomBytes } from "node:crypto";
import { redactDeep } from "../../shared/redact.ts";
import type { EventSync, HobEvent } from "../../shared/types.ts";
import type { Bus } from "./bus.ts";

/** 留多少（字符）。比这还多时，重新取一份压缩过的快照更快。 */
const LIMIT = 400_000;

type Delta = Extract<HobEvent, { type: "delta" | "group-delta" }>;
/** 同一样东西的变化记在一起，补的时候按它第一次出现的先后排：先有回复，再有回复里的字。 */
interface Entry { first: number; last: number; size: number; kept: { seq: number; json: string }[]; delta?: Delta }

/**
 * 推给客户端的事件，最近的留着：断开的客户端带着游标回来，只补漏掉的，不用重新取全部数据。
 * 说的是「现在什么样」的事件只留最新一条；接着往后写的（正文、任务动态）都留着。
 * 任务过程又多又长，只有打开着那个任务的页面用得到，所以只记哪些任务有过。
 */
export class EventLog {
  private readonly epoch = randomBytes(6).toString("hex");
  private seq = 0;
  /** 比它更早的变化已经不全了。 */
  private floor = 0;
  private size = 0;
  /** 按最后一次变化的先后排，最久没变的在最前面，放不下时先丢它。 */
  private readonly entries = new Map<string, Entry>();
  private readonly clients = new Set<(json: string, seq: number) => void>();
  private watching = false;

  constructor(private readonly bus: Bus) {}

  /** 现在到哪了。取快照之前先记下来，快照之后的变化就能接着补。 */
  cursor(): string {
    this.watch();
    return `${this.epoch}.${this.seq}`;
  }

  /** 接上一个客户端。since 是它最后收到哪里（第一次连是空的）；null 是不会补的老客户端和 SSE，只收后面的。 */
  attach(since: string | null, send: (data: string) => void): () => void {
    this.watch();
    if (since !== null) send(this.sync(since));
    const client = (json: string, seq: number) => send(since === null ? json : `{"seq":${seq},${json.slice(1)}`);
    this.clients.add(client);
    return () => { this.clients.delete(client); };
  }

  /** 有人用到才开始记：没有客户端来过的用户不占这份内存。 */
  private watch(): void {
    if (this.watching) return;
    this.watching = true;
    this.bus.subscribe((event) => this.add(event));
  }

  private add(event: HobEvent): void {
    const json = JSON.stringify(redactDeep(event));
    const seq = ++this.seq;
    for (const send of this.clients) {
      try { send(json, seq); } catch { /* 一个客户端发不出去不影响别的 */ }
    }
    if (event.type === "delta" || event.type === "group-delta") {
      const entry = this.touch(`${itemKey(event)}+`);
      entry.delta = entry.delta ? joinDelta(entry.delta, event) : event;
      this.resize(entry, entry.delta.text.length + 200);
    } else if (event.type === "activity") {
      const entry = this.touch(`activity:${event.jobId}`);
      entry.kept.push({ seq, json });
      this.resize(entry, entry.size + json.length);
    } else if (event.type === "job_step") this.touch(`steps:${event.jobId}`);
    else {
      const key = keyOf(event) ?? `#${seq}`;
      // 整条正文、整个任务里已经有前面写的那些
      if (event.type === "item" || event.type === "group-item") this.drop(`${key}+`);
      if (event.type === "job") this.drop(`activity:${event.job.id}`);
      const entry = this.touch(key);
      entry.kept = [{ seq, json }];
      this.resize(entry, json.length);
    }
    for (const [key, entry] of this.entries) {
      if (this.size <= LIMIT) break;
      this.floor = entry.last;
      this.drop(key);
    }
  }

  /** 刚变过，挪到最后。 */
  private touch(key: string): Entry {
    const entry = this.entries.get(key) ?? { first: this.seq, last: 0, size: 0, kept: [] };
    this.entries.delete(key);
    this.entries.set(key, entry);
    entry.last = this.seq;
    return entry;
  }

  private resize(entry: Entry, size: number): void {
    this.size += size - entry.size;
    entry.size = size;
  }

  private drop(key: string): void {
    this.size -= this.entries.get(key)?.size ?? 0;
    this.entries.delete(key);
  }

  private sync(since: string): string {
    const [epoch, at] = since.split(".");
    const from = Number(at);
    const replayed = epoch === this.epoch && Number.isInteger(from) && from >= this.floor && from <= this.seq;
    const head: EventSync = { type: "synced", epoch: this.epoch, seq: this.seq, replayed };
    if (!replayed) return JSON.stringify(head);
    const events: string[] = [];
    const jobs: string[] = [];
    for (const [key, entry] of [...this.entries].filter(([, entry]) => entry.last > from).sort(([, a], [, b]) => a.first - b.first)) {
      if (key.startsWith("steps:")) { jobs.push(key.slice(6)); continue; }
      if (entry.delta) events.push(JSON.stringify(entry.delta));
      for (const kept of entry.kept) if (kept.seq > from) events.push(kept.json);
    }
    return `${JSON.stringify({ ...head, jobs }).slice(0, -1)},"events":[${events.join(",")}]}`;
  }
}

/** 两段接成一段，客户端从 `from` 处换掉就对。后一段从前一段里头写起的（重试时从头再写），以后一段为准。 */
function joinDelta(a: Delta, b: Delta): Delta {
  const start = a.from ?? 0;
  const from = b.from ?? start + a.text.length;
  return from < start ? b : { ...a, text: a.text.slice(0, from - start) + b.text };
}

function itemKey(event: Extract<HobEvent, { type: "item" | "delta" | "group-item" | "group-delta" }>): string {
  const place = "groupId" in event ? event.groupId : `${event.assistantId}@${event.topicId ?? ""}`;
  return `item:${place}:${"item" in event ? event.item.id : event.itemId}`;
}

/** 后一条能完全代替前一条的，给同一个名字；认不出的一条条留着，只是多占点地方。 */
function keyOf(event: HobEvent): string | undefined {
  switch (event.type) {
    case "item": case "group-item": return itemKey(event);
    case "assistant": return `assistant:${event.assistant.id}`;
    case "assistant_removed": return `assistant:${event.id}`;
    case "assistant_topic": return `topic:${event.topic.id}`;
    case "group": return `group:${event.group.id}`;
    case "group_removed": return `group:${event.id}`;
    case "app": return `app:${event.app.id}`;
    case "app_removed": return `app:${event.id}`;
    case "routine": return `routine:${event.routine.id}`;
    case "routine_removed": return `routine:${event.id}`;
    case "job": return `job:${event.job.id}`;
    case "delegation": return `delegation:${event.delegation.id}`;
    case "approval": return `approval:${event.approval.id}`;
    case "card": return `card:${event.card.id}`;
    case "draft": return `draft:${event.draft.id}`;
    case "job-context": return `context:${event.jobId}`;
    case "router-activity": case "turn": return `${event.type}:${event.assistantId}@${event.topicId ?? ""}`;
    case "group-activity": return `${event.type}:${event.groupId}:${event.speaker}`;
    case "assistant-look": case "profile": case "skills": return `${event.type}:${event.assistantId}`;
    case "desktop-control": case "desktop-agent-activity": return `${event.type}:${event.screen}`;
    case "plugin-install": return `${event.type}:${event.pluginId}`;
    case "avatar-gen": case "plugin-providers": case "delta": case "group-delta": case "activity": case "job_step": return undefined;
    default: return event.type;
  }
}
