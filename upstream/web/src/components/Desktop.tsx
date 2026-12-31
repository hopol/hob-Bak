import { lazy } from "react";

/**
 * 云桌面的画面，用到才下载。小屏、右栏展开、接管、全屏都从这一个入口进：
 * 各写一个 lazy，换过去时会先空 300 毫秒。
 */
export const Desktop = lazy(() => import("./DesktopView.tsx").then((module) => ({ default: module.DesktopPane })));
