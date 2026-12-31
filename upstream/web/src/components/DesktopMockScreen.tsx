import { useEffect, useId, useState } from "react";
import { desktopDemoFrame } from "../mock.ts";
import { isSiteDesktop, siteDesktopBills } from "../mock-site.ts";
import { currentLocale, t } from "../../../shared/i18n.ts";

let startedAt: number | undefined, frozen: number | undefined;

/** All mock desktop views share the same clock, including newly opened full-screen views. */
export function useDesktopDemo(enabled: boolean) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    startedAt ??= Date.now();
    const tick = () => {
      // 官网那一页在接管期间停住，别让页面自己往下点
      if (isSiteDesktop() && document.querySelector(".desktop-overlay .hob-tag.live")) startedAt = Date.now() - (frozen ??= Date.now() - startedAt!);
      else frozen = undefined;
      setElapsed(Date.now() - startedAt!);
    };
    tick();
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [enabled]);
  return desktopDemoFrame(elapsed);
}

/** 官网截图和录屏用的页面：虚构的电力公司账单页。 */
function BillsScreen({ done }: { done: number }) {
  const copy = siteDesktopBills(currentLocale() !== "en");
  return <svg className="desktop-shot" viewBox="0 0 1280 800" preserveAspectRatio="xMidYMid meet" fontFamily='Inter, system-ui, "PingFang SC", "Noto Sans SC", sans-serif' fontSize="17" fill="#1c2530">
    <rect width="1280" height="800" fill="#fff" /><rect width="1280" height="42" fill="#dee3e9" /><path d="M14 42V18a10 10 0 0 1 10-10h250a10 10 0 0 1 10 10v24z" fill="#fff" />
    <rect x="30" y="18" width="14" height="14" rx="4" fill="#1f7a5c" /><text x="54" y="30" fontSize="14">{copy.tabTitle}</text>
    <rect x="96" y="48" width="1168" height="30" rx="15" fill="#eff2f5" /><text x="18" y="69" fill="#6b7580">←  →  ⟳</text><text x="114" y="68" fontSize="14">{copy.address}</text>
    <rect y="84" width="1280" height="64" fill="#1f7a5c" />
    <g fill="#fff"><text x="56" y="123" fontSize="20" fontWeight="650">{copy.brand}</text><g fontSize="16"><text x="290" y="122" opacity=".8">{copy.navUsage}</text><text x="376" y="122">{copy.navBilling}</text><text x="462" y="122" opacity=".8">{copy.navPayments}</text><text x="1224" y="122" textAnchor="end">{copy.navAccount}</text></g></g>
    <text x="56" y="207" fontSize="29" fontWeight="650">{copy.heading}</text><text x="56" y="238" fill="#65707c">{copy.note}</text>
    <g fill="#65707c" fontSize="15"><text x="56" y="292">{copy.colMonth}</text><text x="420" y="292">{copy.colUsage}</text><text x="730" y="292">{copy.colAmount}</text></g>
    {copy.months.map((month, i) => { const y = 310 + i * 56; return <g key={month}>
      <path d={`M56 ${y}h1168`} stroke="#e8ecf0" /><text x="56" y={y + 34} fontWeight="600">{month}</text><text x="420" y={y + 34}>{copy.usage[i]} kWh</text><text x="730" y={y + 34}>{copy.price[i]}</text>
      {i < done ? <text x="1040" y={y + 34} fill="#1f7a5c">✓ {copy.downloaded}</text> : <><rect x="1040" y={y + 11} width="136" height="35" rx="8" fill="none" stroke="#1f7a5c" strokeWidth="1.3" /><text x="1108" y={y + 34} fill="#1f7a5c" fontSize="16" textAnchor="middle">{copy.downloadPdf}</text></>}
    </g>; })}
  </svg>;
}

/** Explicit mock scene: a fictional reading-list form, with the same coordinates as its cursor. */
export function DesktopMockScreen() {
  const frame = useDesktopDemo(true);
  const clipId = useId();
  const query = t("周末阅读清单");
  if (isSiteDesktop()) return <BillsScreen done={frame.step} />;
  const steps = [t("正在打开页面"), t("正在阅读页面"), t("选择输入框"), t("填写阅读主题"), t("向下查看选项"), t("正在刷新页面"), t("正在阅读页面"), t("创建阅读清单"), t("阅读清单已创建"), t("返回上一页"), t("前往下一页"), t("正在阅读页面"), t("演示结束")];
  return <svg className="desktop-shot" viewBox="0 0 1280 800" preserveAspectRatio="xMidYMid meet" aria-label={t("云桌面操作演示")} data-demo-step={frame.step}>
    <defs><clipPath id={clipId}><rect y="82" width="1280" height="718" /></clipPath></defs>
    <rect width="1280" height="800" fill="#f6f7f9" />
    <rect width="1280" height="40" fill="#e4e9f1" />
    <rect x="18" y="8" width="260" height="32" rx="9" fill="#fff" />
    <g fill="#505967" fontSize="16" fontFamily="system-ui, sans-serif">
      <text x="40" y="29">{t("阅读清单")}</text><text x="248" y="29">×</text>
      <rect y="40" width="1280" height="42" fill="#fff" />
      <text x="24" y="68">←</text><text x="62" y="68">→</text><text x="100" y="68">↻</text>
      <rect x="140" y="47" width="1100" height="28" rx="14" fill="#f0f2f5" />
      <text x="162" y="67">reading.example.org/lists/new</text>
    </g>
    <g clipPath={`url(#${clipId})`} fontFamily="system-ui, sans-serif">
      <g className="desktop-demo-page" style={{ transform: `translateY(${frame.scrolled ? -260 : 0}px)` }}>
        <rect x="248" y="122" width="784" height="850" rx="18" fill="#fff" stroke="#e4e7ec" />
        <text x="292" y="184" fill="#182330" fontSize="28" fontWeight="600">{t("准备下一份阅读清单")}</text>
        <text x="292" y="222" fill="#7a8390" fontSize="17">{t("选一个主题，留一点时间给自己。")}</text>
        <text x="292" y="279" fill="#505967" fontSize="18">{t("阅读主题")}</text>
        <rect x="292" y="300" width="696" height="58" rx="10" fill="#fafbfd" stroke={frame.step === 2 || frame.step === 3 ? "#90b9e8" : "#dde2e8"} />
        <text x="312" y="337" fill={frame.typed ? "#182330" : "#a1a9b3"} fontSize="21">{frame.typed ? query.slice(0, Math.ceil(query.length * frame.typed)) : t("输入一个阅读主题")}</text>
        <text x="292" y="419" fill="#505967" fontSize="18">{t("可选分类")}</text>
        {[t("自然与旅行"), t("设计与生活"), t("科学与发现")].map((label, i) => <g key={label}>
          <rect x="292" y={445 + i * 91} width="696" height="72" rx="10" fill="#f8f9fb" />
          <circle cx="324" cy={481 + i * 91} r="10" fill="#fff" stroke="#d5dce5" />
          <text x="350" y={488 + i * 91} fill="#505967" fontSize="20">{label}</text>
        </g>)}
        <text x="292" y="786" fill="#7a8390" fontSize="18">{t("清单会保存在你的书架中。")}</text>
        <rect x="800" y="852" width="188" height="56" rx="12" fill="#263647" />
        <text x="894" y="888" textAnchor="middle" fill="#fff" fontSize="20">{frame.step >= 8 ? t("已创建") : t("创建清单")}</text>
        {frame.step >= 8 ? <text x="292" y="888" fill="#368564" fontSize="20">{t("阅读清单已创建")}</text> : null}
      </g>
    </g>
    <rect x="1266" y={frame.scrolled ? 370 : 98} width="7" height="290" rx="4" fill="#c3c9d1" />
    <rect x="24" y="748" width="390" height="32" rx="16" fill="#e9edf2" />
    <text x="42" y="770" fill="#687585" fontSize="15" fontFamily="system-ui, sans-serif">{t("演示")} · {steps[frame.step]}</text>
  </svg>;
}
