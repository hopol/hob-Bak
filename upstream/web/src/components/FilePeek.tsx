// 文件卡片上的预览小窗：露出文件开头一段，点卡片才看全文。只给浏览器里能预览的文件，其余还是一行名字。
import { useEffect, useState } from "react";
import { fileKind } from "../../../shared/files.ts";
import type { FileKind } from "../../../shared/types.ts";
import { fileUrl } from "../store.ts";
import { parseDelimited } from "./FilePreview.tsx";
import { Markdown } from "./Markdown.tsx";

/** 小窗里最多看得到几十行，取开头这么多就够 */
const HEAD_BYTES = 4096;
const TEXT_KINDS: FileKind[] = ["markdown", "csv", "json", "xml", "code", "text"];

export function canPeek(path: string): boolean {
  const kind = fileKind(path);
  if (!kind) return false;
  // 安卓浏览器不能在页面里显示 PDF
  return kind === "html" || TEXT_KINDS.includes(kind) || (kind === "pdf" && typeof navigator !== "undefined" && navigator.pdfViewerEnabled);
}

// 往上滚再滚回来会重新挂上，读过的开头留着，不再请求也不再变高
const heads = new Map<string, string>();

function useHead(path: string, wanted: boolean): string | null | undefined {
  const [text, setText] = useState<string | null | undefined>(() => heads.get(path));
  useEffect(() => {
    if (!wanted || text !== undefined) return;
    const controller = new AbortController();
    void fetch(fileUrl(path, { truncate: HEAD_BYTES }), { signal: controller.signal })
      .then(async (res) => (res.ok ? (await res.text()).replace(/\uFFFD+$/, "") : null)) // 截在半个字上会多出替换符
      .catch(() => null)
      .then((head) => {
        if (controller.signal.aborted) return;
        if (head) heads.set(path, head);
        setText(head || null);
      });
    return () => controller.abort();
  }, [path, wanted, text]);
  return text;
}

export function FilePeek({ path }: { path: string }) {
  const kind = fileKind(path)!;
  const framed = kind === "html" || kind === "pdf";
  const text = useHead(path, !framed);
  if (text === null && !framed) return null;
  return (
    <span className={`fpeek ${kind}${framed || text === undefined ? " tall" : ""}`} aria-hidden="true" inert>
      {kind === "html" ? <iframe sandbox="allow-scripts" loading="lazy" tabIndex={-1} title="" src={fileUrl(path, { inline: true }) + (document.documentElement.classList.contains("dark") ? "#dark" : "#light")} />
        : kind === "pdf" ? <iframe loading="lazy" tabIndex={-1} title="" src={`${fileUrl(path)}#toolbar=0&navpanes=0&scrollbar=0&view=FitH`} />
        : text ? <span className="fpeek-doc">{kind === "markdown" ? <Markdown className="fp-md markdown-body" text={text} />
          : kind === "csv" ? <table className="fp-table"><tbody>{parseDelimited(text, path.toLowerCase().endsWith(".tsv") ? "\t" : ",").slice(0, 12).map((row, r) => <tr key={r}>{row.slice(0, 8).map((cell, c) => r ? <td key={c}>{cell}</td> : <th key={c}>{cell}</th>)}</tr>)}</tbody></table>
          : <span className="fpeek-code mono">{text}</span>}</span>
        : null}
    </span>
  );
}
