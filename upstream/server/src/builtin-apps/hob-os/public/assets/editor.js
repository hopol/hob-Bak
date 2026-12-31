import {
  apiFetch,
  confirmDialog,
  el,
  L,
  highlightCode,
  promptDialog,
  renderSafeMarkdown,
  showModal,
  state,
  toast,
  tr,
  updateUsage,
} from "./core.js";

export function createEditorApp(container, win) {
  const tabs = []; // { path, name, content, savedContent, mtimeMs, etag, readOnly, dirty, cursorPos }
  let activeIdx = -1;
  let vimEnabled = Boolean(state.settings?.editorVimMode ?? true);
  let vimMode = "normal"; // normal | insert | command
  let vimPending = "";
  let vimRegister = "";
  let undoStack = [];
  let redoStack = [];
  let mdSplit = false;
  let findVisible = false;
  let wordWrap = Boolean(state.settings?.editorWordWrap ?? false);
  let minimapOn = Boolean(state.settings?.editorMinimap ?? true);

  const tabBar = el("div", { class: "editor-tabs" });
  const toolbar = el("div", { class: "editor-toolbar" });
  const findInput = el("input", { class: "field-input", placeholder: L("查找", "Find") });
  const replaceInput = el("input", { class: "field-input", placeholder: L("替换为", "Replace with") });
  const findBar = el("div", { class: "editor-findbar", style: { display: "none" } });
  const banner = el("div", { class: "editor-banner", style: { display: "none" } });
  const gutter = el("div", { class: "editor-gutter" });
  const highlightEl = el("pre", { class: "editor-highlight", "aria-hidden": "true" });
  const textarea = el("textarea", {
    class: "editor-textarea",
    spellcheck: "false",
    autocapitalize: "off",
    autocomplete: "off",
  });
  const stage = el("div", { class: `editor-stage${wordWrap ? " wrap" : ""}` }, [highlightEl, textarea]);
  const minimap = el("div", { class: "editor-minimap" });
  const codePane = el("div", { class: "editor-code-pane" }, [gutter, stage, minimap]);
  const mdPreview = el("div", { class: "editor-md-preview md-body", style: { display: "none" } });
  const bodyEl = el("div", { class: "editor-body" }, [codePane, mdPreview]);
  const statusLeft = el("div", { style: { display: "flex", alignItems: "center", gap: "8px" } });
  const statusRight = el("div", { style: { display: "flex", alignItems: "center", gap: "10px" } });
  const statusbar = el("div", { class: "editor-statusbar" }, [statusLeft, statusRight]);
  const cmdInput = el("input", { class: "vim-cmd-input", type: "text" });

  const blank = el("div", { class: "editor-blank" }, [
    el("p", { text: L("还没有打开文件", "Nothing open yet") }),
    el("div", {}, [el("button", { type: "button", class: "btn btn-primary", text: tr("newFile"), onClick: () => createUntitled() }), el("button", { type: "button", class: "btn", text: L("从「文件」里打开", "Open from Files"), onClick: () => state.windowManager.openApp("files") })]),
  ]);
  const shell = el("div", { class: "editor-shell" }, [tabBar, toolbar, findBar, banner, bodyEl, statusbar, blank]);
  container.append(shell);

  const activeTab = () => (activeIdx >= 0 ? tabs[activeIdx] : null);

  function saveTabListToLayout() {
    win.appState = { tabs: tabs.map((t) => t.path), activeIdx };
    state.windowManager?.scheduleSaveLayout?.();
  }

  function updateDirtyFlagOnWindow() {
    win.dirty = tabs.some((t) => t.dirty);
    state.windowManager?.syncWindowMeta?.(win);
  }

  function syncCodeOverlay() {
    const tab = activeTab();
    blank.hidden = Boolean(tab);
    if (!tab) {
      gutter.textContent = "";
      highlightEl.innerHTML = "";
      minimap.textContent = "";
      return;
    }
    const text = tab.content;
    const lines = text.split("\n");
    gutter.textContent = lines.map((_, i) => String(i + 1)).join("\n");
    highlightEl.innerHTML = highlightCode(text, tab.name) + (text.endsWith("\n") ? " " : "");
    minimap.style.display = minimapOn ? "block" : "none";
    if (minimapOn) {
      minimap.textContent = lines.slice(0, 180).join("\n");
    }
    if (mdSplit) {
      mdPreview.style.display = "block";
      mdPreview.innerHTML = renderSafeMarkdown(text);
      bodyEl.classList.add("md-split");
    } else {
      mdPreview.style.display = "none";
      bodyEl.classList.remove("md-split");
    }
    stage.classList.toggle("wrap", wordWrap);
    textarea.classList.toggle("vim-normal", vimEnabled && vimMode === "normal");
  }

  function syncScroll() {
    highlightEl.scrollTop = textarea.scrollTop;
    highlightEl.scrollLeft = textarea.scrollLeft;
    gutter.scrollTop = textarea.scrollTop;
  }

  function getCursorLineCol() {
    const pos = textarea.selectionStart || 0;
    const before = textarea.value.slice(0, pos);
    const lines = before.split("\n");
    return { line: lines.length, col: lines[lines.length - 1].length + 1 };
  }

  function renderStatus() {
    statusLeft.innerHTML = "";
    statusRight.innerHTML = "";
    const tab = activeTab();
    if (vimEnabled) {
      const badgeCls = vimMode === "insert" ? "insert" : vimMode === "command" ? "command" : "";
      statusLeft.append(el("span", { class: `vim-badge ${badgeCls}`, text: vimMode.toUpperCase() }));
      if (vimMode === "command") {
        statusLeft.append(el("span", { text: ":" }), cmdInput);
      } else if (vimPending) {
        statusLeft.append(el("span", { text: vimPending }));
      }
    } else {
      statusLeft.append(el("span", { text: tab ? tab.path.replace(/^v:\//, "") : "" }));
    }
    if (tab) {
      const { line, col } = getCursorLineCol();
      statusRight.append(
        el("span", { text: L(`第 ${line} 行，第 ${col} 列`, `Line ${line}, column ${col}`) }),
      );
    }
  }

  function renderTabs() {
    tabBar.innerHTML = "";
    tabs.forEach((tab, idx) => {
      const btn = el("div", {
        class: `editor-tab${idx === activeIdx ? " active" : ""}`,
        onClick: () => selectTab(idx),
      }, [
        tab.dirty ? el("span", { class: "win-dirty-dot" }) : null,
        el("span", { text: tab.name }),
        el("button", {
          type: "button",
          class: "editor-tab-close",
          "aria-label": L("关闭标签页", "Close tab"),
          text: "×",
          onClick: (e) => {
            e.stopPropagation();
            closeTab(idx);
          },
        }),
      ]);
      tabBar.append(btn);
    });
    tabBar.append(
      el("button", {
        type: "button",
        class: "btn btn-sm btn-ghost",
        text: "+",
        title: L("新建文件", "New file"), "aria-label": L("新建文件", "New file"),
        onClick: createUntitled,
      }),
    );
  }

  function renderToolbar() {
    toolbar.innerHTML = "";
    const tab = activeTab();
    const isMd = tab && /\.mdx?$|\.markdown$/i.test(tab.name);
    toolbar.append(
      el("button", {
        type: "button",
        class: "btn btn-sm btn-primary",
        disabled: !tab || tab.readOnly,
        text: tr("save"),
        onClick: () => saveActiveTab(),
      }),
      el("button", {
        type: "button",
        class: `btn btn-sm${findVisible ? " on" : ""}`,
        text: L("查找", "Find"),
        onClick: () => { showFind(!findVisible); },
      }),
      el("button", {
        type: "button",
        class: `btn btn-sm${wordWrap ? " on" : ""}`,
        text: L("换行", "Wrap"),
        onClick: () => { wordWrap = !wordWrap; syncCodeOverlay(); renderToolbar(); },
      }),
    );
    if (isMd) {
      toolbar.append(
        el("button", {
          type: "button",
          class: `btn btn-sm${mdSplit ? " on" : ""}`,
          text: L("预览", "Preview"),
          onClick: () => {
            mdSplit = !mdSplit;
            syncCodeOverlay();
            renderToolbar();
          },
        }),
      );
    }

    if (tab?.readOnly) {
      banner.style.display = "flex";
      banner.innerHTML = "";
      banner.append(
        el("span", { text: L("这个文件只能查看，复制到工作区后可以修改。", "View only. Copy it to the workspace to edit.") }),
        el("button", {
          type: "button",
          class: "btn btn-sm",
          text: L("复制到工作区", "Copy to workspace"),
          onClick: async () => {
            try {
              const res = await apiFetch("api/files/copy", { method: "POST", body: { path: tab.path, destDir: "v:/", onConflict: "keep-both" } });
              updateUsage(res.usage);
              await openPath(res.item.path);
              
            } catch (err) {
              toast(err.message, { type: "error" });
            }
          },
        }),
      );
    } else {
      banner.style.display = "none";
    }
  }

  function showFind(on) {
    findVisible = on; findBar.style.display = on ? "flex" : "none"; renderToolbar();
    if (on) findInput.focus();
  }

  function selectTab(idx) {
    activeIdx = idx;
    const tab = activeTab();
    if (tab) {
      textarea.value = tab.content;
      textarea.readOnly = tab.readOnly || (vimEnabled && vimMode === "normal");
    } else {
      textarea.value = "";
      textarea.readOnly = true;
    }
    undoStack = tab ? [tab.content] : [];
    redoStack = [];
    vimMode = "normal";
    vimPending = "";
    renderTabs();
    renderToolbar();
    syncCodeOverlay();
    renderStatus();
    saveTabListToLayout();
  }

  async function openPath(logicalPath) {
    const existingIdx = tabs.findIndex((t) => t.path === logicalPath);
    if (existingIdx >= 0) {
      selectTab(existingIdx);
      return;
    }
    try {
      const data = await apiFetch(`api/files/read?path=${encodeURIComponent(logicalPath)}`);
      tabs.push({
        path: data.path,
        name: data.name,
        content: data.content,
        savedContent: data.content,
        mtimeMs: data.mtimeMs,
        etag: data.etag,
        readOnly: Boolean(data.readOnly),
        dirty: false,
      });
      selectTab(tabs.length - 1);
      textarea.focus();
    } catch (err) {
      toast(err.message, { type: "error" });
    }
  }

  async function createUntitled() {
    const name = await promptDialog(tr("newFile"), "", L("未命名.txt", "untitled.txt"));
    if (!name) return;
    const clean = name.startsWith("v:/") ? name : `v:/${name.replace(/^\/+/, "")}`;
    try {
      const res = await apiFetch("api/files/write", { method: "PUT", body: { path: clean, content: "" } });
      updateUsage(res.usage);
      await openPath(res.file.path);
    } catch (err) {
      toast(err.message, { type: "error" });
    }
  }

  async function saveActiveTab({ force = false } = {}) {
    const tab = activeTab();
    if (!tab) return false;
    if (tab.readOnly) {
      toast(L("这个文件只能查看。", "This file is view only."), { type: "error" });
      return false;
    }
    try {
      const res = await apiFetch("api/files/write", {
        method: "PUT",
        body: {
          path: tab.path,
          content: tab.content,
          expectedMtimeMs: tab.mtimeMs,
          expectedEtag: tab.etag,
          force,
        },
      });
      tab.savedContent = tab.content;
      tab.mtimeMs = res.file.mtimeMs;
      tab.etag = res.file.etag;
      tab.dirty = false;
      updateUsage(res.usage);
      updateDirtyFlagOnWindow();
      renderTabs();
      
      return true;
    } catch (err) {
      if (err.code === "EDIT_CONFLICT" || err.status === 409) {
        const choice = await showModal({
          title: L("文件在别处改过", "Changed elsewhere"),
          bodyNode: el("div", { text: L(`「${tab.name}」打开以后又被改过，要保留哪一份？`, `“${tab.name}” was changed after you opened it. Which one stays?`) }),
          buttons: [
            { label: tr("cancel"), value: "cancel" },
            { label: L("用新的", "Load theirs"), value: "reload" },
            { label: L("另存一份", "Keep both"), value: "copy" },
            { label: L("用我的", "Keep mine"), primary: true, value: "overwrite" },
          ],
        });
        if (choice === "reload") {
          const fresh = await apiFetch(`api/files/read?path=${encodeURIComponent(tab.path)}`);
          tab.content = fresh.content;
          tab.savedContent = fresh.content;
          tab.mtimeMs = fresh.mtimeMs;
          tab.etag = fresh.etag;
          tab.dirty = false;
          textarea.value = tab.content;
          syncCodeOverlay();
          renderTabs();
          updateDirtyFlagOnWindow();
        } else if (choice === "copy") {
          const dot = tab.name.lastIndexOf(".");
          const copyName = dot > 0 ? `${tab.name.slice(0, dot)}${L("（副本）", " (copy)")}${tab.name.slice(dot)}` : `${tab.name}${L("（副本）", " (copy)")}`;
          const parent = tab.path.slice(0, tab.path.lastIndexOf("/") + 1) || "v:/";
          await apiFetch("api/files/write", { method: "PUT", body: { path: `${parent}${copyName}`, content: tab.content, force: true } });
          await openPath(`${parent}${copyName}`);
        } else if (choice === "overwrite") {
          return saveActiveTab({ force: true });
        }
        return false;
      }
      toast(err.message, { type: "error" });
      return false;
    }
  }

  async function closeTab(idx) {
    const tab = tabs[idx];
    if (!tab) return;
    if (tab.dirty) {
      const choice = await showModal({
        title: tr("unsavedTitle"),
        bodyNode: el("div", { text: L(`「${tab.name}」有没保存的修改，要保存吗？`, `Save your changes to “${tab.name}”?`) }),
        buttons: [
          { label: tr("cancel"), value: "cancel" },
          { label: tr("discard"), danger: true, value: "discard" },
          { label: tr("save"), primary: true, value: "save" },
        ],
      });
      if (choice === "cancel" || choice === null) return;
      if (choice === "save") {
        activeIdx = idx;
        const ok = await saveActiveTab();
        if (!ok) return;
      }
    }
    tabs.splice(idx, 1);
    updateDirtyFlagOnWindow();
    if (!tabs.length) {
      activeIdx = -1;
      selectTab(-1);
    } else {
      selectTab(Math.min(idx, tabs.length - 1));
    }
  }

  function pushUndo() {
    const tab = activeTab();
    if (!tab) return;
    if (undoStack[undoStack.length - 1] !== tab.content) {
      undoStack.push(tab.content);
      if (undoStack.length > 100) undoStack.shift();
      redoStack = [];
    }
  }

  function applyContent(newText, nextCaret = null) {
    const tab = activeTab();
    if (!tab || tab.readOnly) return;
    tab.content = newText;
    tab.dirty = tab.content !== tab.savedContent;
    textarea.value = newText;
    if (nextCaret !== null) textarea.setSelectionRange(nextCaret, nextCaret);
    updateDirtyFlagOnWindow();
    renderTabs();
    syncCodeOverlay();
    renderStatus();
  }

  function moveCaretByLines(delta) {
    const text = textarea.value;
    const pos = textarea.selectionStart;
    const lines = text.split("\n");
    let acc = 0;
    let curLine = 0;
    let curCol = 0;
    for (let i = 0; i < lines.length; i++) {
      if (pos <= acc + lines[i].length) {
        curLine = i;
        curCol = pos - acc;
        break;
      }
      acc += lines[i].length + 1;
    }
    const targetLine = Math.max(0, Math.min(lines.length - 1, curLine + delta));
    let targetPos = 0;
    for (let i = 0; i < targetLine; i++) targetPos += lines[i].length + 1;
    targetPos += Math.min(curCol, lines[targetLine].length);
    textarea.setSelectionRange(targetPos, targetPos);
  }

  function lineBounds(text, pos) {
    const start = text.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
    const endNl = text.indexOf("\n", pos);
    const end = endNl === -1 ? text.length : endNl;
    return { start, end, hasNl: endNl !== -1 };
  }

  async function execVimCommand(raw) {
    const cmd = raw.trim();
    vimMode = "normal";
    cmdInput.value = "";
    textarea.focus();
    renderStatus();

    if (cmd.startsWith("!")) {
      toast(L("这里没有 :! 命令。", ":! is not available here."), { type: "error" });
      return;
    }
    if (cmd === "w") {
      await saveActiveTab();
    } else if (cmd === "q") {
      await closeTab(activeIdx);
    } else if (cmd === "q!") {
      const t = activeTab();
      if (t) {
        t.dirty = false;
        await closeTab(activeIdx);
      }
    } else if (cmd === "wq" || cmd === "x") {
      const ok = await saveActiveTab();
      if (ok) await closeTab(activeIdx);
    } else if (cmd === "set wrap") {
      wordWrap = true;
      syncCodeOverlay();
    } else if (cmd === "set nowrap") {
      wordWrap = false;
      syncCodeOverlay();
    } else if (cmd) {
      toast(L(`没有这个命令：:${cmd}`, `Unknown command: :${cmd}`), { type: "error" });
    }
  }

  cmdInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      execVimCommand(cmdInput.value);
    } else if (e.key === "Escape") {
      e.preventDefault();
      vimMode = "normal";
      cmdInput.value = "";
      textarea.focus();
      renderStatus();
    }
  });

  // Find/replace bar
  findBar.append(
    findInput,
    replaceInput,
    el("button", {
      type: "button",
      class: "btn btn-sm",
      text: L("下一个", "Next"),
      onClick: () => {
        const needle = findInput.value;
        if (!needle) return;
        const text = textarea.value;
        let idx = text.indexOf(needle, textarea.selectionEnd);
        if (idx === -1) idx = text.indexOf(needle, 0);
        if (idx >= 0) {
          textarea.focus();
          textarea.setSelectionRange(idx, idx + needle.length);
        } else {
          toast(L("没有找到", "No match"));
        }
      },
    }),
    el("button", {
      type: "button",
      class: "btn btn-sm",
      text: L("全部替换", "Replace all"),
      onClick: () => {
        const needle = findInput.value;
        const tab = activeTab();
        if (!needle || !tab || tab.readOnly) return;
        pushUndo();
        const next = tab.content.split(needle).join(replaceInput.value);
        applyContent(next);
        
      },
    }),
    el("button", {
      type: "button",
      class: "btn btn-sm btn-ghost",
      text: "×",
      "aria-label": L("关闭", "Close"),
      onClick: () => showFind(false),
    }),
  );

  textarea.addEventListener("scroll", syncScroll);
  textarea.addEventListener("click", renderStatus);
  textarea.addEventListener("keyup", renderStatus);
  textarea.addEventListener("input", () => {
    const tab = activeTab();
    if (!tab || tab.readOnly) return;
    tab.content = textarea.value;
    tab.dirty = tab.content !== tab.savedContent;
    updateDirtyFlagOnWindow();
    renderTabs();
    syncCodeOverlay();
    renderStatus();
  });

  textarea.addEventListener("keydown", (e) => {
    const tab = activeTab();
    if (!tab) return;

    // Global save shortcut
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      saveActiveTab();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      showFind(true);
      return;
    }

    if (!vimEnabled) {
      if (e.key === "Tab" && !tab.readOnly) {
        e.preventDefault();
        const spaces = " ".repeat(state.settings?.editorTabSize || 2);
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const next = textarea.value.slice(0, start) + spaces + textarea.value.slice(end);
        pushUndo();
        applyContent(next, start + spaces.length);
      }
      return;
    }

    // Vim mode
    if (vimMode === "insert") {
      if (e.key === "Escape") {
        e.preventDefault();
        vimMode = "normal";
        vimPending = "";
        textarea.readOnly = true;
        syncCodeOverlay();
        renderStatus();
      } else if (e.key === "Tab" && !tab.readOnly) {
        e.preventDefault();
        const spaces = " ".repeat(state.settings?.editorTabSize || 2);
        const start = textarea.selectionStart;
        const next = textarea.value.slice(0, start) + spaces + textarea.value.slice(textarea.selectionEnd);
        applyContent(next, start + spaces.length);
      }
      return;
    }

    if (vimMode === "normal") {
      if (e.ctrlKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        if (redoStack.length) {
          undoStack.push(tab.content);
          applyContent(redoStack.pop());
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();

      const key = e.key;
      const text = textarea.value;
      const pos = textarea.selectionStart;
      const lb = lineBounds(text, pos);

      if (vimPending === "g") {
        vimPending = "";
        if (key === "g") textarea.setSelectionRange(0, 0);
        renderStatus();
        return;
      }
      if (vimPending === "d") {
        vimPending = "";
        if (key === "d" && !tab.readOnly) {
          pushUndo();
          const cutEnd = lb.hasNl ? lb.end + 1 : lb.end;
          vimRegister = text.slice(lb.start, cutEnd);
          if (!vimRegister.endsWith("\n")) vimRegister += "\n";
          const next = text.slice(0, lb.start) + text.slice(cutEnd);
          applyContent(next, Math.min(lb.start, next.length));
        }
        renderStatus();
        return;
      }
      if (vimPending === "y") {
        vimPending = "";
        if (key === "y") {
          const cutEnd = lb.hasNl ? lb.end + 1 : lb.end;
          vimRegister = text.slice(lb.start, cutEnd);
          if (!vimRegister.endsWith("\n")) vimRegister += "\n";
          
        }
        renderStatus();
        return;
      }

      switch (key) {
        case ":":
          vimMode = "command";
          renderStatus();
          setTimeout(() => cmdInput.focus(), 0);
          break;
        case "i":
          if (tab.readOnly) break;
          pushUndo();
          vimMode = "insert";
          textarea.readOnly = false;
          syncCodeOverlay();
          break;
        case "a":
          if (tab.readOnly) break;
          pushUndo();
          vimMode = "insert";
          textarea.readOnly = false;
          textarea.setSelectionRange(Math.min(text.length, pos + 1), Math.min(text.length, pos + 1));
          syncCodeOverlay();
          break;
        case "o":
          if (tab.readOnly) break;
          pushUndo();
          applyContent(text.slice(0, lb.end) + "\n" + text.slice(lb.end), lb.end + 1);
          vimMode = "insert";
          textarea.readOnly = false;
          syncCodeOverlay();
          break;
        case "h":
          textarea.setSelectionRange(Math.max(0, pos - 1), Math.max(0, pos - 1));
          break;
        case "l":
          textarea.setSelectionRange(Math.min(text.length, pos + 1), Math.min(text.length, pos + 1));
          break;
        case "j":
          moveCaretByLines(1);
          break;
        case "k":
          moveCaretByLines(-1);
          break;
        case "0":
          textarea.setSelectionRange(lb.start, lb.start);
          break;
        case "$":
          textarea.setSelectionRange(lb.end, lb.end);
          break;
        case "w": {
          const rest = text.slice(pos);
          const m = /^\S*\s+/.exec(rest);
          const nextPos = m ? pos + m[0].length : text.length;
          textarea.setSelectionRange(nextPos, nextPos);
          break;
        }
        case "b": {
          const before = text.slice(0, pos).replace(/\s+$/, "");
          const idx = Math.max(before.lastIndexOf(" "), before.lastIndexOf("\n"));
          const nextPos = idx >= 0 ? idx + 1 : 0;
          textarea.setSelectionRange(nextPos, nextPos);
          break;
        }
        case "g":
          vimPending = "g";
          break;
        case "G":
          textarea.setSelectionRange(text.length, text.length);
          break;
        case "d":
          vimPending = "d";
          break;
        case "y":
          vimPending = "y";
          break;
        case "p":
          if (!tab.readOnly && vimRegister) {
            pushUndo();
            const insertAt = lb.hasNl ? lb.end + 1 : text.length;
            const prefix = lb.hasNl || text.endsWith("\n") || !text ? "" : "\n";
            applyContent(text.slice(0, insertAt) + prefix + vimRegister + text.slice(insertAt), insertAt);
          }
          break;
        case "u":
          if (!tab.readOnly && undoStack.length > 1) {
            redoStack.push(undoStack.pop());
            applyContent(undoStack[undoStack.length - 1]);
          }
          break;
        case "x":
          if (!tab.readOnly && pos < text.length) {
            pushUndo();
            applyContent(text.slice(0, pos) + text.slice(pos + 1), pos);
          }
          break;
        case "/":
          showFind(true);
          break;
      }
      renderStatus();
    }
  });

  const onSettingsCb = (s) => {
    vimEnabled = Boolean(s.editorVimMode);
    wordWrap = Boolean(s.editorWordWrap);
    minimapOn = Boolean(s.editorMinimap);
    textarea.style.tabSize = String(s.editorTabSize || 2);
    highlightEl.style.tabSize = String(s.editorTabSize || 2);
    if (activeTab()) textarea.readOnly = activeTab().readOnly || (vimEnabled && vimMode === "normal");
    syncCodeOverlay();
    renderToolbar();
    renderStatus();
  };
  state.onSettingsChanged.push(onSettingsCb);

  // Restore tabs or open initial path
  const initialPaths = [];
  if (win.appState?.path) initialPaths.push(win.appState.path);
  if (Array.isArray(win.appState?.tabs)) {
    for (const p of win.appState.tabs) if (!initialPaths.includes(p)) initialPaths.push(p);
  }
  renderTabs();
  renderToolbar();
  syncCodeOverlay();
  renderStatus();
  (async () => {
    for (const p of initialPaths) await openPath(p);
  })();

  return {
    openPath,
    async confirmClose() {
      if (!tabs.some((t) => t.dirty)) return true;
      const ok = await confirmDialog(
        tr("unsavedTitle"),
        L("还有没保存的修改，关闭后会丢失。", "Unsaved changes will be lost."),
        { danger: true, confirmLabel: tr("discard") },
      );
      return Boolean(ok);
    },
    destroy() {
      state.onSettingsChanged = state.onSettingsChanged.filter((fn) => fn !== onSettingsCb);
    },
  };
}
