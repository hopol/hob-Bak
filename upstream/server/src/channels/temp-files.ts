// 有的平台发图只收网址、由它来下载：给单个文件开一个短期地址。编号猜不出来，十分钟后失效，不能列目录。
import { randomBytes } from "node:crypto";
import type { ChannelFile } from "./types.ts";

const TTL_MS = 10 * 60_000, MAX_FILES = 20;

export class TempFileStore {
  private readonly files = new Map<string, { lineId: string; file: ChannelFile; expiresAt: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  put(lineId: string, file: ChannelFile): string {
    for (const [id, { expiresAt }] of this.files) if (this.files.size >= MAX_FILES || this.now() >= expiresAt) this.files.delete(id);
    const id = randomBytes(24).toString("hex");
    this.files.set(id, { lineId, file, expiresAt: this.now() + TTL_MS });
    return id;
  }

  get(lineId: string, id: string): ChannelFile | undefined {
    const found = this.files.get(id);
    return found && found.lineId === lineId && this.now() < found.expiresAt ? found.file : undefined;
  }

  clearLine(lineId: string): void { for (const [id, item] of this.files) if (item.lineId === lineId) this.files.delete(id); }
  clear(): void { this.files.clear(); }
}
