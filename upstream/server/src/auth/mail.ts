// 账号邮件：验证邮箱、重设密码。没配 HOB_SMTP_URL 就没有它，注册不验证邮箱，重设链接由管理员转交。
import { existsSync } from "node:fs";
import nodemailer from "nodemailer";
import { currentLocale, t } from "../../../shared/i18n.ts";

export interface Mailer {
  send: (to: string, subject: string, text: string) => Promise<void>;
  verifyEmail: (to: string, url: string) => Promise<void>;
  resetPassword: (to: string, url: string) => Promise<void>;
}

const escape = (text: string) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
const ICON = "hob-icon";

/** 邮件的样子：邮箱多半不认外部样式和 flex，所以用表格加行内样式；深色靠 <style>，不认的邮箱照浅色显示。 */
export function mailHtml(title: string, paragraphs: string[], { button, foot, icon }: { button?: { label: string; url: string }; foot?: string; icon?: boolean } = {}): string {
  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',Roboto,Helvetica,Arial,sans-serif";
  const body = (text: string) => escape(text).replace(/https?:\/\/[^\s，。；）]+/g, (url) => `<a class="ink" href="${url}" style="color:#1c1c1e;word-break:break-all">${url}</a>`).replace(/\n/g, "<br>");
  return `<!doctype html>
<html lang="${currentLocale()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escape(title)}</title>
<style>@media (prefers-color-scheme:dark){.page{background:#111113!important}.card{background:#1c1c1e!important}.ink{color:#f2f2f4!important}.soft{color:#a0a0a6!important}.go{background:#f2f2f4!important}.go a{color:#1c1c1e!important}}</style></head>
<body class="page" style="margin:0;padding:0;background:#f3f3f4">
<table role="presentation" class="page" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f3f4"><tr><td align="center" style="padding:40px 16px">
<table role="presentation" class="card" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:20px"><tr><td style="padding:36px 32px;${font}">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>${icon ? `<td style="padding-right:10px"><img src="cid:${ICON}" width="32" height="32" alt="" style="display:block;border-radius:8px"></td>` : ""}<td class="ink" style="${font};font-size:17px;font-weight:600;color:#1c1c1e">Hob</td></tr></table>
<h1 class="ink" style="margin:28px 0 12px;font-size:22px;line-height:1.35;font-weight:600;color:#1c1c1e">${escape(title)}</h1>
${paragraphs.map((text) => `<p class="soft" style="margin:0 0 12px;font-size:15px;line-height:1.65;color:#5c5c61">${body(text)}</p>`).join("\n")}
${button ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 0"><tr><td class="go" style="background:#1c1c1e;border-radius:12px"><a href="${escape(button.url)}" style="display:inline-block;padding:13px 28px;${font};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none">${escape(button.label)}</a></td></tr></table>` : ""}
${foot ? `<p class="soft" style="margin:28px 0 0;font-size:13px;line-height:1.6;color:#8a8a90">${escape(foot)}</p>` : ""}
</td></tr></table></td></tr></table></body></html>`;
}

/** smtpUrl 例：smtps://user:pass@smtp.example.com；from 例：Hob <no-reply@example.com>；icon 是图标文件，随信带上：自己部署的地址外面未必打得开。 */
export function smtpMailer(smtpUrl: string, from: string, icon?: string): Mailer {
  const transport = nodemailer.createTransport(smtpUrl);
  const attachments = icon && existsSync(icon) ? [{ filename: "hob.png", path: icon, cid: ICON, contentDisposition: "inline" as const }] : [];
  const post = async (to: string, subject: string, text: string, html: string) => { await transport.sendMail({ from, to, subject, text, html, attachments }); };
  const action = (to: string, subject: string, text: string, label: string, url: string, foot: string) =>
    post(to, subject, `${label}\n${url}\n\n${foot}`, mailHtml(subject, [text], { button: { label, url }, foot, icon: attachments.length > 0 }));
  return {
    send: (to, subject, text) => post(to, subject, text, mailHtml(subject, text.trim().split(/\n{2,}/), { icon: attachments.length > 0 })),
    verifyEmail: (to, url) => action(to, t("验证 Hob 邮箱"), t("请点击按钮完成邮箱验证，一小时内有效。"), t("验证邮箱"), url, t("如非本人注册，请忽略此邮件。")),
    resetPassword: (to, url) => action(to, t("重设 Hob 密码"), t("请点击按钮设置新密码，一小时内有效。"), t("设置新密码"), url, t("如非本人申请，请忽略此邮件，密码不会变更。")),
  };
}
