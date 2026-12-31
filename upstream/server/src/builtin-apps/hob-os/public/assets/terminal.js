import { apiFetch, el, isMobile, L, state } from "./core.js";

const QUICK_CHIPS = ["help", "ls", "tree", "neofetch", "fortune", "apps"];

export function createTerminalApp(container, win) {
  const user = state.bootstrap?.app?.terminalUsername || "hob";
  const host = state.bootstrap?.app?.assistantName || "hob-os";

  const sessions = [];
  let activeIdx = 0;

  const tabsBar = el("div", { class: "term-tabs" });
  const chipsBar = el("div", { class: "term-chips" });
  const outputEl = el("div", { class: "term-output" });
  const promptEl = el("span", { style: { whiteSpace: "nowrap", flexShrink: "0" } });
  const inputEl = el("input", {
    class: "term-input",
    type: "text",
    spellcheck: "false",
    autocomplete: "off",
    autocapitalize: "off",
    "aria-label": "Terminal command input",
  });
  const inputRow = el("div", { class: "term-input-row" }, [promptEl, inputEl]);
  const mobileBar = el("div", { class: "term-mobile-bar" });
  const shell = el("div", { class: "term-shell" }, [tabsBar, chipsBar, outputEl, inputRow, mobileBar]);
  container.append(shell);

  const curSession = () => sessions[activeIdx];

  function applyFontSize() {
    const sz = state.settings?.terminalFontSize || 13;
    shell.style.fontSize = `${sz}px`;
  }

  function addSession(cwd = "v:/", history = []) {
    const id = `t${Date.now().toString(36)}${sessions.length}`;
    sessions.push({
      id,
      title: `${L("终端", "Terminal")} ${sessions.length + 1}`,
      cwd,
      history: [...history],
      histPos: history.length,
      entries: [
        { type: "info", text: L("输入 help 看看能做什么。" + (state.can.handoff ? "用 ask 加一句话，可以把事情交给助手。" : ""), "Type help to see what works here." + (state.can.handoff ? " Use ask followed by a sentence to hand it to your assistant." : "")) },
      ],
    });
    activeIdx = sessions.length - 1;
    renderTabs();
    renderOutput();
    updatePrompt();
  }

  function saveSessions() {
    win.appState = {
      cwd: curSession()?.cwd || "v:/",
      sessions: sessions.map((s) => ({ title: s.title, cwd: s.cwd, history: s.history.slice(-50) })),
    };
    state.windowManager?.scheduleSaveLayout?.();
  }

  function renderTabs() {
    tabsBar.innerHTML = "";
    tabsBar.classList.toggle("single", sessions.length < 2);
    sessions.forEach((s, idx) => {
      tabsBar.append(
        el("button", {
          type: "button",
          class: `term-tab${idx === activeIdx ? " active" : ""}`,
          text: s.title,
          onClick: () => {
            activeIdx = idx;
            renderTabs();
            renderOutput();
            updatePrompt();
            focusInputSafe();
          },
        }),
      );
    });
    tabsBar.append(
      el("button", {
        type: "button",
        class: "term-tab",
        text: "+",
        title: L("新终端", "New session"), "aria-label": L("新终端", "New session"),
        onClick: () => {
          addSession("v:/");
          saveSessions();
          focusInputSafe();
        },
      }),
    );
  }

  function updatePrompt() {
    const s = curSession();
    if (!s) return;
    promptEl.innerHTML = "";
    promptEl.append(
      el("span", { class: "term-prompt-user", text: `${user}@${host}` }),
      el("span", { text: ":" }),
      el("span", { class: "term-prompt-path", text: s.cwd }),
      el("span", { text: "$ " }),
    );
  }

  function renderOutput() {
    const s = curSession();
    outputEl.innerHTML = "";
    if (!s) return;
    for (const item of s.entries.slice(-300)) {
      if (item.type === "cmd") {
        const line = el("div", { class: "term-entry" }, [
          el("span", { class: "term-prompt-user", text: `${user}@${host}` }),
          el("span", { text: ":" }),
          el("span", { class: "term-prompt-path", text: item.cwd }),
          el("span", { text: `$ ${item.text}` }),
        ]);
        outputEl.append(line);
      } else {
        outputEl.append(
          el("div", {
            class: `term-entry${item.type === "err" ? " term-err" : ""}`,
            style: item.type === "info" ? { color: "var(--term-muted)" } : null,
            text: item.text,
          }),
        );
      }
    }
    outputEl.scrollTop = outputEl.scrollHeight;
  }

  function focusInputSafe() {
    if (isMobile()) return; // Don't force mobile keyboard on passive focus
    const sel = window.getSelection();
    if (sel && sel.toString().length > 0) return;
    inputEl.focus({ preventScroll: true });
  }

  async function runCommand(raw) {
    const s = curSession();
    if (!s) return;
    const cmd = String(raw || "").trim();
    inputEl.value = "";
    if (!cmd) return;

    s.entries.push({ type: "cmd", cwd: s.cwd, text: cmd });
    s.history.push(cmd);
    if (s.history.length > 200) s.history.shift();
    s.histPos = s.history.length;
    renderOutput();

    try {
      const res = await apiFetch("api/terminal/exec", {
        method: "POST",
        body: { command: cmd, cwd: s.cwd, history: s.history },
      });
      s.cwd = res.cwd || s.cwd;
      if (res.action?.type === "clear") {
        s.entries = [];
      } else if (res.output) {
        s.entries.push({ type: res.ok ? "out" : "err", text: res.output });
      }
      if (res.action?.type === "open-preview") {
        state.windowManager?.openApp("preview", { path: res.action.path });
      } else if (res.action?.type === "open-editor") {
        state.windowManager?.openApp("editor", { path: res.action.path });
      } else if (res.action?.type === "open-files") {
        state.windowManager?.openApp("files", { path: res.action.path });
      } else if (res.action?.type === "open-app") {
        state.windowManager?.openApp(res.action.id);
      }
    } catch (err) {
      s.entries.push({ type: "err", text: err.message });
    }
    updatePrompt();
    renderOutput();
    saveSessions();
    // Keep focus on input without ever disabling it
    inputEl.focus({ preventScroll: true });
  }

  async function handleTabComplete() {
    const s = curSession();
    if (!s) return;
    const val = inputEl.value;
    try {
      const res = await apiFetch("api/terminal/complete", {
        method: "POST",
        body: { prefix: val, cwd: s.cwd },
      });
      const matches = res.matches || [];
      if (matches.length === 1) {
        const lastSpace = val.lastIndexOf(" ");
        inputEl.value = lastSpace >= 0 ? `${val.slice(0, lastSpace + 1)}${matches[0]}` : `${matches[0]} `;
      } else if (matches.length > 1) {
        s.entries.push({ type: "info", text: matches.join("  ") });
        renderOutput();
      }
    } catch { /* ignore */ }
  }

  inputEl.addEventListener("keydown", (e) => {
    const s = curSession();
    if (!s) return;
    if (e.key === "Enter") {
      e.preventDefault();
      runCommand(inputEl.value);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (s.histPos > 0) {
        s.histPos -= 1;
        inputEl.value = s.history[s.histPos] || "";
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (s.histPos < s.history.length - 1) {
        s.histPos += 1;
        inputEl.value = s.history[s.histPos] || "";
      } else {
        s.histPos = s.history.length;
        inputEl.value = "";
      }
    } else if (e.key === "Tab") {
      e.preventDefault();
      handleTabComplete();
    } else if (e.ctrlKey && e.key.toLowerCase() === "l") {
      e.preventDefault();
      s.entries = [];
      renderOutput();
    } else if (e.ctrlKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      s.entries.push({ type: "cmd", cwd: s.cwd, text: `${inputEl.value}^C` });
      inputEl.value = "";
      renderOutput();
    }
  });

  outputEl.addEventListener("mouseup", () => focusInputSafe());

  // Quick command chips
  for (const cmd of QUICK_CHIPS) {
    chipsBar.append(
      el("button", {
        type: "button",
        class: "term-chip",
        text: cmd,
        onClick: () => runCommand(cmd),
      }),
    );
  }

  // Mobile shortcut row
  const mBtns = [
    { label: "Tab", fn: () => handleTabComplete() },
    { label: "↑", fn: () => { const s = curSession(); if (s && s.histPos > 0) { s.histPos -= 1; inputEl.value = s.history[s.histPos] || ""; } } },
    { label: "↓", fn: () => { const s = curSession(); if (s) { s.histPos = Math.min(s.history.length, s.histPos + 1); inputEl.value = s.history[s.histPos] || ""; } } },
    { label: "Ctrl+L", fn: () => { const s = curSession(); if (s) { s.entries = []; renderOutput(); } } },
    { label: "Enter", fn: () => runCommand(inputEl.value) },
  ];
  for (const mb of mBtns) {
    mobileBar.append(el("button", { type: "button", class: "term-chip", text: mb.label, onClick: mb.fn }));
  }

  const onSettingsCb = () => applyFontSize();
  state.onSettingsChanged.push(onSettingsCb);
  applyFontSize();

  if (Array.isArray(win.appState?.sessions) && win.appState.sessions.length) {
    for (const saved of win.appState.sessions) {
      addSession(saved.cwd || "v:/", saved.history || []);
    }
    activeIdx = 0;
    renderTabs();
    renderOutput();
    updatePrompt();
  } else {
    addSession(win.appState?.cwd || "v:/");
  }

  return {
    focus() {
      focusInputSafe();
    },
    destroy() {
      state.onSettingsChanged = state.onSettingsChanged.filter((fn) => fn !== onSettingsCb);
    },
  };
}
