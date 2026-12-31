# 自行部署 Hob

[English](self-hosting.md)

安装方法见 [README](../README.zh-CN.md#快速开始)，这里讲长期运行要做的事。一台服务器给几个人用，看 [deploy/server](../deploy/server)。

Hob 是单个 Node 进程，数据全在 `HOB_HOME`（默认 `~/.hob`）。

## Docker

镜像是 `ghcr.io/hob-bot/hob`（amd64、arm64），数据在 `hob-data` 卷里；源码目录里加 `--build` 就用本地源码构建镜像。端口默认只绑本机，要局域网直连，把 `compose.yaml` 里的端口改成 `"30148:30148"`。任务和本地命令类的插件服务都在容器里运行，镜像内置 git、curl、python3、ripgrep、fd、node、npx 和 uv（`uvx`），免 Key 的 WebRouter 联网搜索开箱可用。在容器里额外安装的工具会落在已在 `PATH` 上、随卷保存的 `/data/local/bin`。要让任务处理宿主机上的项目，先建好 `workspace/` 目录（容器以 uid 1000 运行），再打开 `compose.yaml` 里 `./workspace:/workspace` 那行挂载。

## 长期运行

长期运行 Hob 可以使用任意进程管理器，比如 `pm2 start hob --name hob`（源码目录里先运行 `npm run build`，再执行 `pm2 start deploy/pm2.config.cjs`），或在 Linux 下使用用户级 systemd 模板 [deploy/hob.service](../deploy/hob.service)。前面加一层带 TLS 的反向代理；推送通知和添加到主屏幕都需要 HTTPS。建议在反代里为 `/api/events/ws`（以及启用云桌面时的 `/api/desktop/vnc`）开启 WebSocket 升级；未开启时实时事件会自动退回 SSE。

## 应用的地址

应用是助手替你一直挂着的程序，有的带网页。默认放在另一个端口上（Hob 端口 + 1），这样应用网页里的脚本不能以你的身份用 Hob。在 `HOB_HOME/system/config.json` 里选方式（`HOB_APPS_*` 环境变量优先于文件），改完重启 Hob。**设置 → 应用**会显示现在的方式、地址和浏览器能不能连上。用 Docker 时要把应用端口也映射出来，`compose.yaml` 里已经有 `127.0.0.1:30149:30149`。

- **独立端口**（默认）：`"apps": { "port": 30149 }`。从别的机器打开时，防火墙要放行这个端口。
- **另一个域名，同一个端口**：`"apps": { "port": false, "url": "https://apps.example.com" }`。DNS 加一条指到 Hob，反向代理把这个域名转到 Hob 的端口并保留 Host；应用在 `/<应用 id>/` 下。
- **子域名**：`"apps": { "port": false, "url": "https://{app}.apps.example.com" }`。需要泛域名 DNS（`*.apps.example.com`）和泛域名证书，泛域名只能用 DNS 验证签（Caddy 要用带 DNS 模块的版本，或者交给 Cloudflare 这类服务代管证书）。Cloudflare 的免费证书只覆盖 `*.example.com`，不覆盖 `*.apps.example.com`，所以写成 `https://{app}-apps.example.com` 也行。反向代理要保留 Host，Hob 靠它分应用。
- **同源**：`"apps": { "sameOrigin": true }`。不用再配别的东西，但应用网页和 Hob 同源，应用网页里的脚本能以你的身份用 Hob。只在应用只有你自己用、网页里不显示外来内容时这样设置。
- 从旧版 compose 升级：没映射 `30149` 时应用的地址浏览器连不上。应用卡和「设置 → 应用」会说明原因，加上那一行就好。

## 云桌面

直接在电脑上运行 Hob（npm 或源码）时，默认使用这台电脑上的 Chrome、Edge 或 Chromium，无需另外部署。助手可操作网页，画面可在 Hob 中观看和接管。浏览器在后台运行，数据保存在数据目录的 `desktop/` 中，与日常使用的浏览器互不影响。可在「设置 → 云桌面」中关闭或指定浏览器路径，也可设置 `HOB_LOCAL_BROWSER=off` 停用。

需要在桌面中安装软件、使用终端与桌面程序，或希望与本机隔离时，请部署完整云桌面。Hob 运行在 Docker 中或启用多用户时，也使用这种方式。运行 `docker compose --profile desktop up -d` 可以同时启动 Hob 和云桌面，令牌会自动配置好。单独部署、反向代理和资源占用见[云桌面说明](../desktop/README.md)。

## 备份和升级

定时备份默认关闭；在 **设置 → 存储与备份** 先填好备份目标（本地目录含挂载的 NAS、SFTP/SSH、S3 兼容存储或 WebDAV，含自签名 HTTPS 证书指纹固定）和加密口令（建议下载「恢复说明」妥善保存口令）再开启每日定时加密备份，并可按类别勾选要备份和自动清理的数据。支持在界面按类别选择恢复（先生成一份恢复前快照，暂存后重启生效），也可以在停机或迁移新机器时用命令行恢复：

```bash
hob restore <备份文件或 URL> [--only conversations,knowledge,avatars,skills,apps,settings]
# 带身份验证的 WebDAV 地址（读取 HOB_WEBDAV_PASSWORD 或交互输入）及可选的自签名证书指纹固定：
HOB_WEBDAV_PASSWORD='...' hob restore https://alice@cloud.example.com/dav/hob-backup.tar.gz.enc --cert-fingerprint <sha256>
```

从 1.5 之前的版本升级会自动迁移数据目录并留一份完整备份，细节和回退方法见 [1.5.0 发版说明](https://github.com/hob-bot/hob-bot/releases/tag/v1.5.0)；Docker 里回退用 `docker compose run --rm hob node bin/hob.mjs layout --restore`（先停掉 Hob）。

## 命令行工具

在终端或 SSH 里，可以运行 `hob status` 查看服务、助手、进行中的任务、待确认审批和应用状态（支持 `-a <助手>`、`--json`、`--format waybar`、`--watch` 与 Linux 桌面 `--notify` 提醒），用 `hob ask` 直接流式对话（支持标准输入管道），用 `hob approve` 回复待确认审批，用 `hob apps` 管理应用与日志，用 `hob doctor` 检查运行环境与权限，以及用 `hob completion bash|zsh|fish` 生成 Tab 自动补全脚本。

## Claude 订阅

npm 或源码安装时，先在本机装好 Claude Code 并执行 `claude auth login`，再到 **设置 → 服务商** 启用 Claude 订阅。用量算在你的订阅额度里；Hob 不读取、不保存 Claude 凭证，也不直接读写 Claude Code 的会话文件。会话文件仍由 Claude Code 自己写在 `~/.claude/projects/`；同一进程内可以由 Claude Code 续接，Hob 重启或历史改写后则用 SDK 重放 Hob 自己的历史，历史图片只保留文字占位，可能多花 token。Docker 镜像不支持。

## 通过反向代理部署到子路径

同一份构建可以放在根目录或子路径。以 `https://console.example/hob/` 为例，在 Nginx 的 `http` 块定义 `map $http_upgrade $hob_connection { default upgrade; '' ''; }`，在处理该域名 HTTPS 的 `server` 块中加入以下配置。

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

- 308 补上尾斜杠并保留查询参数。浏览器会保留 `#` 后的路由。`proxy_pass` 末尾的 `/` 让代理只剥一次 `/hob`，例如 `/hob/api/events` 转到 `/api/events`。
- 保留外部 Host（含非默认端口），由可信代理覆盖上述转发头。根部署去掉前缀头。前缀只用 `[A-Za-z0-9._~/-]`，不支持 `..`、`//`、`%` 或非 ASCII 字符。若固定 Webhook 地址，须带前缀，如 `HOB_WEBHOOK_BASE_URL=https://console.example/hob`。
- `api/events/ws` 和 `api/desktop/vnc` 需要 WebSocket 升级和原始 Origin，`api/events` 的 SSE 要关闭缓冲。PWA 和推送需要 HTTPS。同源路径之间没有多租户 Cookie 或浏览器存储隔离，只与可信站点共用同一源。

## 配置

启动参数用环境变量（`HOB_HOME/system/config.json` 里也可以写 `host`、`port` 和初始 `password`，host 和 port 以环境变量为准），其余设置都在界面里，改完立即生效。

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `HOB_HOME` | `~/.hob` | 数据目录 |
| `HOB_PORT` | `30148` | 端口 |
| `HOB_HOST` | `127.0.0.1` | 监听地址 |
| `HOB_PASSWORD` | — | 登录密码，只在第一次启动时需要 |
| `HOB_APPS_PORT` | `HOB_PORT + 1`（`30149`） | 应用使用的独立 HTTP 端口；设为 `off` 关闭 |
| `HOB_APPS_URL` | — | 应用的外部访问地址（如 `https://apps.example.com` 或 `https://{app}.apps.example.com`） |
| `HOB_APPS_SAME_ORIGIN` | `false` | 设为 `1` 或 `true` 时，在 Hob 同源的 `/apps/<id>/` 下提供应用 |
| `HOB_DESKTOP_URL`、`HOB_DESKTOP_TOKEN` 或 `HOB_DESKTOP_TOKEN_FILE` | — | 由部署指定云桌面，地址和令牌都有时覆盖界面里的设置 |
| `HOB_LOCAL_BROWSER` | — | 设为 `off` 时，没有部署云桌面也不使用本机浏览器 |
| `HOB_KIOKU_URL`、`HOB_KIOKU_API_KEY` 或 `HOB_KIOKU_API_KEY_FILE` | — | 由部署指定 Kioku 记忆服务（如 `http://127.0.0.1:18920` 或 `https://kioku.example.com`）；地址和密钥都有时覆盖界面设置并切为只读 |
| `HOB_LOCAL_PI_DIR`、`HOB_LOCAL_KIOKU_CONFIG_DIR`、`HOB_LOCAL_LORE_HOME` | `~/.pi/agent`、`~/.config/kioku`、`~/.lore` | 在设置里「从本机导入」时读取的目录 |
| `HOB_BACKUP_DIR`、`HOB_BACKUP_PASSWORD` | — | 可选的本地备份目录与加密口令；设置后覆盖界面配置并切为只读 |

`HOB_HOME` 按归属分成 `system/`（配置、密钥、引擎、记忆）、`assistants/<id>/`（每个助手的对话、定时、任务和文件）、`cache/`（删了能重建）和 `archive/`。Hob 只用这个目录：本机已有的 pi、Kioku、Lore 配置不会被自动读取，要用就在设置里主动导入（或通过部署环境变量显式指定）。
