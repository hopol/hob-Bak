import { describe, expect, it, vi } from "vitest";

vi.mock("../store.ts", () => ({ fileUrl: (path: string) => path }));
vi.mock("./FilePreview.tsx", () => ({ parseDelimited: () => [] }));

import { canPeek } from "./FilePeek.tsx";

describe("文件卡片的预览小窗", () => {
  it("浏览器里能预览的才有，其余保持一行名字", () => {
    for (const path of ["/a/计划.md", "/a/表.CSV", "/a/run.py", "/a/page.html", "/a/x.json", "/a/log.txt"]) expect(canPeek(path)).toBe(true);
    for (const path of ["/a/app.ipa", "/a/合同.docx", "/a/pack.zip", "/a/无扩展名", "/a/song.mp3"]) expect(canPeek(path)).toBe(false);
  });
});
