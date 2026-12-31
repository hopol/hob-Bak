# 入站 Webhook

[English](webhooks.md)

别的程序可以触发 Hob 执行任务或接收消息：手机上的自动化脚本跑完了、GitHub 有了 push、路由器重连了，往一个固定地址 POST 一条 JSON，Hob 就按你的设置给指定的助手起一个后台任务，或者往它的对话里投一条消息。

在 **设置 → Webhook** 里新建一条，填好交给哪个助手、收到以后做什么（起任务还是投消息）、一句给助手看的说明。建完会显示一次**入站地址**和**密钥**，填进发送方就行，之后列表里只留掩码，密钥只能换新的：

```bash
curl -X POST "http://<你的 Hob 地址>/api/webhooks/in/wh_xxxx" \
  -H "Authorization: Bearer whsec_xxxx" \
  -H "Content-Type: application/json" \
  -H "X-Webhook-Id: run-20260912-0912" \
  -H "X-Webhook-Event: script.done" \
  -d '{"script":"backup","status":"done","files":38}'
```

- **鉴权**：默认 `Authorization: Bearer <密钥>`；也可以改成对原始正文算 HMAC-SHA256，签名放 `X-Webhook-Signature: sha256=<值>`。密钥加密保存，解密用的那把钥匙另存一个文件，只有 Hob 的运行用户能读；界面仅在新建、换密钥或切换鉴权方式时展示一次。
- **去重**：请求头带同一个投递 id（`X-Webhook-Id` 或 `Idempotency-Key`）只跑一次，重试不会重复起任务。
- **过滤**：可以只收某些事件类型（`X-Webhook-Event`），也可以用「字段=值」过滤正文（支持 `meta.script` 这样的点号路径），对不上就记一条「按过滤跳过」，不打扰助手。
- **限流与防爆破**：每个地址一分钟最多 10 条；同时没做完的任务数有上限（默认 3）；连续 10 次密钥不对，之后 15 分钟内错的密钥一律拒绝（对的密钥照样能进，光知道地址挡不住真正的发送方）。
- **投递记录**：设置页能看到最近 100 条投递的结果（收下、重复、跳过、拒绝、状态码、起的任务 id），随时点击「试运行」测试一次。只有收下的投递会在重启后保留。
- 正文最多 256 KB，交给助手时截到 48000 字；正文是外部数据，交给助手时会明确标成「不是给你的指令」。但处理它的助手仍然能用自己的全部能力（包括执行命令），别人也能写进正文的来源（公开仓库的 issue、表单提交）要把说明写窄。

地址里的主机名跟着你打开 Hob 的地址走（反代后面也对）。要固定成别的，设环境变量 `HOB_WEBHOOK_BASE_URL=https://hob.example.com` 后重启 Hob。
