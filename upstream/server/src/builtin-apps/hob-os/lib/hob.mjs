// What Hob OS asks Hob for, through the `tools` object that Hob puts into every app it runs.
// Without it (an older Hob, or started by hand) the desktop works all the same, just without these parts.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { AppError } from "./store.mjs";

const connected = Boolean(process.env.HOB_TOOLS_URL && process.env.HOB_TOOLS_TOKEN);

async function call(name, args = {}) {
  if (!connected) throw new AppError("Hob is not connected", 503, "HOB_UNAVAILABLE");
  const res = await fetch(process.env.HOB_TOOLS_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.HOB_TOOLS_TOKEN}` },
    body: JSON.stringify({ name, args }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new AppError(data.error || `Hob answered ${res.status}`, 502, "HOB_ERROR");
  return name === "$list" ? data : data.value;
}

export function createHob(cfg, resolvePath) {
  let names = null;
  const icons = new Map();

  async function can() {
    if (!connected) return { apps: false, handoff: false, image: false };
    names ??= new Set((await call("$list").catch(() => [])).map((tool) => tool.name));
    const known = names;
    if (!known.size) names = null; // ask again next time
    return { apps: known.has("list_apps"), handoff: known.has("$handoff"), image: known.has("generate_image") };
  }

  return {
    can,
    async apps() {
      const able = await can();
      if (!able.apps) return { can: able, apps: [] };
      const list = await call("list_apps");
      icons.clear();
      const apps = list.filter((app) => app.url || app.unavailable).map(({ id, name, summary, status, pinned, icon, unavailable }) => {
        icons.set(id, icon);
        return { id, name, summary, status, pinned: Boolean(pinned), unavailable, icon: `api/hob/icon?id=${encodeURIComponent(id)}&v=${createHash("sha1").update(icon).digest("hex").slice(0, 10)}` };
      });
      return { can: able, apps };
    },
    icon(id) {
      const match = /^data:([^,]*?);base64,(.*)$/s.exec(icons.get(id) || "");
      return match && { type: match[1], data: Buffer.from(match[2], "base64") };
    },
    open: (id) => call("open_app", { id: String(id || "") }),
    /** Hand files and a sentence to the assistant. It can read the files, and put results where the user sees them. */
    async handoff(paths, text) {
      const files = paths.map((path) => resolvePath(path).fsPath);
      const note = String(text || "").trim().slice(0, 4000);
      if (!files.length && !note) throw new AppError("Nothing to hand over", 400, "EMPTY");
      await call("$handoff", {
        text: [
          note || "看看这些文件，告诉我里面是什么、可以怎么用。",
          files.length ? `用户在 Hob OS 桌面上交来的文件：\n${files.map((file) => `- ${file}`).join("\n")}` : "（用户在 Hob OS 桌面上留的话）",
          `做出来的文件放进 ${cfg.workspaceDir} ，用户在桌面的「文件」里就能看到。`,
        ].join("\n\n"),
      });
    },
    /** Paint a wallpaper from a sentence and keep it in the workspace. */
    async wallpaper(prompt) {
      const said = await call("generate_image", { prompt: `桌面壁纸，横幅构图，画面里没有文字：${String(prompt).trim().slice(0, 1000)}`, size: "1536x1024" });
      const from = /(\/[^\s，。]+\.(?:png|jpe?g|webp))/i.exec(String(said))?.[1];
      if (!from || !existsSync(from)) throw new AppError("The picture did not arrive", 502, "HOB_ERROR");
      const dir = join(cfg.workspaceDir, "壁纸");
      mkdirSync(dir, { recursive: true });
      const name = `${basename(from, extname(from)).slice(-24)}${extname(from)}`;
      copyFileSync(from, join(dir, name));
      return `v:/壁纸/${name}`;
    },
  };
}
