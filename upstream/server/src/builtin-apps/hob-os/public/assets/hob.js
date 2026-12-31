// The parts of the desktop that come from Hob: the user's own apps in windows, and handing things to the assistant.
import { apiFetch, el, L, showModal, state, toast } from "./core.js";
import { fileIcon, getAppMeta, UI_ICONS } from "./registry.js";

let seen = "";
/** Ask Hob which apps there are. True when something changed since the last time. */
export async function loadHobApps() {
  const data = await apiFetch("api/hob/apps").catch(() => null); // Hob restarting: keep what is on the screen
  if (!data || JSON.stringify(data) === seen) return false;
  seen = JSON.stringify(data);
  state.hobApps = data.apps; state.can = data.can;
  return true;
}

/** A window that holds one of the user's apps: just its page. */
export function createHobApp(container, win, tools) {
  const meta = getAppMeta(win.appId); const { id } = meta.hob;
  let url = "";
  const frame = el("iframe", { class: "hob-frame", title: meta.name, allow: "clipboard-read; clipboard-write; fullscreen; microphone; camera; geolocation; autoplay" });
  const cover = el("div", { class: "hob-cover" });
  frame.addEventListener("load", () => { if (url) cover.hidden = true; });

  async function load() {
    url = ""; cover.hidden = false;
    cover.replaceChildren(el("span", { class: "hob-cover-icon wait", html: meta.icon }));
    try {
      const opened = await apiFetch("api/hob/open", { method: "POST", body: { id } });
      if (!opened.url) throw new Error("no address");
      url = opened.url; frame.src = url;
    } catch {
      cover.replaceChildren(el("span", { class: "hob-cover-icon", html: meta.icon }), el("p", { text: L("打不开这个应用，可以在 Hob 里看看它的状态。", "This app did not open. Its page in Hob says why.") }), el("button", { type: "button", class: "btn", text: L("重试", "Try again"), onClick: load }));
    }
  }
  tools.append(
    el("button", { type: "button", class: "win-tool", title: L("重新载入", "Reload"), "aria-label": L("重新载入", "Reload"), html: UI_ICONS.refresh, onClick: load }),
    el("button", { type: "button", class: "win-tool", title: L("在新标签页打开", "Open in a new tab"), "aria-label": L("在新标签页打开", "Open in a new tab"), html: UI_ICONS.launch, onClick: () => url && window.open(url, "_blank", "noopener") }),
  );
  container.append(frame, cover);
  load();
  return {};
}

export const setDragged = (e, paths) => { e.dataTransfer.setData("application/x-hob-paths", JSON.stringify(paths)); e.dataTransfer.effectAllowed = "copyMove"; };
export const draggedPaths = (e) => { try { return JSON.parse(e.dataTransfer.getData("application/x-hob-paths") || "[]"); } catch { return []; } };

/** Hand files, a sentence, or both to the assistant. */
export async function askAssistant(paths, text, scene) {
  const field = el("textarea", { class: "field ask-field", rows: "3", placeholder: paths.length ? L("想让助手做什么？例如：总结要点、翻译成英文", "What should happen with it? For example: sum it up") : L("想让助手做什么？", "What should your assistant do?") });
  field.value = text;
  const names = paths.map((path) => ({ kind: /\.[^/]+$/.test(path) ? "file" : "folder", name: path.split("/").pop() }));
  const go = await showModal({
    title: L("交给助手", "Ask your assistant"),
    bodyNode: el("div", { class: "ask" }, [
      names.length ? el("div", { class: "ask-files" }, names.map((f) => el("span", { class: "ask-file" }, [el("i", { html: fileIcon(f) }), el("span", { text: f.name })]))) : null,
      field,
      el("p", { class: "hint", text: L("回复会出现在你和助手的对话里。", "The answer arrives in your conversation in Hob.") }),
    ]),
    buttons: [{ label: L("取消", "Cancel"), value: false }, { label: L("交给助手", "Hand over"), primary: true, value: true, validate: () => paths.length > 0 || Boolean(field.value.trim()) }],
  });
  if (!go) return;
  try {
    await apiFetch("api/hob/handoff", { method: "POST", body: { paths, text: field.value } });
    scene.eat();
    toast(L("已交给助手", "Handed over"), { type: "ok" });
  } catch { toast(L("没有交出去，请稍后重试。", "That did not reach your assistant. Try again in a moment."), { type: "error" }); }
}
