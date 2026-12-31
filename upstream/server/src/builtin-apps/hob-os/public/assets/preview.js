import {
  apiFetch,
  el,
  formatBytes,
  formatDate,
  highlightCode,
  L,
  renderSafeMarkdown,
  state,
  toast,
  tr,
} from "./core.js";

export function createPreviewApp(container, win) {
  let currentPath = win.appState?.path || null;
  let imgScale = 1;
  let mdSourceMode = false;

  const header = el("div", { class: "preview-header" });
  const stage = el("div", { class: "preview-stage" });
  const shell = el("div", { class: "preview-shell" }, [header, stage]);
  container.append(shell);

  function renderEmpty() {
    header.innerHTML = "";
    header.append(el("span", { class: "preview-meta", text: L("未选择文件", "No file selected") }));
    stage.innerHTML = "";
    stage.append(el("div", { class: "empty-state" }, [
      el("p", { text: L("在「文件」里打开一个文件，就会显示在这里。", "Open something in Files to see it here.") }),
    ]));
  }

  async function openPath(logicalPath) {
    currentPath = logicalPath;
    imgScale = 1;
    mdSourceMode = false;
    win.appState = { path: logicalPath };
    state.windowManager?.scheduleSaveLayout?.();
    stage.innerHTML = "";
    stage.append(el("div", { class: "empty-state" }, [el("p", { text: L("正在打开…", "Opening…") })]));

    try {
      const { item } = await apiFetch(`api/files/stat?path=${encodeURIComponent(logicalPath)}`);
      renderHeader(item);
      win.setTitle?.(item.name);
      await renderBody(item);
    } catch (err) {
      header.innerHTML = "";
      stage.innerHTML = "";
      stage.append(el("div", { class: "empty-state" }, [el("p", { style: { color: "var(--danger)" }, text: err.message })]));
    }
  }

  function renderHeader(item, extraBtns = []) {
    header.innerHTML = "";
    const left = el("div", { style: { minWidth: "0" } }, [
      el("div", { class: "preview-meta", text: `${formatBytes(item.size)} · ${formatDate(item.modifiedAt)}` }),
    ]);
    const right = el("div", { style: { display: "flex", gap: "5px", flexWrap: "wrap" } }, [
      ...extraBtns,
      state.can.handoff ? el("button", { type: "button", class: "btn btn-sm", text: L("交给助手", "Ask assistant"), onClick: () => state.windowManager.ask([item.path], "") }) : null,
      el("button", {
        type: "button",
        class: "btn btn-sm",
        text: tr("download"),
        onClick: () => {
          const a = el("a", { href: `api/files/download?path=${encodeURIComponent(item.path)}`, download: item.name });
          document.body.append(a);
          a.click();
          a.remove();
        },
      }),
    ]);
    header.append(left, right);
  }

  async function renderBody(item) {
    stage.innerHTML = "";
    const lower = item.name.toLowerCase();
    const rawUrl = `api/files/raw?path=${encodeURIComponent(item.path)}`;

    // Images (raster safe; SVG shown as source text to prevent script execution)
    if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico", ".svg"].some((e) => lower.endsWith(e))) {
      const img = el("img", { src: lower.endsWith(".svg") ? `${rawUrl}&render=1` : rawUrl, alt: item.name });
      renderHeader(item, [
        el("button", { type: "button", class: "btn btn-sm", text: "−", onClick: () => { imgScale = Math.max(0.25, imgScale - 0.25); img.style.transform = `scale(${imgScale})`; } }),
        el("button", { type: "button", class: "btn btn-sm", text: L("适合窗口", "Fit"), onClick: () => { imgScale = 1; img.style.transform = "scale(1)"; } }),
        el("button", { type: "button", class: "btn btn-sm", text: "+", onClick: () => { imgScale = Math.min(4, imgScale + 0.25); img.style.transform = `scale(${imgScale})`; } }),
      ]);
      stage.append(el("div", { class: "preview-img-wrap" }, [img]));
      return;
    }

    // PDF
    if (lower.endsWith(".pdf")) {
      const frame = el("iframe", {
        class: "preview-pdf",
        src: rawUrl,
        title: item.name,
      });
      stage.append(frame);
      return;
    }

    // Audio
    if ([".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac"].some((e) => lower.endsWith(e))) {
      const audio = el("audio", { class: "preview-media", src: rawUrl, controls: true });
      audio.addEventListener("error", () => {
        stage.append(el("p", { style: { color: "var(--warn)", textAlign: "center" }, text: L("浏览器播放不了这种音频，可以下载后打开。", "This browser cannot play it. Download it instead.") }));
      });
      stage.append(audio);
      return;
    }

    // Video
    if ([".mp4", ".webm", ".mov", ".mkv"].some((e) => lower.endsWith(e))) {
      const video = el("video", { class: "preview-media", src: rawUrl, controls: true });
      video.addEventListener("error", () => {
        stage.append(el("p", { style: { color: "var(--warn)", textAlign: "center" }, text: L("浏览器播放不了这种视频，可以下载后打开。", "This browser cannot play it. Download it instead.") }));
      });
      stage.append(video);
      return;
    }

    // ZIP read-only Central Directory listing
    if (lower.endsWith(".zip")) {
      const data = await apiFetch(`api/files/zip-list?path=${encodeURIComponent(item.path)}`);
      const info = el("div", { class: "preview-meta", style: { marginBottom: "10px" }, text: L(`${data.totalEntries} 个文件，解压后 ${formatBytes(data.totalUncompressed)}`, `${data.totalEntries} files, ${formatBytes(data.totalUncompressed)} unpacked`) });
      stage.append(info);
      const table = el("table", { class: "zip-table" }, [
        el("thead", {}, [el("tr", {}, [
          el("th", { text: tr("name") }),
          el("th", { text: tr("size") }),
        ])]),
      ]);
      const tbody = el("tbody");
      for (const e of data.entries || []) {
        tbody.append(el("tr", {}, [
          el("td", { text: e.name }),
          el("td", { class: "tabular", text: e.isDir ? "" : formatBytes(e.size) }),
        ]));
      }
      table.append(tbody);
      stage.append(table);
      return;
    }

    // Markdown / Text / Code / HTML / SVG (safe source-only for HTML/SVG)
    try {
      const data = await apiFetch(`api/files/read?path=${encodeURIComponent(item.path)}`);
      const isMd = /\.mdx?$|\.markdown$/i.test(item.name);
      if (isMd) {
        const renderMd = () => {
          stage.innerHTML = "";
          if (mdSourceMode) {
            stage.append(el("pre", { class: "preview-code", html: highlightCode(data.content, item.name) }));
          } else {
            stage.append(el("div", { class: "md-body", html: renderSafeMarkdown(data.content) }));
          }
          renderHeader(item, [
            el("button", {
              type: "button",
              class: "btn btn-sm",
              text: mdSourceMode ? L("排版", "Rendered") : L("原文", "Source"),
              onClick: () => {
                mdSourceMode = !mdSourceMode;
                renderMd();
              },
            }),
            !item.readOnly
              ? el("button", { type: "button", class: "btn btn-sm", text: tr("openInEditor"), onClick: () => state.windowManager?.openApp("editor", { path: item.path }) })
              : null,
          ]);
        };
        renderMd();
        return;
      }

      let content = data.content;
      if (lower.endsWith(".json")) {
        try {
          content = JSON.stringify(JSON.parse(content), null, 2);
        } catch { /* keep raw */ }
      }
      const edit = item.readOnly ? null : el("button", { type: "button", class: "btn btn-sm", text: tr("openInEditor"), onClick: () => state.windowManager?.openApp("editor", { path: item.path }) });
      renderHeader(item, [edit]);
      if (/\.[ct]sv$/.test(lower)) {
        const [head = [], ...rows] = parseTable(content, lower.endsWith(".tsv") ? "\t" : ",");
        const shown = rows.slice(0, 1000); const cells = (row, tag) => el("tr", {}, row.map((text) => el(tag, { text, class: /^-?[\d.,]+%?$/.test(text) ? "tabular" : "" })));
        stage.append(el("div", { class: "sheet" }, [el("table", {}, [el("thead", {}, [cells(head, "th")]), el("tbody", {}, shown.map((row) => cells(row, "td")))])]));
        if (rows.length > shown.length) stage.append(el("p", { class: "hint", text: L(`共 ${rows.length} 行，这里显示前 1000 行。`, `Showing the first 1000 of ${rows.length} rows.`) }));
        return;
      }
      if (/\.html?$/.test(lower)) { // its own sealed-off origin: the page runs, but reaches nothing here
        const page = el("iframe", { class: "preview-page", src: `${rawUrl}&render=1`, title: item.name, sandbox: "allow-scripts allow-popups" });
        const source = el("pre", { class: "preview-code", html: highlightCode(content, item.name), hidden: true });
        const flip = el("button", { type: "button", class: "btn btn-sm", text: L("原文", "Source"), onClick: () => { page.hidden = !page.hidden; source.hidden = !source.hidden; flip.textContent = page.hidden ? L("网页", "Page") : L("原文", "Source"); } });
        renderHeader(item, [flip, edit]);
        stage.append(page, source);
        return;
      }
      stage.append(el("pre", { class: "preview-code", html: highlightCode(content, item.name) }));
    } catch (err) {
      stage.append(el("div", { class: "empty-state" }, [
        el("p", { text: L("这种文件不能在这里预览，可以下载后打开。", "No preview for this kind of file. Download it instead.") }),
      ]));
    }
  }

  if (currentPath) openPath(currentPath);
  else renderEmpty();

  return { openPath };
}

/** CSV or TSV text as rows; quoted cells may hold the separator, line breaks and doubled quotes. */
export function parseTable(text, separator) {
  const rows = [[""]]; let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]; const row = rows.at(-1);
    if (quoted) { if (ch !== '"') row[row.length - 1] += ch; else if (text[i + 1] === '"') { row[row.length - 1] += ch; i += 1; } else quoted = false; }
    else if (ch === '"' && row.at(-1) === "") quoted = true;
    else if (ch === separator) row.push("");
    else if (ch === "\n") rows.push([""]);
    else if (ch !== "\r") row[row.length - 1] += ch;
  }
  return rows.filter((row) => row.some(Boolean));
}
