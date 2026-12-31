// 设置里的「手机登录」：显示二维码，App 扫了、点了登录就登好，不用填地址和密码。多用户在「账号」，单机在「通用设置」。
import { useEffect, useState } from "react";
import type { AppLoginQr } from "../../../shared/accounts.ts";
import { t } from "../../../shared/i18n.ts";
import { accountApi, hasAccount } from "../account.ts";
import { openSettingsSection, useAppSelect } from "../store.ts";
import { errText } from "./ChannelBinding.tsx";
import { Qr } from "./ChannelConnect.tsx";
import { HobAddressHint, hobAddressLabel } from "./ComputersSettings.tsx";
import { DialogShell } from "./DialogShell.tsx";
import { Select } from "./Select.tsx";
import { Group } from "./SettingsParts.tsx";

/** 码到期前这么久换新的，正在手机上看的那张还来得及用 */
const RENEW_BEFORE = 60_000;
/** 网页就开在手机上：扫不了自己的屏幕，直接打开 App */
const ON_IPHONE = typeof navigator !== "undefined" && /iPhone|iPod/.test(navigator.userAgent);

function Code({ onClose }: { onClose: () => void }) {
  const me = useAppSelect((s) => s.me);
  const [qr, setQr] = useState<AppLoginQr | null>(null);
  const [address, setAddress] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let left = false, timer: ReturnType<typeof setTimeout> | undefined;
    setError(null);
    accountApi.appQr(address).then((next) => {
      if (left) return;
      setQr(next);
      timer = setTimeout(() => setRound((n) => n + 1), Math.max(1000, Date.parse(next.expiresAt) - Date.now() - RENEW_BEFORE));
    }, (caught) => { if (!left) { setQr(null); setError(errText(caught)); } });
    return () => { left = true; clearTimeout(timer); };
  }, [address, round]);
  const addresses = qr?.addresses ?? [], current = addresses.find((item) => item.url === qr?.address);
  return (
    <DialogShell label={t("手机登录")} title={t("手机登录")} onClose={onClose} onSubmit={(event) => { event.preventDefault(); onClose(); }}
      actions={<button type="submit" className="hob-btn hob-btn-primary">{t("完成")}</button>}>
      {error ? <div className="err" role="alert">{error} <button type="button" className="link" onClick={() => setRound(round + 1)}>{t("重新获取")}</button></div>
        : <div className="ps-qr">{qr && ON_IPHONE ? <a className="hob-btn" href={qr.url}>{t("在 App 中登录")}</a> : qr ? <Qr svg={qr.qrSvg} label={t("登录二维码")} /> : <div className="ch-qr-frame loading" />}</div>}
      {ON_IPHONE ? null : <p className="note">{t("在 Hob App 的登录页点「扫码登录」，扫描后在手机上确认。二维码仅可使用一次，请勿发给他人。")}</p>}
      {addresses.length > 1 ? (
        <div className="gcreate-field cp-addr">
          <span>{t("Hob 的地址")}</span>
          <Select value={current?.url ?? ""} aria-label={t("Hob 的地址")} onChange={setAddress} options={addresses.map((item) => ({ value: item.url, label: hobAddressLabel(item) }))} />
        </div>
      ) : null}
      <HobAddressHint phone address={current} multiUser={hasAccount(me)} onOpenRemoteAccess={() => { onClose(); openSettingsSection("remote-access"); }} />
    </DialogShell>
  );
}

export function PhoneSignIn({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Group>
      <div className="lbl">{t("手机登录")}</div>
      <div className="ctl"><span className="note">{t("用 Hob App 扫描二维码登录，无需填写地址和密码。")}</span><span className="sp" /><button type="button" className="hob-btn" onClick={() => setOpen(true)}>{t("显示二维码")}</button></div>
      {open ? <Code onClose={() => { setOpen(false); onClose?.(); }} /> : null}
    </Group>
  );
}
