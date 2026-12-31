import { apiFetch, el, formatBytes, L, lang, state, toast } from "./core.js";
import { sceneThumb } from "./scene.js";
import { renderStorageBreakdown } from "./system.js";

const ACCENTS = ["#E8652A", "#2F6FED", "#2D8A5B", "#8A5CD6", "#D9487D", "#5B6472"];
const SCENES = [["camp", "跟随时间", "Follows the time"], ["camp-day", "白天", "Day"], ["camp-sunset", "日落", "Sunset"], ["camp-night", "夜晚", "Night"], ["paper", "纸", "Paper"], ["ink", "墨", "Ink"]];
let thumbs = null;

export function createSettingsApp(container) {
  let tab = "look"; let painting = false; let wish = "";
  const nav = el("nav", { class: "settings-nav" }); const content = el("div", { class: "settings-content" });
  container.append(el("div", { class: "settings-shell" }, [nav, content]));

  const save = (patch) => state.windowManager.saveSettings(patch).catch((err) => toast(err.message, { type: "error" }));
  const toggle = (on, key) => el("button", { type: "button", role: "switch", "aria-checked": String(Boolean(on)), class: `switch${on ? " on" : ""}`, onClick: () => save({ [key]: !on }) });
  const choice = (now, key, options) => el("div", { class: "segmented" }, options.map(([value, label]) => el("button", { type: "button", class: now === value ? "active" : "", text: label, onClick: () => save({ [key]: value }) })));
  const row = (label, control, desc) => el("div", { class: "setting-row" }, [el("div", {}, [el("div", { class: "setting-label", text: label }), desc ? el("div", { class: "setting-desc", text: desc }) : null]), control]);
  const group = (title, ...rows) => el("section", { class: "settings-section" }, [title ? el("h3", { text: title }) : null, el("div", { class: "settings-group" }, rows)]);
  const slider = (value, key, min, max, step) => el("input", { type: "range", min, max, step, value: String(value), "aria-label": key, onChange: (e) => save({ [key]: Number(e.target.value) }) });

  function wallpapers(s) {
    thumbs ??= Object.fromEntries(SCENES.filter(([id]) => id.startsWith("camp")).map(([id]) => [id, sceneThumb(id)]));
    const card = (id, label, style, patch) => el("button", { type: "button", class: `wp-card${s.wallpaper === id ? " active" : ""}`, onClick: () => save(patch || { wallpaper: id }) }, [el("span", { class: "wp-preview wallpaper-swatch", "data-kind": id, style }), el("span", { text: label })]);
    return el("section", { class: "settings-section" }, [
      el("h3", { text: L("壁纸", "Wallpaper") }),
      el("div", { class: "wallpaper-grid" }, [
        ...SCENES.map(([id, zh, en]) => card(id, L(zh, en), thumbs[id] ? { backgroundImage: `url(${thumbs[id]})` } : {})),
        s.wallpaperPath ? card("photo", L("我的图片", "My picture"), { backgroundImage: `url("api/files/raw?path=${encodeURIComponent(s.wallpaperPath)}")` }) : null,
      ].filter(Boolean)),
      state.can.image ? draw() : el("p", { class: "hint", text: L("在「文件」里右键一张图片，也可以设为壁纸。", "Right-click a picture in Files to use it as well.") }),
    ]);
  }
  function draw() {
    const input = el("input", { class: "field", type: "text", value: wish, disabled: painting, placeholder: L("描述一张壁纸，例如：雨后的山谷", "Describe one: a valley after the rain") });
    input.addEventListener("input", () => { wish = input.value; });
    const run = async () => {
      if (!wish.trim() || painting) return;
      painting = true; render();
      try { const { path } = await apiFetch("api/hob/wallpaper", { method: "POST", body: { prompt: wish } }); wish = ""; await save({ wallpaper: "photo", wallpaperPath: path }); }
      catch { toast(L("没有画出来，请稍后重试。", "No picture came back. Try again in a moment."), { type: "error" }); }
      painting = false; render();
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) run(); });
    return el("div", { class: "wish" }, [input, el("button", { type: "button", class: "btn btn-primary", disabled: painting, text: painting ? L("正在画…", "Painting…") : L("画一张", "Paint it"), onClick: run })]);
  }

  const pages = {
    look: [L2("外观", "Look"), (s) => [
      wallpapers(s),
      group("",
        row(L("主题", "Theme"), choice(s.theme, "theme", [["auto", L("自动", "Auto")], ["light", L("浅色", "Light")], ["dark", L("深色", "Dark")]])),
        row(L("强调色", "Accent"), el("div", { class: "swatch-row" }, ACCENTS.map((hex) => el("button", { type: "button", class: `swatch${s.accentColor.toUpperCase() === hex.toUpperCase() ? " active" : ""}`, style: { background: hex }, "aria-label": hex, onClick: () => save({ accentColor: hex }) })))),
        row(L("天空里的时钟", "Clock in the sky"), toggle(s.desktopClock, "desktopClock")),
        row(L("文字大小", "Text size"), slider(s.fontScale, "fontScale", "0.85", "1.3", "0.05")),
        row(L("语言", "Language"), choice(s.locale, "locale", [["auto", L("自动", "Auto")], ["zh", "中文"], ["en", "English"]])),
      ),
    ]],
    desk: [L2("桌面", "Desktop"), (s) => [group("",
      row(L("程序坞位置", "Dock position"), choice(s.dockPosition, "dockPosition", [["bottom", L("底部", "Bottom")], ["left", L("左侧", "Left")], ["right", L("右侧", "Right")]])),
      row(L("窗口动画", "Window motion"), toggle(s.windowAnimations, "windowAnimations")),
      row(L("恢复上次的窗口", "Reopen last windows"), toggle(s.layoutRestore, "layoutRestore")),
    )]],
    edit: [L2("编辑器和终端", "Editor and Terminal"), (s) => [
      group(L("编辑器", "Editor"),
        row(L("自动换行", "Wrap lines"), toggle(s.editorWordWrap, "editorWordWrap")),
        row(L("缩略图", "Minimap"), toggle(s.editorMinimap, "editorMinimap")),
        row(L("缩进", "Indent"), choice(s.editorTabSize, "editorTabSize", [[2, "2"], [4, "4"], [8, "8"]])),
        row(L("Vim 键位", "Vim keys"), toggle(s.editorVimMode, "editorVimMode"))),
      group(L("终端", "Terminal"), row(L("文字大小", "Text size"), slider(s.terminalFontSize, "terminalFontSize", "11", "20", "1"))),
    ]],
    storage: [L2("存储", "Storage"), () => {
      const { usage: u } = state;
      return u ? [group("", el("div", { class: "sys-card plain" }, [el("div", { class: "sys-card-val", text: formatBytes(u.totalUsedBytes) }), renderStorageBreakdown({ usedBytes: u.totalUsedBytes, breakdown: u.breakdown }), el("div", { class: "sys-card-sub", text: L(`最多可用 ${formatBytes(u.quotaBytes)}`, `Up to ${formatBytes(u.quotaBytes)}`) })]))] : [];
    }],
    about: [L2("关于", "About"), () => [el("div", { class: "about" }, [
      el("div", { class: "about-mark", html: `<span class="launcher-flame"></span>` }),
      el("h3", { text: `${state.bootstrap?.app?.title || "Hob OS"} ${state.bootstrap?.app?.version || ""}` }),
      el("p", { text: L("放在 Hob 里的一张桌面：你的应用、文件和便签都在这里。", "A desktop inside Hob, for your apps, files and notes.") }),
      el("p", { class: "hint" }, [L("灵感来自开源项目 ", "Inspired by "), el("a", { href: "https://github.com/fuzionix/muse-os", target: "_blank", rel: "noopener noreferrer", text: "muse-os" }), L("。", ".")]),
    ])]],
  };

  let drawn = "";
  function render() {
    const s = state.settings; const top = drawn === tab ? content.scrollTop : 0; drawn = tab;
    nav.replaceChildren(...Object.entries(pages).map(([id, [name]]) => el("button", { type: "button", class: `side-item${tab === id ? " active" : ""}`, text: name(), onClick: () => { tab = id; render(); } })));
    content.replaceChildren(...pages[tab][1](s)); content.scrollTop = top; content.lang = lang();
  }
  state.onSettingsChanged.push(render); render();
  return { destroy() { state.onSettingsChanged = state.onSettingsChanged.filter((f) => f !== render); } };
}
function L2(zh, en) { return () => L(zh, en); }
