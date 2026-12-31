// Sticky notes: one small JSON file, one note per write so two open devices do not overwrite each other's notes.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const COLORS = ["yellow", "pink", "blue", "green", "purple", "white"];

export function createNotes(cfg) {
  const file = join(cfg.dataDir, "notes.json");
  const read = () => {
    if (!existsSync(file)) return [];
    const list = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(list) ? list : [];
  };
  const write = (list) => {
    writeFileSync(`${file}.tmp`, JSON.stringify(list));
    renameSync(`${file}.tmp`, file);
  };
  const num = (value, fallback) => (Number.isFinite(value) ? Math.max(0, Math.round(value)) : fallback);
  return {
    list: read,
    save(id, patch) {
      if (!/^[a-z0-9]{4,32}$/.test(id)) return null;
      const list = read();
      const old = list.find((note) => note.id === id);
      const note = {
        id,
        text: String(patch.text ?? old?.text ?? "").slice(0, 20000),
        color: COLORS.includes(patch.color) ? patch.color : old?.color ?? "yellow",
        x: num(patch.x, old?.x ?? 160),
        y: num(patch.y, old?.y ?? 80),
        pinned: typeof patch.pinned === "boolean" ? patch.pinned : old?.pinned ?? true,
        updatedAt: new Date().toISOString(),
      };
      if (old) list[list.indexOf(old)] = note;
      else if (list.length < 300) list.push(note);
      write(list);
      return note;
    },
    remove(id) { write(read().filter((note) => note.id !== id)); },
  };
}
