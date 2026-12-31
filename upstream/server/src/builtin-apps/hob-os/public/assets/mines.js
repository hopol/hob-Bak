// Minesweeper. The first tap is always safe; right click, long press or the flag button marks a mine.
import { el, L, onMenu } from "./core.js";
import { UI_ICONS } from "./registry.js";

const LEVELS = [{ name: ["轻松", "Easy"], w: 9, h: 9, mines: 10 }, { name: ["适中", "Medium"], w: 12, h: 14, mines: 28 }, { name: ["困难", "Hard"], w: 16, h: 18, mines: 56 }];

export function createMinesApp(container) {
  let level = 0; let cells = []; let started = 0; let over = ""; let flagging = false; let timer = 0;
  const left = el("b", { class: "tabular" }); const time = el("b", { class: "tabular" }); const face = el("button", { type: "button", class: "mines-face", onClick: reset });
  const flag = el("button", { type: "button", class: "btn", html: UI_ICONS.flag, title: L("标记模式", "Flag mode"), "aria-label": L("标记模式", "Flag mode"), onClick: () => { flagging = !flagging; flag.classList.toggle("on", flagging); } });
  const levels = el("div", { class: "segmented" }, LEVELS.map((l, i) => el("button", { type: "button", text: L(...l.name), onClick: () => { level = i; reset(); } })));
  const grid = el("div", { class: "mines-grid" });
  container.append(el("div", { class: "mines" }, [el("div", { class: "mines-top" }, [left, face, time]), grid, el("div", { class: "mines-foot" }, [levels, flag])]));

  const near = (i) => { const { w, h } = LEVELS[level]; const x = i % w; const y = Math.floor(i / w); const out = []; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h) out.push((y + dy) * w + x + dx); return out; };
  const best = () => Number(localStorage.getItem(`hobos-mines-${level}`)) || 0;

  function reset() {
    const { w, h } = LEVELS[level];
    cells = Array.from({ length: w * h }, () => ({ mine: false, open: false, flag: false, n: 0 })); started = 0; over = "";
    clearInterval(timer);
    grid.style.setProperty("--w", w); grid.style.setProperty("--h", h);
    [...levels.children].forEach((b, i) => b.classList.toggle("active", i === level));
    grid.replaceChildren(...cells.map((_, i) => { const b = el("button", { type: "button", "aria-label": `${(i % w) + 1}, ${Math.floor(i / w) + 1}`, onClick: () => (flagging ? mark(i) : dig(i)) }); onMenu(b, () => mark(i)); return b; }));
    paint();
  }
  function lay(first) {
    const { mines } = LEVELS[level]; const safe = new Set([first, ...near(first)]); const pool = cells.map((_, i) => i).filter((i) => !safe.has(i));
    for (let k = 0; k < mines; k++) cells[pool.splice(Math.floor(Math.random() * pool.length), 1)[0]].mine = true;
    cells.forEach((c, i) => { c.n = near(i).filter((j) => cells[j].mine).length; });
    started = Date.now(); timer = setInterval(paintTop, 500);
  }
  function dig(i) {
    const cell = cells[i];
    if (over || cell.flag) return;
    if (!started) lay(i);
    // an open number with enough flags around it opens the rest, as everywhere
    const queue = cell.open ? (near(i).filter((j) => cells[j].flag).length === cell.n ? near(i).filter((j) => !cells[j].flag && !cells[j].open) : []) : [i];
    while (queue.length) {
      const j = queue.pop(); const c = cells[j];
      if (c.open || c.flag) continue;
      c.open = true;
      if (c.mine) { over = "lost"; c.hit = true; break; }
      if (!c.n) queue.push(...near(j));
    }
    if (!over && cells.every((c) => c.mine || c.open)) { over = "won"; const used = Math.round((Date.now() - started) / 1000); if (!best() || used < best()) localStorage.setItem(`hobos-mines-${level}`, String(used)); }
    if (over) { clearInterval(timer); started = started ? Date.now() - started : 0; }
    paint();
  }
  function mark(i) { if (over || cells[i].open) return; cells[i].flag = !cells[i].flag; paint(); }
  const seconds = () => Math.min(999, Math.floor((over ? started : started ? Date.now() - started : 0) / 1000));
  function paintTop() {
    left.textContent = String(LEVELS[level].mines - cells.filter((c) => c.flag).length); time.textContent = `${seconds()}`;
    face.textContent = over === "won" ? L(`赢了，用时 ${seconds()} 秒${best() === seconds() ? "，最好成绩" : `（最好 ${best()} 秒）`}`, `Won in ${seconds()} s${best() === seconds() ? ", your best" : ` (best ${best()} s)`}`) : over === "lost" ? L("踩到了，再来一局", "Boom. Try again") : L("重新开始", "New game");
    face.dataset.over = over;
  }
  function paint() {
    paintTop();
    [...grid.children].forEach((b, i) => {
      const c = cells[i]; const show = c.open || (over === "lost" && c.mine && !c.flag);
      b.className = show ? `open${c.hit ? " hit" : ""}${c.mine ? " mine" : ` n${c.n}`}` : c.flag ? `flag${over === "lost" && !c.mine ? " wrong" : ""}` : "";
      if (show) b.textContent = c.mine ? "" : c.n || ""; else if (c.flag) b.innerHTML = UI_ICONS.flag; else b.textContent = "";
    });
  }
  reset();
  return { destroy: () => clearInterval(timer) };
}
