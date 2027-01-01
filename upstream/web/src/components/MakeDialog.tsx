// 「新建助手」和「让 Hob 做一个应用」：写一句，由主助手在对话里做。不往对话的输入框里填半句话，没发出去就会一直留在那里。
import { useState } from "react";
import { t } from "../../../shared/i18n.ts";
import { closeMake, startWithPrimary, useAppSelect } from "../store.ts";
import { DialogShell } from "./DialogShell.tsx";

const KINDS = {
  assistant: () => ({ title: t("新建助手"), ask: t("填写助手的职责"), prompt: t("我想创建一个专属助手，负责："), examples: [t("润色文章，拟标题"), t("每天出十道英语题，讲解错题"), t("记录饮食和运动，每周给出建议")] }),
  app: () => ({ title: t("做一个应用"), ask: t("描述所需的应用"), prompt: t("帮我做一个应用："), examples: [t("记录每笔支出，按类别汇总"), t("每天背二十个单词，答错的隔天再练"), t("按出行天数和天气列出行李清单")] }),
};

export function MakeDialog({ kind }: { kind: keyof typeof KINDS }) {
  const [text, setText] = useState("");
  const name = useAppSelect((s) => s.assistants.find((a) => a.primary)?.name ?? "Hob");
  const { title, ask, prompt, examples } = KINDS[kind]();
  return (
    <DialogShell label={title} title={title} className="make-dialog" onClose={closeMake}
      onSubmit={(event) => { event.preventDefault(); if (!text.trim()) return; closeMake(); startWithPrimary(prompt + text.trim()); }}
      actions={<><button type="button" className="hob-btn" onClick={closeMake}>{t("取消")}</button><button type="submit" className="hob-btn hob-btn-primary" disabled={!text.trim()}>{t("创建")}</button></>}>
      <label className="gcreate-field">
        <span>{ask}</span>
        <input autoFocus value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      <div className="make-examples">{examples.map((one) => <button type="button" key={one} onClick={() => setText(one)}>{one}</button>)}</div>
      <div className="gcreate-note">{t("提交后由 {name} 在对话中完成，可以继续补充要求。", { name })}</div>
    </DialogShell>
  );
}
