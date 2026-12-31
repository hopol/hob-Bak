// 常用应用：图标加名字的小块，点一下直接打开用；右键或长按出菜单（详情、设为常用）。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "../../../shared/i18n.ts";
import type { AppSummary } from "../../../shared/types.ts";
import { openApp, setAppPinned, useAppSelect } from "../store.ts";
import { Icon } from "../icons.tsx";
import { AppIcon } from "./AppIcon.tsx";
import { useContextBox, useHoldMenu } from "./hold-menu.ts";

/** 设成常用的应用，先设的在前。 */
export const pinnedApps = (apps: AppSummary[]): AppSummary[] => apps.filter((app) => app.pinnedAt).sort((a, b) => a.pinnedAt!.localeCompare(b.pinnedAt!));

/** 一个应用的右键 / 长按菜单：handlers 挂在它的按钮上，点击时先问 takeHeld（长按后补的那次点击不算）。 */
export function useAppMenu(app: AppSummary) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const box = useContextBox(at, () => setAt(null));
  const hold = useHoldMenu((x, y) => setAt({ x, y }));
  const run = (go: () => void) => () => { setAt(null); go(); };
  return {
    ...hold,
    menu: at ? createPortal(
      <div className="amenu" role="menu" aria-label={app.name} ref={box}>
        <button role="menuitem" onClick={run(() => openApp(app.id, false, true))}>{t("详情")}</button>
        <button role="menuitem" onClick={run(() => void setAppPinned(app.id, !app.pinnedAt))}>{app.pinnedAt ? t("取消常用") : t("设为常用")}</button>
      </div>, document.body) : null,
  };
}

/** 图标在上、名字在下的一块。 */
export function AppTile({ app, size, className = "" }: { app: AppSummary; size: number; className?: string; }) {
  const menu = useAppMenu(app);
  const update = useAppSelect((st) => (st.appUpdates ?? []).some((u) => u.id === app.id));
  const news = app.missingConfig?.length ? t("待配置") : update ? t("有新版本") : "";
  return (
    <>
      <button type="button" className={`app-tile ${className}`} title={app.name} {...menu.handlers}
        onClick={() => { if (!menu.takeHeld()) openApp(app.id); }}>
        <span className="app-tile-icon"><AppIcon app={app} size={size} />{news ? <span className="app-open-dot" role="img" aria-label={news} /> : null}</span>
        <span className="app-tile-name">{app.name}</span>
      </button>
      {menu.menu}
    </>
  );
}

/** 竖栏上的「应用」：鼠标停上去在旁边展开常用应用，移开收起；点按钮照常进应用页。 */
export function RailApps({ pins, onAll, children }: { pins: AppSummary[]; onAll: () => void; children: ReactNode }) {
  const [top, setTop] = useState<number | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const later = (ms: number, value: number | null) => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setTop(value), ms); };
  return (
    <div onClick={() => later(0, null)}
      onPointerEnter={(e) => { if (e.pointerType === "mouse") later(120, e.currentTarget.getBoundingClientRect().top); }}
      onPointerLeave={(e) => { if (e.pointerType === "mouse") later(180, null); }}>
      {children}
      {top === null || !pins.length ? null : (
        <div className="apps-fly" style={{ top }}>
          <div className="apps-panel" role="group" aria-label={t("常用应用")}>
            <div className="app-tiles">{pins.map((app) => <AppTile key={app.id} app={app} size={52} />)}</div>
            <button type="button" className="apps-panel-all" onClick={onAll}>{t("全部应用")}<Icon name="chev" size={15} /></button>
          </div>
        </div>
      )}
    </div>
  );
}
