# Self-hosting Hob

[中文](self-hosting.zh-CN.md)

How to install Hob is in the [README](../README.md#quick-start). This page covers running it for the long term. For several people on one server, use [deploy/server](../deploy/server).

Hob is a single Node process, and all of its data lives in `HOB_HOME` (`~/.hob` by default).

## Docker

The image is `ghcr.io/hob-bot/hob` (amd64 and arm64) and data lives in the `hob-data` volume; in a source checkout, add `--build` to build the image locally. The port is bound to localhost; for direct LAN access change it to `"30148:30148"` in `compose.yaml`. Jobs and local-command plugin servers run inside the container, which includes git, curl, python3, ripgrep, fd, node, npx and uv (`uvx`), so the keyless WebRouter web search works out of the box. Additional tools you install land in `/data/local/bin`, which is on `PATH` and kept in the volume. To let jobs work on projects on the host, create `workspace/` (the container runs as uid 1000) and uncomment the `./workspace:/workspace` mount.

## Keep it running

Keep Hob running with any process manager, for example `pm2 start hob --name hob` (from a source checkout: `npm run build`, then `pm2 start deploy/pm2.config.cjs`), or use the Linux `systemd --user` unit template at [deploy/hob.service](../deploy/hob.service). Put a reverse proxy with TLS in front; push notifications and adding to the home screen both need HTTPS. Allow WebSocket upgrades on `/api/events/ws` (and `/api/desktop/vnc` if cloud desktop is enabled); if `/api/events/ws` is not upgraded, live events automatically fall back to SSE.

## Where apps are served

Apps are programs the assistant keeps running, and some of them have web pages. By default they are served on a second port (Hob's port + 1), so page scripts in an app can't act as you in Hob. Choose the mode in `HOB_HOME/system/config.json` (the `HOB_APPS_*` environment variables win over the file) and restart Hob. **Settings → Apps** shows the current mode, the address and whether the browser can reach it. With Docker, publish the app port too: `compose.yaml` already maps `127.0.0.1:30149:30149`.

- **Separate port** (default): `"apps": { "port": 30149 }`. Allow that port through your firewall when you connect from other machines.
- **Another domain, same port**: `"apps": { "port": false, "url": "https://apps.example.com" }`. Add a DNS record pointing at Hob and let the reverse proxy send that domain to Hob's port with the Host header kept; apps are served under `/<app id>/`.
- **Subdomain per app**: `"apps": { "port": false, "url": "https://{app}.apps.example.com" }`. Needs wildcard DNS (`*.apps.example.com`) and a wildcard certificate, which can only be issued with DNS validation (Caddy needs a build with a DNS module, or let Cloudflare manage certificates). Cloudflare's free certificate covers only `*.example.com`, not `*.apps.example.com`, so `https://{app}-apps.example.com` works too. Keep the Host header: Hob picks the app from it.
- **Same origin**: `"apps": { "sameOrigin": true }`. Nothing else to set up, but app pages share Hob's origin, so a script in an app page can use Hob as you. Only for apps you alone use that don't show content from elsewhere.
- Upgrading from an older compose file: without the `30149` mapping, apps open on an address the browser can't reach. The app card and Settings → Apps say so; add the line.

## Cloud desktop

When Hob runs directly on a computer (npm or source), it uses the Chrome, Edge or Chromium already installed there, with nothing else to deploy. Assistants can work with websites, and you can watch and take over in Hob. The browser runs in the background and keeps its data in `desktop/` under the data directory, separate from your everyday browser. Turn it off or pick another browser in Settings → Cloud desktop, or set `HOB_LOCAL_BROWSER=off`.

Deploy the full cloud desktop to install software, use a terminal and desktop apps, or keep the browser isolated from the computer. Hob in Docker and multi-user servers use this one too. Run `docker compose --profile desktop up -d` to start Hob and the desktop together, with the token already set up. For a separate deployment, reverse-proxy settings and resource usage, see the [desktop guide](../desktop/README.md).

## Backups and upgrades

Scheduled backups are off by default; under **Settings → Storage & backup**, fill in a destination—a local directory (or mounted NAS), SFTP/SSH, S3-compatible storage, or WebDAV (including Nextcloud/NAS with self-signed HTTPS certificate pinning)—and a passphrase (keep the recovery kit and passphrase somewhere safe) before turning on daily encrypted backups, and choose which data categories to include. You can also restore selectively from the UI (staged and applied on restart after a pre-restore snapshot) or offline via CLI when Hob is stopped:

```bash
hob restore <backup-file-or-url> [--only conversations,knowledge,avatars,skills,apps,settings]
# Authenticated WebDAV URL (reads HOB_WEBDAV_PASSWORD or prompts) and optional pinned self-signed cert:
HOB_WEBDAV_PASSWORD='...' hob restore https://alice@cloud.example.com/dav/hob-backup.tar.gz.enc --cert-fingerprint <sha256>
```

Upgrading from a version before 1.5 migrates the data directory automatically and keeps a full backup; see the [1.5.0 release notes](https://github.com/hob-bot/hob-bot/releases/tag/v1.5.0) for details and rollback. With Docker, roll back with `docker compose run --rm hob node bin/hob.mjs layout --restore` after stopping Hob.

## Command-line tools

Run `hob status` in a terminal or over SSH to inspect assistants, active jobs, pending approvals and apps (supports `-a <assistant>`, `--json`, `--format waybar`, `--watch`, and `--notify` via `notify-send` on Linux), `hob ask` to stream replies (with stdin pipe support), `hob approve` to answer pending approvals, `hob apps` to manage apps and logs, `hob doctor` to check the environment and permissions, and `hob completion bash|zsh|fish` to generate Tab completion scripts.

## Claude subscription

For npm or source installs, install Claude Code, run `claude auth login`, then enable Claude subscription under **Settings → Providers**. Usage counts against your subscription quota. Hob does not read or store Claude credentials and never reads or writes Claude Code's session files directly. Claude Code writes those files under `~/.claude/projects/`; it can resume a session within the same process, while Hob replays its own history through the SDK after a restart or history rewrite. Historical images become text placeholders, which can use more tokens. Docker images don't support this.

## Serve Hob under a reverse proxy subpath

The same build works at `/` or under a prefix. For `https://console.example/hob/`, add `map $http_upgrade $hob_connection { default upgrade; '' ''; }` to the Nginx `http` block and these locations to the HTTPS `server` block for that host.

```nginx
location = /hob { return 308 /hob/$is_args$args; }
location ^~ /hob/ {
    proxy_pass http://127.0.0.1:30148/;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Prefix /hob;
    proxy_set_header Origin $http_origin;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $hob_connection;
    proxy_buffering off;
}
```

- The 308 adds the trailing slash and keeps the query. The browser retains the `#` route. The final `/` on `proxy_pass` strips the prefix exactly once, so `/hob/api/events` reaches `/api/events`.
- Preserve the public Host including any non-default port. Have the trusted proxy overwrite the forwarded headers above. Omit the prefix header at `/`. Use only `[A-Za-z0-9._~/-]` in the prefix and avoid `..`, `//`, `%` and non-ASCII characters. If you set `HOB_WEBHOOK_BASE_URL`, include the prefix, as in `https://console.example/hob`.
- Allow WebSocket upgrades and preserve Origin for `api/events/ws` and `api/desktop/vnc`. Disable buffering for SSE at `api/events`. PWA and push require HTTPS. Only share an origin with trusted sites. Paths do not isolate tenants' cookies or browser storage.

## Configuration

Startup options are environment variables (`host`, `port` and an initial `password` can also go in `HOB_HOME/system/config.json`; for host and port the environment variables win). Everything else is set in the UI and takes effect immediately.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOB_HOME` | `~/.hob` | Data directory |
| `HOB_PORT` | `30148` | HTTP port |
| `HOB_HOST` | `127.0.0.1` | Listen address |
| `HOB_PASSWORD` | — | Sign-in password, needed only on the first start |
| `HOB_APPS_PORT` | `HOB_PORT + 1` (`30149`) | Separate HTTP port for apps; set to `off` to disable |
| `HOB_APPS_URL` | — | External URL for apps (e.g. `https://apps.example.com` or `https://{app}.apps.example.com`) |
| `HOB_APPS_SAME_ORIGIN` | `false` | Set to `1` or `true` to serve apps under `/apps/<id>/` on Hob's own origin |
| `HOB_DESKTOP_URL`, `HOB_DESKTOP_TOKEN` or `HOB_DESKTOP_TOKEN_FILE` | — | Cloud desktop set by the deployment; with both a URL and a token it overrides the UI setting |
| `HOB_LOCAL_BROWSER` | — | Set to `off` to never use the local browser when no cloud desktop is deployed |
| `HOB_KIOKU_URL`, `HOB_KIOKU_API_KEY` or `HOB_KIOKU_API_KEY_FILE` | — | Kioku memory service set by the deployment (e.g. `http://127.0.0.1:18920` or `https://kioku.example.com`); with both a URL and a key it overrides the UI setting and makes it read-only |
| `HOB_LOCAL_PI_DIR`, `HOB_LOCAL_KIOKU_CONFIG_DIR`, `HOB_LOCAL_LORE_HOME` | `~/.pi/agent`, `~/.config/kioku`, `~/.lore` | Directories read when you import from this machine in settings |
| `HOB_BACKUP_DIR`, `HOB_BACKUP_PASSWORD` | — | Optional local backup directory and encryption passphrase; overrides the UI setting and makes it read-only |

`HOB_HOME` is grouped by ownership: `system/` (config, keys, engine, memory), `assistants/<id>/` (each assistant's conversation, schedules, jobs and files), `cache/` (regenerable) and `archive/`. Hob uses only this directory: existing pi, Kioku or Lore configuration on the machine is never read automatically, only when you import it in settings (or explicitly configure deployment variables).
