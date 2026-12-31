<div align="center">

<img src="web/public/icons/icon-192.png" width="88" alt="Hob 的像素小火苗图标">

# Hob Bot

**你的 7×24 小时 AI 助手团队。**<br>
邮件、调研、网页操作与编程，全部交由 Hob 完成。

[![npm 版本](https://img.shields.io/npm/v/hob-bot?color=e8590c)](https://www.npmjs.com/package/hob-bot)
[![Docker 镜像](https://img.shields.io/badge/docker-ghcr.io%2Fhob--bot%2Fhob-2496ed)](https://github.com/hob-bot/hob-bot/pkgs/container/hob)
[![需要 Node.js 22 或更高版本](https://img.shields.io/badge/node-%E2%89%A5%2022-339933)](package.json)
[![CNB 一键体验](https://img.shields.io/badge/CNB-30s%20%E4%BD%93%E9%AA%8C-e8590c)](https://cnb.cool/hob-bot/hob)
[![Hob 社区许可证](https://img.shields.io/badge/license-Hob%20Community-blue)](LICENSE)

[官网](https://hob-bot.com/) · [Hob Cloud](https://app.hob-bot.com) · [插件](https://hob-bot.com/market/) · [快速开始](#快速开始) · [English](README.md)

</div>

![请 Hob 比较三家摄影师的报价：后台任务读取邮件，对话里给出对比表格，发送回信前先请求确认](docs/screenshots/assistant.webp)

可直接使用 [Hob Cloud](https://app.hob-bot.com)，也可免费部署至自有电脑或服务器，并使用自有模型 API Key。支持浏览器、手机、微信与 Telegram 等聊天软件，以及代码编辑器。界面提供中文和英文。

## 应用场景

| 指令示例 | 执行方式 |
| --- | --- |
| 「每天早上整理收件箱，把要回的邮件拟好草稿」 | 按计划运行，生成回复草稿，经确认后发送。 |
| 「登录电力公司的网站，下载全年账单」 | 登录网站并逐页下载，账单保存至指定目录。 |
| 「往返里斯本的机票降到 4,000 元以下时告诉我」 | 定时检查票价，仅在达到目标价格时通知。 |
| 「用这周的会议记录写一份周报」 | 依据会议记录起草周报，沿用惯用格式。 |
| 「比较这三款投影仪，哪款适合白天用」 | 检索参数与用户评价，给出结论并附来源。 |
| 「让 Claude Code 修复博客项目中未通过的测试」 | 在指定电脑上运行 Claude Code，核对结果并汇报改动。 |
| 「做一个报名页面，收集姓名和人数」 | 生成并运行页面，提供可分享的链接。 |

## 主要功能

### 自动完成网页操作

助手通过云桌面中的浏览器登录网站、浏览页面、填写表单和下载文件，操作画面实时可见，可随时接管并交还。登录网站所需的密码经批准后由 Hob 填写，对助手不可见。

![助手在浏览器里逐份下载账单，用户接管查看后再交还](docs/screenshots/desktop.webp)

### 卡片式确认与审批

需要确认或补充信息时，Hob 在对话中提供包含选项、输入框和日期的卡片，提交后任务继续执行。操作是否需要审批由规则决定，确认时可保存为规则，同类操作不再重复询问。

![对话里的提问卡询问聚餐餐厅、备注和日期，填写提交后 Hob 继续预订](docs/screenshots/cards.webp)

### 在一处查看全部工作

首页集中显示待确认事项、进行中的任务、今日安排和应用。任务执行期间可查看完整过程、补充要求或停止任务。

![首页：两项等你处理、三个进行中的任务、今天的安排和已运行的应用](docs/screenshots/home.png)

### 移动端访问

将 Hob 添加至手机主屏幕，即可接收早报和审批通知，对话与电脑端保持同步。

![手机上的 Hob：首页、早报和等待确认的回信](docs/screenshots/mobile.png)

### 接入常用聊天软件

支持微信、飞书、Telegram、Discord、Slack、WhatsApp、LINE 和 Messenger，与网页共享同一份对话、记忆、规则和任务。在手机上开始，在电脑上继续。审批与提问可直接在聊天中答复，表格和图表以图片送达，每个助手或群均可配置独立的机器人。接入流程由 Hob 以卡片引导完成。WhatsApp、LINE 和 Messenger 要求 Hob 具有公网 HTTPS 地址。

![设置里的渠道列表：微信、飞书、Telegram、Discord、Slack、WhatsApp、LINE 和 Messenger 各接入一个助手或群](docs/screenshots/channels.png)

### 每类工作，都有专属助手

可为写作、旅行、记账等工作分别设置助手。每个助手拥有独立的职责、规则、技能和定时任务，并可相互转交工作。大型项目可由多个助手组成群组，按话题与待办分工协作。

![群里的一个话题：三位助手协作推进项目，包含提问、任务卡和待办进度](docs/screenshots/chat.png)

### 调度编程助手，接入代码编辑器

Hob 双向支持 [ACP（Agent Client Protocol）](https://agentclientprotocol.com)。

**调度编程助手。** 将编程任务分派给 Mac 或 Linux 电脑上的 Claude Code、Codex、Antigravity CLI 或 pi，在指定的项目目录中执行，使用该电脑上已登录的账号，并可指定模型。执行过程在 Hob 中全程可见，可随时补充说明或停止，也可逐条审批命令。结果由 Hob 核对后汇报。各电脑按需开启。

![Claude Code 修好博客的一个问题，处理下一个时在对话里请求批准一条命令](docs/screenshots/agents.png)

**在编辑器中使用 Hob。** Zed、JetBrains、T3 Code 等支持 ACP 的程序可直接与任意助手对话。在安装编辑器的电脑上通过 npm 安装 Hob，运行一次 `hob login <你的 Hob 地址>`，再将 `hob acp` 添加为智能体。Zed 的配置写入 `settings.json`：

```json
{ "agent_servers": { "Hob": { "command": "hob", "args": ["acp"] } } }
```

### 按需创建应用

描述需求，即可生成打卡页、看板或表单等应用。Hob 负责编写、运行，并在异常退出时自动重启。应用默认仅本人可访问，可按需开放分享。

![对话里创建的打卡应用、应用页里的访问统计，以及凭访问密钥分享链接](docs/screenshots/apps.webp)

### 连接常用应用

插件市场提供 300 多个插件，覆盖 Gmail、Slack、Notion、Google Calendar、GitHub、Stripe 等服务。安装并登录后，可指定允许使用的助手，在对话中直接调用。支持添加任意 MCP 服务。[浏览全部插件](https://hob-bot.com/market/)。

![插件市场：左侧为分类列表，右侧展示沟通、效率与开发工具类插件](docs/screenshots/plugins.png)

## 更多功能

- **连接自有电脑**：通过一条命令接入 macOS、Windows 或 Linux 电脑，助手可使用其中的文件与程序，无需开放端口。
- **技能与记忆**：有效的方法可保存为技能重复使用。记忆默认存储于本机，也可接入 Kioku 或 [Lore](https://github.com/FFatTiger/lore)。
- **动态与主动跟进**：根据关注的主题生成每日动态，提供灵感建议，并主动跟进未完成的事项。各项功能均可单独关闭。
- **知识库**：集中管理文件供助手检索，回答中的引用可定位至原文。
- **密码管理**：内置加密密码库，支持接入 Bitwarden。
- **模型**：支持 Anthropic、OpenAI、Google、DeepSeek、OpenRouter 及任意 OpenAI 或 Anthropic 兼容接口，也可通过插件使用已有订阅。
- **联网搜索与图像生成**：支持十余家搜索服务商，并可通过 OpenAI 兼容接口生成图片。
- **多用户**：单台服务器支持多个用户，账号、数据和容器相互独立，支持邮箱、第三方账号或 OIDC 登录。部署方式见 [deploy/server](deploy/server)。
- **远程访问**：可通过 Tailscale 或自有反向代理从外部网络访问，默认关闭。
- **自动化与集成**：支持[入站 Webhook](docs/webhooks.zh-CN.md) 和 `hob` 命令行工具。
- **用量统计**：按模型、助手和功能统计请求次数、token 与估算费用。

## 快速开始

**官方云服务：** 注册 [Hob Cloud](https://app.hob-bot.com) 即可使用，已预置模型、联网搜索与云桌面。

**在线体验（免安装、免 API Key）：** 打开 [CNB 页面](https://cnb.cool/hob-bot/hob)，点击 **🚀 一键启动 Hob**，约 30 秒后环境启动完成，包含 Hob、云桌面与内置模型，登录密码为 `hob123456`。

**使用 npm 安装**（需要 Node.js 22 或更高版本，以及至少一个模型服务商的 API Key）：

```bash
npm install -g hob-bot
HOB_PASSWORD='设置登录密码' hob
```

电脑上安装了 Chrome、Edge 或 Chromium 时，助手可直接操作网页，无需部署云桌面。支持 Windows、macOS 与 Linux。

**使用 Docker**（包含完整云桌面）：

```bash
curl -O https://raw.githubusercontent.com/hob-bot/hob-bot/main/compose.yaml
echo "HOB_PASSWORD=设置登录密码" > .env
docker compose --profile desktop up -d
```

访问 <http://127.0.0.1:30148>，使用上述密码登录后完成以下设置：

1. **设置 → 服务商**：添加一个服务商并填入 API Key。
2. **设置 → 模型**：选择对话与任务使用的模型。
3. 向 Hob 发送一条消息，收到回复即表示配置完成。

`HOB_PASSWORD` 仅在首次启动时需要。Docker 默认使用 UTC 时区，如需按本地时区执行定时任务，请在 `.env` 中添加 `TZ=Asia/Shanghai`。

### 选择云桌面

| | 本机浏览器 | 完整云桌面 | Hob Cloud |
|---|---|---|---|
| 安装方式 | 随 npm 安装，默认启用 | Docker | 无需安装 |
| 操作网页、实时观看与接管 | ✓ | ✓ | ✓ |
| 安装软件、使用终端与桌面程序 | — | ✓ | ✓ |
| 访问本机与内网地址 | ✓ | 取决于容器网络 | — |
| 与本机隔离 | 仅浏览器数据独立 | ✓ | ✓ |

使用 npm 安装时也可连接单独部署的完整云桌面，在「设置 → 云桌面」中填写地址与令牌。详见[云桌面说明](desktop/README.md)。

## 文档

- [自行部署](docs/self-hosting.zh-CN.md)：长期运行、HTTPS、应用地址、备份、子路径与环境变量
- [多人服务器部署](deploy/server/README.md)与[云桌面说明](desktop/README.md)
- [入站 Webhook](docs/webhooks.zh-CN.md)
- [更新记录](https://hob-bot.com/changelog/)与[常见问题](https://hob-bot.com/faq/)
- [架构说明](docs/architecture.md)

Hob 内置使用手册。设置与功能方面的问题可在对话中查询，大部分设置也可由主助手代为修改。

## 开发

```bash
git clone https://github.com/hob-bot/hob-bot.git
cd hob-bot
npm install
npm run build && npm start   # 从源码运行，等同于 hob 命令
npm run dev:server           # 后端开发服务，自动重载，端口 30148
npm run dev:web              # Vite 前端开发服务，将 /api 代理到 30148
npm test
npm run test:visual          # 界面截图对比，加 -- --update 重拍基准图
npm run typecheck
```

在开发地址后添加 `?mock=1`，即可使用演示数据运行界面，无需模型与服务端。本文截图与动图均由此生成。

Hob 基于 Node 22 与 TypeScript，服务端使用 Hono，前端使用 Vite 与 React，智能体引擎为 [pi](https://github.com/earendil-works/pi) SDK。

插件维护在 [hob-bot/hob-plugins](https://github.com/hob-bot/hob-plugins)，格式、测试与审核说明见[插件贡献指南](https://github.com/hob-bot/hob-plugins/blob/main/CONTRIBUTING.zh-CN.md)。

## 许可证

[Hob 社区许可证](LICENSE)：Apache License 2.0 及附加条件。

- **免费使用**：个人、家庭及组织内部可免费使用和修改，包括商业用途；未经修改的副本可自由分发。
- **需取得商业授权**：以托管服务形式向第三方提供 Hob；分发修改后的版本，或包含 Hob 主要代码的产品。为提交修改而公开的分支，以及不包含 Hob 代码的插件、应用和技能，不受此限制。
- **贡献**：提交贡献即表示同意其按本许可证、其他条款及在商业产品中使用，并同意后续版本可变更许可证。

此前以 MIT 许可证发布的版本仍适用 MIT 许可证。以上为摘要，以[许可证原文](LICENSE)（英文）为准。内置的 noVNC 客户端采用 MPL-2.0 许可证，Playwright 采用 Apache-2.0 许可证。

## 社区

欢迎加入[微信交流群](https://github.com/hob-bot/hob-bot/issues/69)交流使用经验、反馈问题或分享插件，也可提交 [issue](https://github.com/hob-bot/hob-bot/issues)。本项目已链接并认可 [LINUX DO 社区](https://linux.do)。
