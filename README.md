<div align="center">

# 雾屿 Mist

**可自托管的多用户网址导航与凭据空间**

集中管理站点、账号密码与 TOTP 验证器，内置站点可用性监测与 TLS 证书到期提醒 —— 无需手工维护零散配置文件。

[![version](https://img.shields.io/badge/version-v0.1.1-blue?style=flat)](#5-开源协议)
[![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Docker%20%7C%20Cloudflare-lightgrey?style=flat)](#1-系统架构与技术栈)
[![built with](https://img.shields.io/badge/built%20with-Next.js%2016%20%2B%20React%2019-orange?style=flat)](#1-系统架构与技术栈)
[![license](https://img.shields.io/badge/license-Apache--2.0-green?style=flat)](LICENSE)

简体中文 ｜ [English](docs/README_en.md)

[快速开始](#2-部署方式) · [系统功能](#4-系统功能) · [运维指南](docs/operations.md) · [开源协议](#5-开源协议)

</div>

<!--
多语言说明：
- 简体中文：仓库根目录 README.md，GitHub 默认展示这一份
- English：docs/README_en.md
- 运维、设计、Cloudflare：docs/operations_en.md、docs/design_en.md、docs/cloudflare_en.md
其他语言沿用同一规则：译文放在 docs/，文件名加语言后缀（如 _en.md），不另建语言子目录。
-->

## 1. 系统架构与技术栈

| 层级 | 技术与职责 |
| --- | --- |
| 语言与运行时 | 主要使用 TypeScript / TSX；启动、构建和维护脚本使用 JavaScript（`.mjs`），服务运行在 Node.js 24 |
| Web 界面 | Next.js App Router、React、Tailwind CSS、Radix UI（shadcn/ui 风格组件） |
| 服务端 | Next.js Route Handlers 处理登录、权限校验和业务请求；Node.js `crypto` 负责凭据加密，Nodemailer 负责邮件发送 |
| 数据存储 | Drizzle ORM + `better-sqlite3`，使用 SQLite 保存业务数据和检测结果；附件保存在服务器磁盘 |
| 后台检测 | Node.js / Docker 由命令行任务访问 SQLite，检测 TLS 证书和站点，并清理过期的笔记分享链接。Cloudflare 由 Worker Cron 检测站点并清理过期分享链接；TLS 证书检测在该部署中禁用 |

表中 Node.js 相关项（Node.js 24、Nodemailer、better-sqlite3、本地磁盘附件）对应主机 / Docker；Cloudflare 使用 Workers、D1、Workers KV 和 HTTP 邮件 API。

部署按存储架构分为两类：主机 / Docker 镜像 / Docker Compose 三种以 SQLite 与本地附件目录单实例运行；Cloudflare 网页 / Wrangler 两种运行于 Workers，使用 D1 与 Workers KV。两套配置与数据存储互不通用，不能混用；Cloudflare 部署不检测 TLS 证书。

## 2. 部署方式

雾屿 Mist 提供五种部署方式，按运行环境任选一种即可，无需全部执行：

1. **主机部署**：在服务器或本机直接用 Node.js 运行源码，使用 SQLite 和本地附件目录。
2. **Docker 现有镜像部署**：用 `docker run` 运行已发布的镜像，使用 SQLite 和本地附件目录。
3. **Docker Compose 部署**：用 `compose.yaml` 编排容器，使用 SQLite 和本地附件目录。
4. **Cloudflare 网页部署**：在 Cloudflare Dashboard 连接 Git 仓库，使用 Workers、D1 和 Workers KV。
5. **Cloudflare Wrangler 部署**：在本地用 Wrangler CLI 构建并发布 Worker。

前三种是单实例部署，数据库为 SQLite、附件存于服务器磁盘，支持 TLS 证书检测；后两种运行在 Cloudflare Workers 上，数据存于 D1 与 Workers KV，**TLS 证书检测禁用**，只做站点检测和分享链接清理。两套配置和数据存储不同，不能混用。

> **建议机器配置**：用 `npm ci` 安装依赖并在本机构建时，建议至少 2 核 CPU、4 GB 内存；运行已构建镜像时，2 核 CPU、2 GB 内存即可。

### 2.1 主机部署（源码 + Node.js 24）

1. **拉取代码**：`git clone https://github.com/blueice0201/mist-nav`，进入项目根目录。
2. **安装依赖**：执行 `npm ci`；若 npm 源是镜像站，可改用 `npm ci --registry=https://registry.npmjs.org`。
3. **构建生产文件**：执行 `npm run build`，会构建 Web 服务和检测命令，并生成 `.next/standalone/server.js`。后面的 `npm start` 和进程守护命令都要加载它，未构建就启动会报找不到该模块；开发模式不需要这一步。
4. **复制配置文件并修改**：`cp .env.example .env.local`，按需设置 `PORT`、`BIND_HOST`、`COOKIE_SECURE`、`DATABASE_PATH`、`ATTACHMENTS_PATH`。已有数据库若表结构不兼容不会自动改写，处理方式见[运维指南](docs/operations.md#网站管理)。
5. **启动服务**：开发模式用 `npm run dev`（支持热更新）；生产模式用 `npm start`。用 Supervisor 等进程守护常驻时，工作目录设为项目根目录、进程数设为 1，启动命令固定为：

   ```bash
   node --env-file-if-exists=.env.local scripts/start.mjs
   ```

   该命令只读取项目根目录的 `.env.local`；守护程序找不到 `node` 时换成 Node.js 24 的绝对路径；不要再在终端同时执行 `npm start`。
6. **首次初始化管理员**：默认访问 `http://localhost:3000`，先在本机或受控网络内打开 `/admin` 创建管理员（账号、至少 6 位且含字母和数字的密码、空间名称及图标），再对外开放。注册默认关闭，公开首页不提供后台入口。
7. **配置定时任务检测**：启动 Web 服务不会自动开始巡检。先手动跑一轮 `npm run monitor` 确认结果，再用 cron 定期触发，详见[任务监测](#3-任务监测)。

### 2.2 Docker 现有镜像部署（`docker run`）

1. **拉取镜像**：`docker pull ghcr.io/blueice0201/mist-nav:latest`。
2. **运行容器**：

   ```bash
   docker run -d --name mist-nav --restart unless-stopped \
     -p <宿主机端口>:3000 \
     -v <宿主机数据目录>:/app/data \
     ghcr.io/blueice0201/mist-nav:latest
   ```

   容器内端口为 3000，`<宿主机端口>` 为映射到宿主机的端口；`<宿主机数据目录>` 用于持久化数据库、附件和服务器密钥，两者都可改成实际值。
   通过 HTTPS 访问时，在 `docker run` 加 `-e COOKIE_SECURE=true`，并参考运维指南配置反向代理。
3. **首次初始化管理员**：访问 `http://<主机地址>:<宿主机端口>/admin` 创建管理员。
4. **检测命令**：在宿主机执行一轮总检测：

   ```bash
   docker exec mist-nav node scripts/monitor.mjs >> <宿主机数据目录>/mist-monitor.log 2>&1
   ```

   可在末尾加任务名只跑单项：`certificates`、`sites`、`note-links`。
5. **配置定时任务检测**：宿主机 cron 每 5 分钟调用上面的 `docker exec`，执行前容器需处于运行状态。

### 2.3 Docker Compose 部署

1. **准备项目与 Compose 文件**：进入项目根目录，确认存在 `compose.yaml`（默认镜像 `ghcr.io/blueice0201/mist-nav:latest`，绑定 `127.0.0.1:3000`，把 `~/mist-data` 挂载到 `/app/data`）。
2. **启动容器**：使用已构建镜像执行 `docker compose up -d`；如需在本机按 `Dockerfile` 构建，执行 `docker compose up -d --build`。无需在宿主机安装 Node.js。
3. **确认运行状态**：`docker compose ps` 查看状态，`docker compose logs -f mist-nav` 跟踪日志。
4. **首次初始化管理员**：访问 `http://127.0.0.1:3000/admin` 创建管理员。
5. **配置 HTTPS**：正式通过 HTTPS 访问时，在 `.env` 或宿主机环境设置 `COOKIE_SECURE=true`，再执行 `docker compose up -d --force-recreate`；反向代理示例见[运维指南](docs/operations.md#反向代理)。
6. **定时任务检测**：由宿主机调度，在已运行的 `mist-nav` 容器内执行：

   ```bash
   docker compose -f <项目目录>/compose.yaml exec -T mist-nav node scripts/monitor.mjs
   ```

   把 `<项目目录>/compose.yaml` 换成实际路径，再用 cron 定期执行，详见[任务监测](#3-任务监测)。
7. **数据目录备份**：备份宿主机 `~/mist-data`（或 `MIST_DATA_PATH` 指定的目录），其中包含数据库、附件和 `keys/` 下的服务器密钥。

### 2.4 Cloudflare 网页部署（Dashboard + Git）

1. **准备前置条件**：Cloudflare 账号（Workers、D1、KV 权限）、GitHub/GitLab 仓库、本地 Node.js 24 并已 `npm ci`。
2. **创建 D1 数据库**：Dashboard 进入 **Workers & Pages → D1 SQL Database → Create database**（建议名 `mist-nav`），或执行 `npx wrangler d1 create mist-nav`，记录 Database ID。
3. **创建 KV namespace**：执行 `npx wrangler kv namespace create ATTACHMENTS_KV`，记录生产 Namespace ID。
4. **连接 Git 仓库创建应用**：**Workers & Pages → Create application → GitHub/GitLab**，选择仓库和分支，Worker 名 `mist-nav`，路径 `/`，选择由 Git 触发的 Worker Build。
5. **配置构建变量与 Node 版本**：构建命令 `npm run build:cloudflare`、部署命令 `npm run deploy:cloudflare:worker`、`NODE_VERSION=24`、`D1_DATABASE_ID`、`KV_NAMESPACE_ID`。这里只填构建变量，不要填运行时密钥；若界面只有一个命令框，填 `npm run build:cloudflare && npm run deploy:cloudflare:worker`，不要用 `npm run build` 或 `npm start`。
6. **首次部署**：点击 **Save and Deploy**，构建脚本会自动初始化或迁移 D1。
7. **配置三个运行时 Secret**：进入 **Settings → Variables and Secrets**，添加 `PASSWORD_RESET_KEY`、`SESSION_WRAP_KEY`、`MAIL_SETTINGS_KEY`（各用 `openssl rand -hex 32` 生成一次，不要复用）；启用邮件再加 `MAIL_API_URL`、`MAIL_API_TOKEN`、`MAIL_FROM`。创建管理员前 `PASSWORD_RESET_KEY` 与 `SESSION_WRAP_KEY` 必须已保存。三个密钥用于生产数据后不要更换，否则旧 Session、密码恢复信息或邮件设置可能无法解密。
8. **确认绑定**：D1 binding 为 `DB`，KV binding 为 `ATTACHMENTS_KV`。
9. **添加 Cron 定时触发**：**Settings → Cron Triggers** 设为 `0 */6 * * *`，每 6 小时执行站点检测和分享链接清理。
10. **初始化管理员与上线检查**：Secret 就绪后访问 `/admin` 创建管理员，再逐项验证首页、`/api/session`、登录与刷新后的 Session、笔记附件上传等。Cloudflare 单个附件上限 20 MB（Node/Docker 为 50 MB，单次最多 10 个、合计 100 MB）。

资源创建、迁移和排错的完整说明见 [Cloudflare 部署指南](docs/cloudflare.md)。

### 2.5 Cloudflare Wrangler 部署（本地 CLI）

1. **准备前置条件**：同 2.4，并已执行 `npx wrangler login`。
2. **创建 D1 数据库**：`npx wrangler d1 create mist-nav`，记录 Database ID。
3. **创建 KV namespace**：`npx wrangler kv namespace create ATTACHMENTS_KV`，记录 Namespace ID。
4. **准备 Wrangler 配置**：复制 `wrangler.example.jsonc` 为 `wrangler.jsonc`，填入真实 `database_id` 与 KV `id`；也可设置 `D1_DATABASE_ID`、`KV_NAMESPACE_ID` 让构建脚本生成临时配置。binding 名必须为 `DB` 和 `ATTACHMENTS_KV`。
5. **本地构建**：执行 `npm run build:cloudflare`，会在编译前检查并初始化远程 D1。
6. **部署 Worker**：执行 `npm run deploy:cloudflare:worker`；也可用 `npm run deploy:cloudflare` 一步构建并部署。
7. **配置 Secrets**：依次执行 `npx wrangler secret put PASSWORD_RESET_KEY`、`npx wrangler secret put SESSION_WRAP_KEY`、`npx wrangler secret put MAIL_SETTINGS_KEY`，按提示粘贴。
8. **添加 Cron 触发**：确认 `wrangler.jsonc` 的 `triggers.crons` 为 `0 */6 * * *`，随部署一起发布。
9. **初始化管理员与上线检查**：访问 Worker 域名 `/admin` 创建管理员，再按 2.4 的检查项验证。

本地构建和预览方法见 [Cloudflare 部署指南](docs/cloudflare.md)。

## 3. 任务监测

源码部署执行 `npm run monitor` 前必须先 `npm run build`，否则检测命令未构建。命令每次只跑一轮，不常驻，需要 cron / systemd / Windows 任务计划程序定期触发。Node/Docker 登录会话存在 Web 进程内存，重启后需重新登录，不要同时运行多个副本。

源码：

```bash
npm run monitor              # 总检测
npm run monitor:certificates # 证书
npm run monitor:sites        # 站点
npm run monitor:note-links   # 分享链接清理
```

Docker：

```bash
docker exec mist-nav node scripts/monitor.mjs              # 总检测
docker exec mist-nav node scripts/monitor.mjs certificates # 证书
docker exec mist-nav node scripts/monitor.mjs sites        # 站点
docker exec mist-nav node scripts/monitor.mjs note-links   # 分享链接清理
```

Cloudflare：由 Worker Cron 执行，默认 `0 */6 * * *`，仅站点检测与分享链接清理，证书检测禁用。

## 4. 系统功能

| 功能 | 已实现 |
| --- | --- |
| 网址导航 | 多级分类、标签和备注、搜索、置顶、网格 / 列表切换；单个站点可保存多个网址入口（按顺序编号）及点击记录。 |
| 公开与归档 | 站点默认私有，可主动公开给未登录访客；凭据、验证器和点击记录不公开。归档后从前台列表、搜索和监测中移除，可在空间设置中恢复。 |
| 凭据与验证器 | 多个站点可引用同一份账号 / 密码；站点 TOTP 验证器独立管理。密码和 TOTP 密钥在服务端加密存储。 |
| 多用户与账号安全 | 独立个人空间、登录与锁定、可选的账号 TOTP 两步验证及一次性恢复码。站点验证器与雾屿登录两步验证互不影响。 |
| 站点与证书监测 | Node.js / Docker 记录站点可用性，以及 TLS 证书的签发机构、有效期和异常原因。SMTP 启用后，证书到期前 7 / 3 / 1 天和过期时按档位提醒，同一证书和收件人的同一档位不重复发送。Cloudflare 只做站点检测和分享链接清理；TLS 证书检测已禁用。 |
| 备忘录与随手记 | 临时备忘录支持本地保存和可选的云端同步；获授权的用户可使用 Markdown 笔记、归档、附件、访问密码和分享链接。笔记访问密码不对磁盘上的正文和附件加密。 |
| 工作区工具 | 从工作区的「工具」菜单打开，在浏览器中使用 JSON 工具（格式化、压缩、语法校验、树形查看、字段搜索与提取、对比）、URL 编码与解码（支持 URL 组件和表单格式，可保留网址的协议、域名和端口）、随机十六进制字符生成、AES-256 密钥生成、RSA 密钥对生成与导出、文本哈希生成，以及 Unix 时间戳（秒 / 毫秒）与指定时区日期时间的双向转换。 |
| 管理后台 | `/admin` 提供网站标题、图标、备案、注册、SMTP 邮件和导入导出设置，用户、站点、证书和笔记列表，以及按模块把分类、站点、证书和笔记同步到另一套 mist；可禁用账号、调整权限和容量，也可为具备密码恢复信息的账号重置密码。 |
| 导入导出 | 在「网站设置」→「导入导出」中，管理员可按用户把站点凭据与验证器导出为 Bitwarden 兼容 JSON，或把 Bitwarden 明文 JSON 导入到指定用户空间；导入前先预览新增与跳过项，单文件上限 8 MB、5000 条。 |
| 备份与恢复 | 支持个人 JSON 导出和离线恢复。跨站点同步使用可轮换的同步密钥，接收端把数据另存为新记录。个人 JSON 不含备忘录、随手记及附件。 |
| 界面与个性化 | 浅色 / 深色模式、十款主题配色、主体毛玻璃与背景动效（系统开启「减少动态效果」时自动静止）、手机布局、自定义空间资料和本地语句库的一言展示；外观偏好保存在当前浏览器。 |

更多操作说明见[运维指南](docs/operations.md)，设计取舍见[设计文档](docs/design.md)。

## 5. 开源协议

本项目源代码、文档和配置以 [Apache License 2.0](LICENSE) 授权。Copyright 2026 blic（https://github.com/blueice0201）。

`src/server/data/hitokoto/` 中的一言语句库来自 [hitokoto-osc/sentences-bundle](https://github.com/hitokoto-osc/sentences-bundle)，单独适用 GNU Affero General Public License v3.0，不在 Apache 2.0 的授权范围内。该目录自带 `LICENSE` 与 `README.md`；再分发时请同时保留仓库根目录的 `NOTICE`。

