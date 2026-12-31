// 扫码登录：已经登录的电脑上显示二维码，App 扫了、点了登录，拿码里的 code 去 /api/auth/app/token 换令牌。
import { createHash } from "node:crypto";
import type { AppLoginQr } from "../../../shared/accounts.ts";
import { qrSvg } from "../channels/qr.ts";

/** 够在手机上看清是哪台服务器再点登录；网页提前换新的 */
export const QR_CODE_MS = 3 * 60_000;
/** 码是电脑给的，App 那边没有 verifier：换令牌时交上来的是空的 */
export const NO_VERIFIER = createHash("sha256").update("").digest("base64url");

export function appLoginQr(server: string, code: string): AppLoginQr {
  const url = `hob://login?${new URLSearchParams({ server, code })}`;
  return { url, qrSvg: qrSvg(url), expiresAt: new Date(Date.now() + QR_CODE_MS).toISOString() };
}
