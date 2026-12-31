import { expect, it } from "vitest";
import { plainLongLabels } from "./card-item.ts";

it("长标签并进说明，短标签和公式不动", () => {
  const item = (badge: string, description?: string) => ({ tag: "item", title: "甲", badge: { text: badge }, ...(description ? { description } : {}) });
  const card = { body: { elements: [{ tag: "columns", elements: [item("推荐，时间最稳", "九点出发"), item("已定", "周五")] }, item("Best value overall", "Leaves at nine"), item("灵活但是要看路况"), item("{剩余天数的公式结果}", "周五")] } };
  const [columns, english, bare, formula] = plainLongLabels(card).body.elements as any[];
  expect(columns.elements).toEqual([{ tag: "item", title: "甲", description: "推荐，时间最稳。九点出发" }, item("已定", "周五")]);
  expect(english.description).toBe("Best value overall. Leaves at nine");
  expect(bare).toEqual({ tag: "item", title: "甲", description: "灵活但是要看路况" });
  expect(formula).toEqual(item("{剩余天数的公式结果}", "周五"));
});
