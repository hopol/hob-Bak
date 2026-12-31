import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { simpleParser, type ParsedMail } from "mailparser";
import { SMTPServer } from "smtp-server";
import { expect, it } from "vitest";
import { smtpMailer } from "../src/auth/mail.ts";

it("验证邮件：按钮指向链接，长链接不露在外面；纯文字版也有链接，图标随信带上", async () => {
  const mails: ParsedMail[] = [];
  const server = new SMTPServer({ authOptional: true, disabledCommands: ["STARTTLS"], onData: (stream, _session, done) => { simpleParser(stream).then((mail) => { mails.push(mail); done(); }, done); } });
  server.listen(0, "127.0.0.1");
  await once(server.server, "listening");
  try {
    const mailer = smtpMailer(`smtp://127.0.0.1:${(server.server.address() as AddressInfo).port}`, "Hob <no-reply@example.com>", "web/public/icons/icon-192.png");
    const url = "https://hob.example.com/api/auth/verify-email?token=abc.def&callbackURL=%2F";
    await mailer.verifyEmail("lin@example.com", url);
    await mailer.send("lin@example.com", "审核结果", "第一段 <b>\n第二行\n\n查看：https://example.com/a?x=1&y=2。");
    const [verify, plain] = mails, html = verify!.html as string;
    expect(verify!.text).toContain(url);
    expect(html).toContain(`href="${url.replace("&", "&#38;")}"`);
    expect(html.replace(/<[^>]+>/g, "")).not.toContain("token=");
    expect(verify!.attachments).toMatchObject([{ cid: "hob-icon", related: true }]);
    expect(plain!.html).toContain("第一段 &#60;b&#62;<br>第二行");
    expect(plain!.html).toContain('href="https://example.com/a?x=1&#38;y=2"');
  } finally { server.close(); }
});
