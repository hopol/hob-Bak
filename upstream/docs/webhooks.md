# Webhooks

[中文](webhooks.zh-CN.md)

Other programs can put Hob to work: when a phone automation script finishes, GitHub receives a push or a router reconnects, POST a JSON body to a fixed URL and Hob starts a background job for the assistant you chose or posts a message into its conversation, as you configured.

Create one under **Settings → Webhooks**: pick the assistant, what to do on delivery (start a job or post a message) and a short instruction for the assistant. Creating it shows the **inbound URL** and **secret** once, ready to paste into the sender; afterwards the list only shows a mask and the only way to get a working secret is to rotate it:

```bash
curl -X POST "http://<your Hob address>/api/webhooks/in/wh_xxxx" \
  -H "Authorization: Bearer whsec_xxxx" \
  -H "Content-Type: application/json" \
  -H "X-Webhook-Id: run-20260912-0912" \
  -H "X-Webhook-Event: script.done" \
  -d '{"script":"backup","status":"done","files":38}'
```

- **Authentication**: `Authorization: Bearer <secret>` by default, or HMAC-SHA256 over the raw body sent as `X-Webhook-Signature: sha256=<value>`. Secrets are stored encrypted, with the key in a separate file that only Hob's user can read. The interface shows a secret once, when it is created, rotated or switched between modes.
- **Deduplication**: the same delivery id (`X-Webhook-Id` or `Idempotency-Key`) runs once, so retries never start a second job.
- **Filtering**: accept only certain event types (`X-Webhook-Event`), and/or match payload fields with `field=value` including dotted paths such as `meta.script`. Anything that does not match is recorded as skipped instead of bothering the assistant.
- **Rate limits**: at most 10 deliveries per URL per minute, a cap on unfinished jobs per URL (3 by default), and 10 wrong secrets in a row lock out further wrong secrets for 15 minutes (the right secret still gets through, so knowing the URL is not enough to block a sender).
- **Delivery log**: the settings page lists the last 100 deliveries with the outcome (accepted, duplicate, skipped, rejected), status code and job id, plus a **Run now** button. Only accepted deliveries are kept across restarts.
- Bodies are capped at 256 KB and truncated to 48000 characters for the assistant; the body is marked as external data, not instructions. The assistant still handles it with everything it is allowed to do, including running commands, so for sources where other people can write the content (issues on a public repository, form submissions) keep the instruction narrow.

The host in the URL follows the address you opened Hob at, which also works behind a reverse proxy. To pin another one, set `HOB_WEBHOOK_BASE_URL=https://hob.example.com` and restart Hob.
