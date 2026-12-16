# Cloudflare 部署指南

简体中文 ｜ [English](cloudflare_en.md)

本文说明如何将雾屿 Mist 部署到 Cloudflare Workers，并使用 D1 保存业务数据、Workers KV 保存附件对象。Cloudflare 部署不使用本地 SQLite、服务器磁盘附件。

## 1. 部署架构和限制

Cloudflare Worker 负责：

- Next.js Web 界面和 Route Handlers；
- 登录、权限、站点、分类、凭据、TOTP、笔记和备忘录 API；
- D1 数据库；
- Workers KV 附件上传、预览、下载和删除；
- 持久化 Session、密码恢复密钥和业务加密密钥；
- 通过 HTTP 邮件 API 发送邮件。

Workers KV 附件限制：

- Cloudflare 环境下单个附件最大 20 MB；
- 所有附件仍受应用层 100 MB 总大小和 10 个文件数量限制；
- KV 是最终一致性存储，附件写入或删除后，极短时间内不同边缘位置可能读取到旧值；
- 每个附件正文和附件元数据分别保存为 KV key，应用会自动维护两者。

Worker Cron（默认 `0 */6 * * *`）在 Cloudflare 上执行：

- 站点可用性检测；
- 过期笔记分享链接清理。

TLS 证书检测在 Cloudflare 部署中禁用。Worker 不读取对端证书的签发机构、有效期和指纹，页面不提供「立即检测」，也不发送到期提醒。证书名称、地址和通知邮箱仍可保存。需要证书到期提醒时，使用 Node.js 或 Docker 部署。

## 2. 前置条件

1. Cloudflare 账号，并拥有 Workers、D1 和 Workers KV 权限；
2. GitHub 或 GitLab 仓库，用于 Cloudflare 网页部署；
3. 本地 Node.js 24 和 npm；
4. 项目根目录已执行 `npm ci`；
5. 已准备好 D1 数据库和 KV namespace。

不要把 `.env.local`、数据库文件、附件目录或 Workers Secrets 提交到仓库。

## 3. 创建 Cloudflare 资源

### 3.1 创建 D1

可以在 Dashboard 中进入 **Workers & Pages → D1 SQL Database → Create database**，数据库名称建议使用 `mist-nav`，然后记录 Database ID。

也可以在项目根目录执行：

```bash
npx wrangler d1 create mist-nav
```

### 3.2 创建 Workers KV namespace

执行：

```bash
npx wrangler kv namespace create ATTACHMENTS_KV
```

记录命令输出中的 namespace ID。生产环境使用该 ID，不要把 preview namespace ID 当作生产 ID。

## 4. 准备 Wrangler 配置

仓库提交的是不含真实资源 ID 的 `wrangler.example.jsonc`。真实的 `wrangler.jsonc` 已加入 `.gitignore`。如果项目根目录已有该文件，构建会直接使用；如果不存在，构建脚本会从 `D1_DATABASE_ID` 和 `KV_NAMESPACE_ID` 生成临时配置，并在部署完成后删除。

网页部署时，在 Cloudflare 里一起配置构建变量、Node.js 版本和三个运行时密钥。填写位置、生成命令和各项含义见第 7.3 节。构建脚本只会读取：

```text
D1_DATABASE_ID=你的D1_DATABASE_ID
KV_NAMESPACE_ID=你的KV_NAMESPACE_ID
```

首次本地部署前，也可以复制模板：

PowerShell：

```powershell
Copy-Item wrangler.example.jsonc wrangler.jsonc
```

Linux/macOS：

```bash
cp wrangler.example.jsonc wrangler.jsonc
```

然后编辑本地 `wrangler.jsonc`，将占位符替换为真实的 D1 Database ID 和生产 KV Namespace ID：

```json
"d1_databases": [
  {
    "binding": "DB",
    "database_name": "mist-nav",
    "database_id": "你的D1_DATABASE_ID"
  }
],
"kv_namespaces": [
  {
    "binding": "ATTACHMENTS_KV",
    "id": "你的KV_NAMESPACE_ID"
  }
]
```

必须保留以下 binding 名称：

```text
DB
ATTACHMENTS_KV
```

Cloudflare 变量中应保留：

```json
"DEPLOY_TARGET": "cloudflare",
"DATABASE_DRIVER": "d1",
"STORAGE_DRIVER": "kv",
"KEY_DRIVER": "cloudflare",
"MAIL_DRIVER": "cloudflare"
```

## 5. 初始化 D1

`npm run build:cloudflare` 会在编译前检查远程 D1，不需要再手动执行 `wrangler d1 execute`：

- 空数据库会导入 `migrations/schema.sql`，并记录基线和已包含的迁移版本；
- 阶段 1 以及已有版本记录的数据库会执行尚未应用的 `migrations/0002_*.sql`；
- 更早的表结构会中止构建。请新建 D1 后再部署。

阶段 1 冻结在 `migrations/baseline.sql`，是增加站点「是否检测」之前的结构。`migrations/schema.sql` 是新建库使用的最新结构。之后每次加字段、改字段或删字段，都要同时改最终结构并新增下一个 `migrations/0002_*.sql`。下一次构建会在已有 D1 上执行这些脚本。使用旧版分段 migration 创建的 D1 数据库不再兼容，需要新建数据库。

构建环境必须能访问 Cloudflare API。网页构建使用 Cloudflare 注入的凭证，本地构建使用已登录的 Wrangler。凭证需要具备目标 D1 的编辑权限。

## 6. 配置 Workers Secrets

`PASSWORD_RESET_KEY`、`SESSION_WRAP_KEY` 和 `MAIL_SETTINGS_KEY` 是 Worker 运行时 Secret。创建应用页面上的「变量名称 / 变量值」只在构建命令执行时存在，请求进来后读不到。生成命令和填写位置见第 7.3 节。

不要更换已经用于生产数据的三个加密密钥，否则旧 Session、密码恢复信息或邮件设置可能无法解密。

## 7. 通过 Cloudflare 网页部署

### 7.1 推送代码

确认以下文件已提交：

```text
package.json
package-lock.json
next.config.ts
open-next.config.ts
wrangler.example.jsonc
scripts/build-cloudflare.mjs
scripts/ensure-wrangler-config.mjs
scripts/deploy-cloudflare.mjs
migrations/
src/
public/
```

不要提交：

```text
.env
.env.local
.dev.vars
data/
node_modules/
.open-next/
.wrangler/
wrangler.jsonc
*.key
*.mail-key
```

应提交 `wrangler.example.jsonc`、`scripts/ensure-wrangler-config.mjs` 和 `scripts/deploy-cloudflare.mjs`，不要提交包含真实资源 ID 的本地或构建生成的 `wrangler.jsonc`，也不要提交 `.dev.vars` 里的密钥。使用 Cloudflare Dashboard 的 Git 部署时，按第 7.3 节配置构建变量、Node.js 版本和三个运行时 Secret，并在 Worker 的 Settings → Bindings 中配置同名的 D1 和 KV 绑定。构建脚本会在需要时生成临时配置。

### 7.2 连接 Git 仓库

在 Cloudflare Dashboard 中：

1. 进入 **Workers & Pages**；
2. 点击 **Create application**；
3. 选择 **GitHub** 或 **GitLab**；
4. 授权 Cloudflare；
5. 选择仓库和部署分支；
6. Worker 名称填写 `mist-nav`；
7. 项目根目录填写 `/`。

请选择由 Git 仓库触发的 Worker Build，不要选择纯静态导出流程。

### 7.3 配置构建变量、Node.js 版本和运行时密钥

创建应用页面只有一套「变量名称 / 变量值」。那是构建变量，只在构建命令执行时存在。勾选「加密」也只是不让构建日志显示这个值，不会变成 Worker 运行时密钥。

这一页填写：

| 配置项 | 界面位置 | 值 |
| --- | --- | --- |
| 路径 | 高级设置 | `/` |
| 构建命令 | 创建和部署 | `npm run build:cloudflare` |
| 部署命令 | 创建和部署 | `npm run deploy:cloudflare:worker` |
| 预览命令 | 创建和部署 | `npx wrangler preview` |
| Node.js version，或构建变量 `NODE_VERSION` | 构建命令旁的版本，或下方变量框 | `24` |
| `D1_DATABASE_ID` | 变量名称 / 变量值 | 第 3.1 节记录的 D1 Database ID |
| `KV_NAMESPACE_ID` | 变量名称 / 变量值 | 第 3.2 节记录的生产 KV Namespace ID |

仓库根目录的 `.node-version` 和 `.nvmrc` 内容是 `24`，Cloudflare 会按这个版本安装 Node.js。没有这两个文件时，构建系统会扫到 `package-lock.json` 里 `node-fetch` 的 `"node": "4.x || >=6.0.0"`，把 `4.x` 解析成最新的 Node 4 发行版 `4.9.1`。该版本自带 npm 2.15.11，不认识自动安装用的 `npm clean-install`，日志会停在 npm 的用法说明，并报 `Failed: error occurred while installing tools or dependencies`。

构建变量 `NODE_VERSION` 的优先级高于版本文件。如果日志仍然是 `nodejs@4.9.1`，到 **Settings → Build → Build variables** 把 `NODE_VERSION` 改成 `24`，或删掉这个变量。

不要把 `PASSWORD_RESET_KEY`、`SESSION_WRAP_KEY`、`MAIL_SETTINGS_KEY` 填进这个变量框。创建管理员和登录读的是 Worker 运行时环境，读不到构建变量。缺 `PASSWORD_RESET_KEY` 时，用户行可能已经写入，但 `password_reset_key` 仍是空字符串，随后请求返回 500。

如果界面只有一个命令框：

```bash
npm run build:cloudflare && npm run deploy:cloudflare:worker
```

不要使用 `npm run build` 或 `npm start`。普通构建生成的是 Node.js standalone 产物，不是 Worker 产物。

三个运行时密钥要等 Worker 创建完成后再填。进入 **Workers & Pages → mist-nav → Settings → Variables and Secrets**，点击 **Add**，类型选择 **Secret**。不要选择纯文本 Variable。

每个 Secret 单独生成一次 32 字节密钥。三次输出不要复用，也不要提交到仓库。

PowerShell：

```powershell
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
[Convert]::ToHexString($bytes).ToLower()
```

Linux/macOS：

```bash
openssl rand -hex 32
```

把三次命令输出分别粘贴到对应 Secret 的值里：

| Secret 名称 | 作用 |
| --- | --- |
| `PASSWORD_RESET_KEY` | 加密密码恢复信息。创建管理员时就会读取 |
| `SESSION_WRAP_KEY` | 加密登录会话。创建管理员成功后的登录会读取 |
| `MAIL_SETTINGS_KEY` | 加密邮件设置 |

保存后 Cloudflare 会用新的 Secret 发布 Worker。创建管理员之前，`PASSWORD_RESET_KEY` 和 `SESSION_WRAP_KEY` 必须已经保存。如果启用邮件，再在同一页添加：

```text
MAIL_API_URL
MAIL_API_TOKEN
MAIL_FROM
```

不使用 Dashboard 时，可以在项目根目录用 Wrangler 写入同一个密钥。命令会等待粘贴，粘贴后回车：

```powershell
npx wrangler secret put PASSWORD_RESET_KEY
npx wrangler secret put SESSION_WRAP_KEY
npx wrangler secret put MAIL_SETTINGS_KEY
```

本地 `wrangler dev` 不读取线上 Secret。预览时把同样的三行写进项目根目录的 `.dev.vars`，见第 9 节。

不要更换已经用于生产数据的三个加密密钥，否则旧 Session、密码恢复信息或邮件设置可能无法解密。

### 7.4 确认绑定

确认 Worker 中存在：

```text
D1 binding: DB
KV binding: ATTACHMENTS_KV
```

绑定名称必须和本地 `wrangler.jsonc` 或 Dashboard 中的配置完全一致。

### 7.5 首次部署

点击 **Save and Deploy**。Cloudflare 会安装依赖、执行 `npm run build:cloudflare`、生成 OpenNext Worker 并发布。

部署后按顺序检查。第 7.3 节的三个 Secret 保存完成之前，不要创建管理员：

1. 首页和静态资源；
2. `/api/session`；
3. `/admin` 首次创建管理员；
4. 登录和刷新后的 Session；
5. 新建笔记并上传小于 20 MB 的附件；
6. 尝试上传超过 20 MB 的附件，确认返回 413；
7. 附件预览、下载、Range 请求和删除；
8. 备忘录附件上传；
9. 密码恢复和邮件功能（如果已配置）。

## 8. 后续更新

普通代码更新：

```bash
git add .
git commit -m "update"
git push
```

连接 Git 后，推送到配置的分支会自动触发部署。

之后的结构变更都写成下一个 `migrations/0002_*.sql`，并同时更新 `migrations/schema.sql` 和 VPS 的建表语句。提交并推送后，下一次构建会在已有 D1 上执行尚未应用的脚本。

## 9. 本地 Cloudflare 构建和预览

```bash
npm ci
npm run build:cloudflare
npm run preview:cloudflare
```

构建成功后应存在：

```text
.open-next/worker.js
.open-next/assets/
```

预览前如果本地没有 `wrangler.jsonc`，请设置 `D1_DATABASE_ID` 和 `KV_NAMESPACE_ID`；构建脚本会临时生成配置。若本地已有 `wrangler.jsonc`，则直接使用现有配置。

本地预览不会读取 Cloudflare 上的 Secret。在项目根目录的 `.dev.vars` 中写入第 7.3 节生成的三个密钥，每行一个，名称和线上一致：

```text
PASSWORD_RESET_KEY=生成的64位十六进制密钥
SESSION_WRAP_KEY=另一条生成的64位十六进制密钥
MAIL_SETTINGS_KEY=第三条生成的64位十六进制密钥
```

`.dev.vars` 已加入 `.gitignore`，不要提交。

## 10. 常见问题

### 提示缺少 `ATTACHMENTS_KV`

检查：

- 本地 `wrangler.jsonc` 中是否存在 `kv_namespaces`；
- binding 是否叫 `ATTACHMENTS_KV`；
- namespace ID 是否是真实生产 ID；
- Dashboard 中是否添加了同名 KV binding。

### 上传超过 20 MB

这是 Cloudflare 模式下的预期限制。应用会在表单解析后返回 413，并且不会把超限文件写入 KV。

### 附件刚上传就读取不到

Workers KV 是最终一致性存储。应用会在删除时同时删除正文 key 和 metadata key；如果边缘位置短时间读取到旧状态，请稍后重试。

### 站点监测没有更新

站点检测由 Worker Cron 执行，默认每 6 小时一轮，不需要另开 Node.js 任务。若状态长期停留在待检测，请在 Dashboard 的 Cron Triggers 中确认 `0 */6 * * *` 已发布，并查看 Worker 日志里该次 `scheduled` 的结果。

TLS 证书检测在 Cloudflare 部署中禁用。证书页不会出现「立即检测」，调用检测接口会返回「Cloudflare 部署已禁用证书检测」。这不是漏配的定时任务。

