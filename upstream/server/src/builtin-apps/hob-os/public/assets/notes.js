// Notes: a board in a window, and the pinned ones as stickers on the desktop. Both edit the same notes.
import { apiFetch, el, isMobile, L, onMenu, openContextMenu, state, toast } from "./core.js";
import { UI_ICONS } from "./registry.js";

const COLORS = ["yellow", "pink", "blue", "green", "purple", "white"];
const boards = new Set();
const timers = new Map();

export async function loadNotes() {
  const data = await apiFetch("api/notes").catch(() => null);
  if (data && !timers.size) state.notes = data.notes; // never over something still being typed
}

function save(note, patch, now = false) {
  Object.assign(note, patch);
  clearTimeout(timers.get(note.id));
  timers.set(note.id, setTimeout(() => {
    timers.delete(note.id);
    apiFetch(`api/notes?id=${note.id}`, { method: "PUT", body: note }).catch(() => toast(L("便签没有保存，请检查网络。", "The note was not saved. Check your connection."), { type: "error" }));
  }, now ? 0 : 500));
}

const refresh = () => { renderStickies(); for (const render of boards) render(); };

/** A free-looking place on the desktop for the next sticker. */
const spot = () => { const n = state.notes.filter((note) => note.pinned).length; return { x: 250 + (n % 8) * 34, y: 60 + (n % 8) * 30 }; };

/** On the desktop where it was asked for; without a place it stays on the board until it is pinned. */
export function addNote(at) {
  const last = state.notes.at(-1)?.color;
  const note = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text: "", color: COLORS[(COLORS.indexOf(last) + 1) % 5], x: 0, y: 0, ...at, pinned: Boolean(at) };
  state.notes.push(note); save(note, {}, true); refresh();
  document.querySelector(`${at && !isMobile() ? ".stickies " : ".board "}[data-note="${note.id}"] textarea`)?.focus();
}

function remove(note) {
  clearTimeout(timers.get(note.id)); timers.delete(note.id);
  state.notes = state.notes.filter((n) => n !== note);
  apiFetch(`api/notes?id=${note.id}`, { method: "DELETE" }).catch(() => {});
  refresh();
  if (note.text.trim()) toast(L("已删除便签", "Note deleted"), { actionLabel: L("撤销", "Undo"), onAction: () => { state.notes.push(note); save(note, {}, true); refresh(); } });
}

function card(note, onEdit) {
  const text = el("textarea", { spellcheck: "false", placeholder: L("写点什么…", "Write something…"), "aria-label": L("便签", "Note") });
  text.value = note.text;
  text.addEventListener("input", () => { save(note, { text: text.value }); onEdit(note, text); });
  const act = (label, html, fn) => el("button", { type: "button", title: label, "aria-label": label, html, onClick: fn });
  const bar = el("div", { class: "note-bar" }, [
    act(L("换颜色", "Colour"), `<i class="note-dot"></i>`, () => { save(note, { color: COLORS[(COLORS.indexOf(note.color) + 1) % COLORS.length] }, true); refresh(); }),
    isMobile() ? null : act(note.pinned ? L("从桌面取下", "Take off the desktop") : L("贴到桌面", "Stick to the desktop"), UI_ICONS.pin, () => { save(note, note.pinned ? { pinned: false } : { pinned: true, ...spot() }, true); refresh(); }),
    act(L("删除", "Delete"), UI_ICONS.close, () => remove(note)),
  ]);
  return el("article", { class: `note ${note.color}${note.pinned ? " pinned" : ""}`, "data-note": note.id }, [bar, text]);
}

/** The same text open in the other place follows while typing. */
const mirror = (note, from) => document.querySelectorAll(`[data-note="${note.id}"] textarea`).forEach((n) => { if (n !== from) n.value = note.text; });

export function renderStickies() {
  const layer = document.getElementById("stickies");
  if (layer.contains(document.activeElement) && document.activeElement.tagName === "TEXTAREA" && state.notes.some((n) => n.id === document.activeElement.closest(".note").dataset.note && n.pinned)) return;
  const { clientWidth: w, clientHeight: h } = layer;
  layer.replaceChildren(...(isMobile() ? [] : state.notes.filter((n) => n.pinned)).map((note) => {
    const node = card(note, mirror); node.classList.add("sticky");
    const put = () => Object.assign(node.style, { left: `${Math.min(note.x, w - 190)}px`, top: `${Math.min(note.y, h - 190)}px` });
    put();
    const bar = node.querySelector(".note-bar");
    bar.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      e.preventDefault(); const from = { x: Math.min(note.x, w - 190), y: Math.min(note.y, h - 190) };
      bar.setPointerCapture(e.pointerId); node.classList.add("held"); layer.append(node);
      const move = (ev) => { note.x = Math.max(0, from.x + ev.clientX - e.clientX); note.y = Math.max(0, from.y + ev.clientY - e.clientY); put(); };
      bar.addEventListener("pointermove", move);
      bar.addEventListener("pointerup", () => { bar.removeEventListener("pointermove", move); node.classList.remove("held"); save(note, {}, true); }, { once: true });
    });
    onMenu(bar, (e) => openContextMenu(e.clientX, e.clientY, [{ label: L("从桌面取下", "Take off the desktop"), action: () => { save(note, { pinned: false }, true); refresh(); } }, { label: L("删除", "Delete"), danger: true, action: () => remove(note) }]));
    return node;
  }));
}

export function createNotesApp(container, _win, tools) {
  const board = el("div", { class: "board" });
  const render = () => {
    if (board.contains(document.activeElement) && document.activeElement.tagName === "TEXTAREA") { const id = document.activeElement.closest(".note").dataset.note; if (state.notes.some((n) => n.id === id) && board.children.length - 1 === state.notes.length) return; }
    board.replaceChildren(...[...state.notes].reverse().map((n) => card(n, mirror)), el("button", { type: "button", class: "note-add", html: `${UI_ICONS.plus}<span>${L("新便签", "New note")}</span>`, onClick: () => addNote() }));
    board.prepend(board.lastElementChild);
  };
  boards.add(render); render(); container.append(board);
  return { destroy: () => boards.delete(render) };
}
