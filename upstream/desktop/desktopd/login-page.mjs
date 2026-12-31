// 在网页的隔离环境里跑，网页自己的脚本看不到。只读：记下提交时的账号密码，回答登录框还在不在；不改网页，也不拦任何操作。
// 由 logins.mjs 取出来注入，`report` 是它给的回报函数。
(() => {
  if (globalThis.hobLogin) return;
  // 几种语言的叫法参考了 duckduckgo-autofill（Apache-2.0）的词表
  const PASS = /pass(?:word|wd|code|phrase)?|\bpwd|\bpsw|kennwort|wachtwoord|mot de passe|contrase|clave|lösenord|has[łl]o|парол|パスワード|비밀번호|密码|密碼|口令/i;
  const WHO = /user|login|log.?on|account|acct|member|identi|passport|e-?mail|apple.?id|\buid|pseudo|usuari|cuenta|correo|utente|nutzer|anmelde|gebruiker|użytkownik|пользовател|логин|почт|ユーザー|アカウント|メール|아이디|이메일|用户|用戶|账号|帐号|帳號|账户|帳戶|会员|會員|邮箱|郵箱/i;
  const PHONE = /phone|mobile|\btel|téléphone|телефон|電話|휴대|手机|手機|电话/i;
  const NAME = /(?:first|last|middle|full|given|fore|family|sur|real|nick|card|company|display|traits\.name).?\.?(?:name|first|last)|cognome|vorname|nachname|姓名|姓氏|名字|昵称/i;
  const CODE = /otp|one.?time|\b2fa\b|\bmfa|captcha|verif|(?:security|auth|sms|access|confirm(?:ation)?).?code|验证码|驗證碼|校验码|动态|認証コード|인증번호/i;
  const NOT_ID = /search|captcha|coupon|country|\bcode\b|query|postal|zip|验证码|搜索/i;
  const NOT_PASS = /cvc|cvv|csc|card|\bcc-|ssn|\btin\d|otp|\b2fa\b|\bmfa|one.?time|captcha/i;
  const LOGIN = /登录|登入|登陆|登錄|继续|繼續|下一步|确定|确认|提交|进入|sign ?in|log ?in|log ?on|continue|next|submit|enter|ログイン|次へ|로그인|다음|anmelden|einloggen|weiter|connexion|connecter|suivant|continuer|iniciar|acceder|entrar|siguiente|continuar|accedi|avanti|inloggen|volgende|logga in|nästa|zaloguj|dalej|войти|далее|продолжить/i;
  const AWAY = /忘记|忘記|找回|注册|註冊|显示|顯示|隐藏|取消|返回|关闭|切换|其他方式|短信|扫码|帮助|forg[oe]t|reset|sign ?up|regist|show|hide|cancel|\bback\b|close|another|other|help|vergessen|oubli|olvid|dimenticat|vergeten|glömt|zapomnia|забыл|忘れ|잊/i;
  const FAILED = /(?:log ?in|sign ?in|authentication|登录|登陆|登入)\s*(?:has |was )?(?:fail|unsuccess|error|denied|失败|不成功|出错)|(?:invalid|incorrect|wrong|bad)\s+(?:user ?name|e-?mail|login|password|credential|account)|(?:密码|账号|帐号|用户名)[^。]{0,8}(?:错误|不正确|有误|不存在|不匹配)/i;
  const secrets = new WeakSet(); // 见过的密码框：点「显示密码」以后它变成普通文字框，还是同一个
  let typed; // 最近一次在密码框里输入时的样子：有的网站点登录时先把框清空

  const attrs = (el) => [el.name, el.id, el.placeholder, el.getAttribute("aria-label"), el.autocomplete].join(" ");
  const label = (el) => [attrs(el), ...[...(el.labels ?? [])].map((one) => one.textContent)].join(" ");
  /** 连打开的 shadow DOM 里的一起找 */
  const inputs = (root = document, out = []) => {
    for (const el of root.querySelectorAll("*")) { if (el.localName === "input") out.push(el); if (el.shadowRoot) inputs(el.shadowRoot, out); }
    return out;
  };
  const visible = (el) => {
    if (!el.isConnected || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest("[aria-hidden=true]")) return false;
    const { width, height } = el.getBoundingClientRect();
    return width > 4 && height > 4;
  };
  const single = (el) => el.maxLength === 1;
  const own = (el) => `${el.name} ${el.id}`;
  const isSecret = (el) => {
    if (el.autocomplete === "one-time-code" || (el.maxLength > 0 && el.maxLength < 4) || NOT_PASS.test(`${own(el)} ${el.autocomplete}`)) return false;
    if (el.type === "password" || secrets.has(el)) return secrets.add(el), true;
    // 有的网站不用密码框：盖上圆点的普通文字框，或者干脆明文
    return el.type === "text" && (!["none", ""].includes(getComputedStyle(el).webkitTextSecurity ?? "none") || (/(?:current|new)-password/.test(el.autocomplete) && PASS.test(own(el))) || /^(?:.*[-_.])?(?:pass(?:word|wd)?|pwd)$/i.test(el.name));
  };
  const isCode = (el) => !isSecret(el) && (el.autocomplete === "one-time-code" || single(el) || CODE.test(label(el)));
  /** 有多像账号框 */
  const rank = (el) => {
    if (/username/.test(el.autocomplete)) return 5;
    if (NAME.test(own(el))) return 0;
    if (PHONE.test(own(el)) && !/mail|user|login/i.test(own(el))) return 2;
    if (WHO.test(own(el)) || el.type === "email" || el.autocomplete === "email") return 4;
    if (el.type === "search" || NOT_ID.test(attrs(el))) return -1;
    return WHO.test(label(el)) ? 3 : NAME.test(label(el)) ? 0 : PHONE.test(label(el)) || el.type === "tel" ? 2 : 1;
  };
  const isText = (el) => ["text", "email", "tel", "number", "url", "search", ""].includes(el.type) && !isSecret(el) && !isCode(el) && rank(el) >= 0;
  /** 最像的那个；一样像的取最靠后的，也就是离密码框最近的 */
  const best = (list, least = 0) => list.reduce((top, el) => rank(el) >= Math.max(least, top ? rank(top) : -1) ? el : top, undefined);
  const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  /** 密码框对应的用户名：同一个表单里标明的，其次离它最近的；分两页登录时，密码那一页常把账号放在看不见的框里 */
  const usernameFor = (secret, all) => {
    const filled = all.filter((el) => el.value.trim() && el.value.length < 200), text = filled.filter((el) => isText(el) && visible(el));
    const same = (el) => el.form === secret.form && el.getRootNode() === secret.getRootNode();
    const hidden = filled.filter((el) => !isSecret(el) && !visible(el) && (/username/.test(el.autocomplete) || el.type === "email" || (same(el) && /^(?:user(?:name)?|login|email|account|identifier|loginfmt)$/i.test(el.name))));
    const ahead = text.filter((el) => before(el, secret) || el.getRootNode() !== secret.getRootNode()), near = ahead.filter(same);
    return (best(near, 2) ?? hidden[0] ?? best(ahead, 2) ?? best(text.filter(same), 3) ?? best(near) ?? best(ahead))?.value.trim() ?? "";
  };

  const read = (from) => {
    const all = inputs(), filled = all.filter((el) => isSecret(el) && el.value && visible(el));
    if (!filled.length) return;
    const main = filled.includes(from) ? from : filled.find((el) => from?.form && el.form === from.form) ?? filled.at(-1);
    // 密保问题的答案也常用密码框
    const both = filled.filter((el) => el.form === main.form), named = both.filter((el) => PASS.test(label(el))), group = both.length > 2 && named.length ? named : both, values = group.map((el) => el.value);
    const fresh = group.filter((el) => /new-password/.test(el.autocomplete));
    const out = { username: usernameFor(group[0], all), password: (group.includes(main) ? main : group[0]).value };
    // 改密码：旧的在前，新的填一到两遍；注册：填两遍一样的
    if (group.length > 1) {
      out.password = fresh.at(-1)?.value ?? values.at(-1);
      if (values[0] !== out.password) out.old = values[0];
    }
    return out;
  };

  const send = (data) => { try { report(JSON.stringify({ url: location.href, ...data })); } catch { /* 网页正在关 */ } };
  const submitted = (from) => {
    const now = read(from), login = now ?? (typed && Date.now() - typed.at < 5000 && !inputs().some((el) => isSecret(el) && visible(el) && el.value) ? typed : undefined);
    if (login) return send({ type: "submit", username: login.username, password: login.password, old: login.old, fields: inputs().filter((el) => isSecret(el) && visible(el)).length });
    // 分两页登录的第一页：先记下账号
    const all = inputs();
    if (all.some((el) => isSecret(el) && visible(el))) return;
    const id = best(all.filter((el) => isText(el) && el.value.trim() && visible(el)), 2);
    if (id) send({ type: "username", username: id.value.trim() });
  };

  const guard = (work) => (event) => { try { work(event, event.composedPath()); } catch { /* 网页怎么样都不受影响 */ } };
  const on = (name, work) => addEventListener(name, guard(work), { capture: true, passive: true });
  on("input", (_, [el]) => { if (el?.localName === "input" && isSecret(el)) { const now = read(el); if (now) typed = { ...now, at: Date.now() }; } });
  on("submit", (event) => submitted(event.submitter ?? event.target?.elements?.[0]));
  on("keydown", (event, [el]) => { if (event.key === "Enter" && el?.localName === "input") submitted(el); });
  const MAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, mails = (text) => [...new Set(text?.match(MAIL) ?? [])];
  on("click", (_, path) => {
    // 别的网站请这里来登录的，记下用的是哪个账号：点的那一项上写着的，没写就看整页是不是只有一个
    const picked = globalThis.hobLogin.ask && path.slice(0, 8).filter((el) => el instanceof Element && !el.matches("html, body") && el.textContent.length < 2000).map((el) => mails([el.innerText, el.getAttribute("aria-label")].join(" "))).find((list) => list.length);
    if (globalThis.hobLogin.ask) { const all = picked ?? mails(document.body.innerText.slice(0, 20_000)); send({ type: "pick", username: all.length === 1 ? all[0] : undefined }); }
    const at = path.slice(0, 6).find((el) => el instanceof Element && (el.matches("button, input[type=submit], input[type=button], input[type=image], a, [role=button], [role=link]"))) ?? path[0];
    if (!(at instanceof Element) || at.matches("input:not([type=submit]):not([type=button]):not([type=image]), html, body")) return;
    const text = [at.textContent, at.value, at.getAttribute("aria-label"), at.title].filter(Boolean).join(" ").trim().slice(0, 60);
    const button = at.matches("button, input, [role=button]"), submit = at.type === "submit" && at.form && [...at.form.elements].some((el) => el.localName === "input" && isSecret(el));
    if (submit || (!AWAY.test(text) && (button || LOGIN.test(text)))) submitted(at);
    // 密码框还在就点「忘记密码」之类走开的，后面密码框没了也不算登录成功
    else if ((AWAY.test(text) || at.matches("a[href]")) && inputs().some((el) => isSecret(el) && visible(el))) send({ type: "leave" });
  });

  globalThis.hobLogin = {
    state() {
      const all = inputs().filter(visible), secret = all.filter(isSecret).length;
      return {
        secret, code: !secret && (all.some((el) => isCode(el) && !/captcha/i.test(attrs(el)))),
        id: !secret && all.some((el) => isText(el) && rank(el) > 1),
        // 有的网页一直在加载广告、统计，等不到加载完
        failed: !secret && [...document.querySelectorAll("title, h1, h2, h3, [role=alert], .alert, .error")].slice(0, 40).some((el) => el.textContent.length < 300 && FAILED.test(el.textContent)),
        ready: document.readyState === "complete" || (document.readyState === "interactive" && performance.now() > 4000), status: performance.getEntriesByType("navigation")[0]?.responseStatus ?? 0, path: location.host + location.pathname,
      };
    },
  };
})();
