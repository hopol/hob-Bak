// 「发现」里的卡片：点卡片就去聊它，别的操作都收进右上角的「…」，卡片上不摆一排按钮。
import type { MouseEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "../../../shared/i18n.ts";
import { Icon } from "../icons.tsx";
import { useMenu } from "./use-menu.ts";

export function CardMore({ items }: { items: { label: string; run: () => void }[] }) {
  const menu = useMenu();
  return (
    <>
      <button type="button" className="card-more" title={t("更多操作")} aria-label={t("更多操作")} aria-haspopup="menu" aria-expanded={menu.menu !== null} onClick={(event) => menu.toggle("card", event.currentTarget)}>
        <Icon name="more" size={16} />
      </button>
      {menu.menu ? createPortal(
        <div className="amenu" ref={menu.box} role="menu">
          {items.map((item) => <button key={item.label} type="button" role="menuitem" onClick={() => { menu.close(); item.run(); }}>{item.label}</button>)}
        </div>,
        document.body,
      ) : null}
    </>
  );
}

/** 点卡片空白和正文时做什么；点到链接、按钮、图片，或者正在选字，都不算。键盘从「…」里的同一项走。 */
export const onCard = (run: () => void) => (event: MouseEvent<HTMLElement>) => {
  if (!event.currentTarget.contains(event.target as Node) || (event.target as HTMLElement).closest("a, button, img, video") || String(getSelection() ?? "")) return;
  run();
};
