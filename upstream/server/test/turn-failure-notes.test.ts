import { describe, expect, it } from "vitest";
import { join } from "node:path";
import type { Item } from "../../shared/types.ts";
import { t } from "../../shared/i18n.ts";
import { call, makeHob, text, waitFor } from "./helpers.ts";

const emptyNote = "";
const notes = (items: Item[]) => items.filter((item) => item.kind === "note" && item.text.includes("执行失败"));

describe("没办成、助手也没再开口的事留一行给用户", () => {
  it("失败以后助手有收尾回复：由它自己说，不再另起一行", async () => {
    const hob = makeHob({}, { memory: "off" });
    try {
      hob.faux.setResponses([call("start_job", { title: "查磁盘", note: emptyNote }), text("任务没有开成，我换个办法。")]);
      await hob.runtime.router.send("hob", { text: "帮我查下磁盘" });
      await hob.runtime.router.waitIdle("hob");
      expect(notes(hob.runtime.router.items("hob").items)).toHaveLength(0);
    } finally { hob.close(); }
  });

  it("一轮里开任务失败、后来没再开成：留一行「创建任务」执行失败，不带写给模型的报错原文", async () => {
    const hob = makeHob({}, { memory: "off" });
    try {
      hob.faux.setResponses([call("start_job", { title: "查磁盘", note: emptyNote }), text("NO_REPLY")]);
      await hob.runtime.router.send("hob", { text: "帮我查下磁盘" });
      await hob.runtime.router.waitIdle("hob");
      const left = notes(hob.runtime.router.items("hob").items);
      expect(left).toHaveLength(1);
      expect(left[0]).toMatchObject({ icon: "info", text: "「创建任务」执行失败" });
      expect((left[0] as { detail?: string }).detail).toBeUndefined();
    } finally { hob.close(); }
  });

  it("失败以后又开成了：不留", async () => {
    const hob = makeHob({}, { memory: "off" });
    try {
      hob.faux.setResponses([
        call("start_job", { title: "查磁盘", note: emptyNote }),
        call("start_job", { title: "查磁盘", note: "继续查磁盘" }),
        call("report", { outcome: "done", result: "磁盘用了 40%" }),
        text("查到了。"),
      ]);
      await hob.runtime.router.send("hob", { text: "帮我查下磁盘" });
      await hob.runtime.router.waitIdle("hob");
      await hob.runtime.jobs.waitIdle();
      await hob.runtime.router.waitIdle("hob");
      expect(notes(hob.runtime.router.items("hob").items)).toHaveLength(0);
    } finally { hob.close(); }
  });

  it("转交给两个助手都失败：对象不同，各留一行", async () => {
    const hob = makeHob({}, { memory: "off" });
    try {
      hob.faux.setResponses([
        call("message_assistant", { assistantId: "nobody", note: "请处理磁盘问题" }),
        call("message_assistant", { assistantId: "no-one", note: "请处理磁盘问题" }),
        text("NO_REPLY"),
      ]);
      await hob.runtime.router.send("hob", { text: "让运维查下磁盘" });
      await hob.runtime.router.waitIdle("hob");
      const left = notes(hob.runtime.router.items("hob").items);
      expect(left).toHaveLength(2);
      expect(left[0]).toMatchObject({ text: "「转交其他助手」执行失败" });
      expect((left[0] as { detail?: string }).detail).toBeUndefined();
    } finally { hob.close(); }
  });

  it("同一个工具失败两次：只留一行，原因取最后一次", async () => {
    const hob = makeHob({}, { memory: "off" });
    try {
      hob.faux.setResponses([
        call("start_job", { title: "查磁盘", note: emptyNote }),
        call("start_job", { title: "查磁盘", note: emptyNote }),
        text("NO_REPLY"),
      ]);
      await hob.runtime.router.send("hob", { text: "帮我查下磁盘" });
      await hob.runtime.router.waitIdle("hob");
      expect(notes(hob.runtime.router.items("hob").items)).toHaveLength(1);
    } finally { hob.close(); }
  });

  it("只读的工具失败不留：读不到文件用不着告诉用户", async () => {
    const hob = makeHob({}, { memory: "off" });
    try {
      hob.faux.setResponses([call("read", { path: join(hob.home, "没有这个文件.txt") }), text("那个文件没找到。")]);
      await hob.runtime.router.send("hob", { text: "读一下那个文件" });
      await hob.runtime.router.waitIdle("hob");
      expect(notes(hob.runtime.router.items("hob").items)).toHaveLength(0);
    } finally { hob.close(); }
  });

  it("群和话题里一样：同一行落在群的时间线上，发言人是这个成员", async () => {
    const hob = makeHob({}, { memory: "off" });
    try {
      const group = hob.runtime.groups.create({ name: "运维组", purpose: "看机器", ownerId: "hob", members: ["hob"] });
      hob.faux.setResponses([call("start_job", { title: "查磁盘", note: emptyNote }), text("NO_REPLY")]);
      await hob.runtime.groups.send(group.id, { text: "查下磁盘" });
      await waitFor(() => notes(hob.runtime.store.groupItems(group.id) as Item[]).length > 0);
      const left = notes(hob.runtime.store.groupItems(group.id) as Item[]);
      expect(left).toHaveLength(1);
      expect(left[0]).toMatchObject({ speaker: "hob", text: "「创建任务」执行失败" });
    } finally { hob.close(); }
  });

  it("主助手的工具名都有英文：英文界面里不留中文", async () => {
    const hob = makeHob({}, { memory: "off" });
    try {
      hob.faux.setResponses([text("好")]);
      await hob.runtime.router.send("hob", { text: "在吗" });
      await hob.runtime.router.waitIdle("hob");
      const { toolLabels } = (hob.runtime.router as unknown as { routers: Map<string, { toolLabels: Map<string, string> }> }).routers.get("hob")!;
      expect(toolLabels.size).toBeGreaterThan(40);
      expect([...toolLabels.values()].filter((label) => /\p{Script=Han}/u.test(t(label, {}, "en")))).toEqual([]);
    } finally { hob.close(); }
  });
});
