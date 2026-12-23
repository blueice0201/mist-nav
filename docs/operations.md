# 雾屿 Mist 运维指南

简体中文 ｜ [English](operations_en.md)

本文说明雾屿的生产部署、数据目录、备份恢复、反向代理、后台检测和常见故障排查。项目默认按**单实例自托管**设计：一个 Web 进程使用一个 SQLite 数据库，当前不支持多个 Web 副本共享会话。

## 1. 部署前检查

### 运行时要求

- Node.js 24（源码运行时需要）；
- Docker Engine 与 Docker Compose（Docker 部署时只需要 Docker）；
- 持久化数据目录可读写；
- 如果启用证书邮件提醒，容器或宿主机需要能够访问 SMTP 服务器；
- 如果监测外部站点，服务器需要能够解析 DNS 并访问 HTTP(S) 目标。

### 推荐的生产拓扑

```text
浏览器 -- HTTPS --> Nginx / Caddy -- http://127.0.0.1:3000 --> Mist Web 容器
                                                        |
                                                        +--> SQLite + 附件（/app/data）
```

不要把 SQLite 文件或附件目录直接暴露给公网。应用端口默认只绑定到宿主机回环地址，适合配合反向代理。

## 2. Docker Compose 部署

在项目根目录执行：

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f mist-nav
```

当前 Compose 配置会：

- 构建 Node.js 24 生产镜像；
- 以非 root 用户启动 Next.js standalone 服务；
- 将宿主机的 `127.0.0.1:3000` 转发到容器的 `3000`；
- 将宿主机默认的 `~/mist-data` 目录挂载到 `/app/data`；可通过 `MIST_DATA_PATH` 修改宿主机数据目录；
- 在容器停止或主机重启后自动重启服务，除非手动停止。

首次初始化建议只在本机或受控网络中访问：

```text
http://127.0.0.1:3000/admin
```

完成管理员初始化后，再配置域名和公网反向代理。

### HTTPS 配置

在项目目录的 `.env` 中设置：

```env
COOKIE_SECURE=true
```

然后重新创建容器：

```bash
docker compose up -d --force-recreate
```

`compose.yaml` 默认把 `COOKIE_SECURE` 设为 `false`，适合本地 HTTP 测试；正式 HTTPS 部署必须显式设为 `true`。

### Compose 环境变量

当前镜像使用以下路径：

```text
DATABASE_PATH=/app/data/mist.db
ATTACHMENTS_PATH=/app/data/attachments
```

Compose 当前显式传入的是 `COOKIE_SECURE`。如果需要自定义数据库、附件目录，或者允许监测内网目标，应在 `compose.yaml` 中显式传入：

```yaml
services:
  mist:
    environment:
      COOKIE_SECURE: ${COOKIE_SECURE:-false}
      DATABASE_PATH: ${DATABASE_PATH:-/app/data/mist.db}
      ATTACHMENTS_PATH: ${ATTACHMENTS_PATH:-/app/data/attachments}
      MONITOR_ALLOW_PRIVATE_NETWORK: ${MONITOR_ALLOW_PRIVATE_NETWORK:-false}
```

仅在宿主机 `.env` 中设置 `DATABASE_PATH` 或 `MONITOR_ALLOW_PRIVATE_NETWORK`，不会自动传入容器，除非 Compose 的 `environment` 声明了对应变量。

## 反向代理

应用默认监听容器内的 `0.0.0.0:3000`，Compose 只把它发布到宿主机 `127.0.0.1:3000`。Nginx 的核心配置可以写成：

```nginx
server {
    listen 443 ssl;
    server_name nav.example.com;
    # 笔记同步会逐条上传正文和附件，单条请求不超过 32MB。
    client_max_body_size 32m;

    # ssl_certificate /etc/letsencrypt/live/nav.example.com/fullchain.pem;
    # ssl_certificate_key /etc/letsencrypt/live/nav.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

应同时完成：

1. DNS 将域名指向服务器；
2. 防火墙只开放必要的 80/443 端口；
3. 证书自动续期；
4. `.env` 设置 `COOKIE_SECURE=true`；
5. 代理配置变更后检查 `docker compose logs -f mist-nav`。

分享笔记在浏览器中打开后会累计浏览量。用上述 Nginx 配置并确保请求只能经可信反代进入应用时，可在 `.env` 中设置 `TRUST_SHARE_PROXY=true`，让应用读取反代覆盖的 `X-Real-IP`。Cloudflare Workers 部署读取 `CF-Connecting-IP`。拿不到 IP 的访问仍计入浏览量。每条分享链接按 IP 去重，管理员可以查看 IP、浏览次数和首次、最近浏览时间。链接被删除或过期清理时，关联 IP 记录随之删除。

如果不使用反向代理而直接开放应用端口，应将 Compose 的端口改为：

```yaml
ports:
  - "3000:3000"
```

这只适合受控的内网场景，不建议直接用于公网。

## 4. 数据目录、备份与恢复

### 持久化内容

默认的 `/app/data` 包含：

```text
mist.db                 SQLite 主数据库
mist.db-wal             SQLite WAL 文件（运行期间可能存在）
mist.db-shm             SQLite 共享内存文件（运行期间可能存在）
attachments/            笔记和随手记附件
keys/                   服务器密钥目录
  .mail-key             SMTP 密码加密密钥
  .password-reset-key   密码恢复相关密钥
```

`keys/` 目录中的 `.mail-key` 和 `.password-reset-key` 必须与数据库一起保存（兼容旧版本的数据库同目录）。缺失它们可能导致已保存的 SMTP 密码无法解密，或无法使用管理员密码恢复功能。

### 宿主机目录备份

默认数据目录是宿主机的 `~/mist-data`。如果在 `.env` 中设置了 `MIST_DATA_PATH`，则以该变量指定的目录为准。停止服务后，可以直接打包宿主机目录：

```bash
docker compose stop
tar czf /opt/backups/mist-data-$(date +%F).tar.gz -C "$HOME/mist-data" .
docker compose start
```

如果使用了自定义目录，请将上面命令中的 `$HOME/mist-data` 换成实际的 `MIST_DATA_PATH`。Windows 环境可以使用资源管理器、PowerShell 或其他备份工具复制该目录。

当前配置使用绑定挂载，不会创建 `mist-data` Docker named volume。因此不要再使用 `docker volume` 命令查找应用数据，也不要使用下面的命令清理环境，除非已经确认不再需要数据：

```bash
docker compose down -v
```

绑定挂载目录不会因为 `docker compose down -v` 被删除，但仍建议避免使用该命令，以免误删其他 Compose 资源。

### 应用内数据同步

`/admin` → 网站设置 → **数据同步** 把当前管理员账号里的分类、站点、证书和笔记写入另一套 mist。VPS、Docker 和 Cloudflare 使用同一套 HTTPS 接口。

- **接收**：在目标站点生成同步密钥。密钥只显示一次，轮换后旧密钥立即失效，也可以停用。对方使用这个密钥写入的是生成密钥的那个账号。
- **发送**：填写对方站点地址和对方的同步密钥，测试连接后按三个模块勾选数据。分类与站点会带上账号密码和验证器；证书只带名称、地址和通知邮箱；笔记带正文和 20MB 以内的附件。
- **保存方式**：接收端为每条记录生成新的编号，并按接收账号重新加密密码和验证器。已有数据保持不变。同一条再同步一次会再保存一份。笔记的访问密码不会带走。笔记附件会写成新的附件记录和文件。
- **系统版本**：VPS、Docker 和 Cloudflare 使用程序内的同一系统版本。接收端在握手和每一条写入（含笔记附件）之前核对请求里的版本。缺少版本、版本无效或与本机不一致时拒绝同步，不写入数据。
- 公网地址必须使用 HTTPS。本机、局域网和 Docker 内部服务名可以使用 HTTP。发送端进程需要能访问对方地址。
- 单条笔记附件请求不超过 32MB。反向代理的 `client_max_body_size` 需要覆盖这个上限。

### 个人 JSON 导出

登录后可以使用个人导出功能生成 JSON。它适合个人数据迁移或离线恢复，但不包含：

- 备忘录；
- 随手记；
- 附件；
- 服务器级密钥。

全站迁移应备份整个 `/app/data`，不能只依赖个人 JSON。

### JSON 恢复

离线恢复命令为：

```bash
node scripts/restore.mjs <mist-backup.json> <new-vault.db>
```

恢复脚本只写入一个新的数据库文件，不覆盖已有文件。恢复完成后，将 `DATABASE_PATH` 指向新文件，并确保数据库所在目录同时恢复对应的服务器密钥。Docker 运行镜像只复制了监测脚本；执行此离线恢复命令时，应使用源码目录和完整 Node.js 依赖环境，而不是直接假设生产 standalone 镜像包含全部恢复工具。

## 网站管理

### 首次初始化

首次访问 `/admin` 创建管理员。初始化后注册默认关闭。管理员可以在后台配置：

- 网站标题、图标和描述；
- 是否开放注册；
- 注册邮箱验证；
- SMTP 邮件功能；
- 用户启用状态；
- 证书监测权限；
- 随手记权限和用户容量；
- 用户密码重置。

### 数据库结构

应用启动时会自动创建空数据库的当前表结构。阶段 1 是增加站点「是否检测」之前的结构。启动时会把阶段 1 和之后的数据库按 `migrations/0002_` 起的脚本升级到当前结构；已有行使用脚本里的默认值。更早的库、缺表或其他对不上的结构不会改写，应用会拒绝启动。

遇到结构不兼容时，优先顺序是：

1. 确认 `DATABASE_PATH` 是否指向了正确文件；
2. 从支持的 JSON 备份恢复到新数据库；
3. 或使用当前版本创建新数据库，再按需要迁移数据；
4. 不要直接删除生产数据库，先复制并保留原文件。

SQLite 数据库、附件和密钥的目录必须对运行用户可读写。Docker 场景下，应用以容器内的 `node` 用户运行，挂载宿主机目录时要确认目录权限。

### 单实例限制

当前会话和部分临时认证状态保存在 Web 进程内存中。因此：

- 不要运行多个 `mist` 副本；
- 不要将多个容器挂载到同一 SQLite 数据目录；
- 容器重启会使现有登录会话失效；
- 如需水平扩展，需要先引入共享会话存储和适合多实例的数据库方案。

## 6. 定时监测

Web 服务启动不会自动执行巡检。定时任务使用总检测，每次只执行一轮，需要由外部调度器定期运行。一轮会依次检查 TLS 证书、站点状态，并清理已过期的笔记分享链接；某一项失败不会中断其余两项。本节适用于 Node.js 与 Docker。Cloudflare 部署由 Worker Cron 检测站点并清理过期分享链接，TLS 证书检测在该部署中禁用。

### Docker Compose

先手动执行并确认日志正常：

```bash
docker compose exec -T mist-nav node scripts/monitor.mjs
```

Linux cron 示例（每 5 分钟一轮）：

```cron
*/5 * * * * cd /opt/mist && docker compose exec -T mist-nav node scripts/monitor.mjs >> /var/log/mist-monitor.log 2>&1
```

### 源码运行

源码运行时先执行：

```bash
npm run build
```

再执行：

```bash
npm run monitor
```

同类任务使用数据库锁防止重叠。任务运行时修改或归档站点，旧的检测结果会被丢弃，避免覆盖新配置。

### 三个单独监测

需要不同频率，或只核对其中一项时，在总检测命令后加上任务名。源码命令分别是 `npm run monitor:certificates`、`npm run monitor:sites`、`npm run monitor:note-links`；Docker 对应 `node scripts/monitor.mjs certificates`、`sites`、`note-links`。

### 内网监测

默认禁止监测内网、回环、保留和文档地址，防止把监测功能变成 SSRF 入口。只有目标确实属于可信内部网络时，才设置：

```env
MONITOR_ALLOW_PRIVATE_NETWORK=true
```

Docker 场景还必须将这个变量传入容器。开启后应限制后台管理权限，并避免允许不受信任的用户自由添加监测地址。

## 7. 邮件提醒

邮件设置在 `/admin` 的网站设置中配置。SMTP 密码不会以明文存储，而是使用数据库目录下 `keys/` 中的 `.mail-key` 加密保存。

证书到期提醒只在 Node.js 与 Docker 部署中发送。Cloudflare 部署已禁用证书检测，不会发送这类邮件。

证书监测只有在以下条件同时满足时才会发送提醒：

- 用户拥有证书监测权限；
- 证书配置了通知邮箱；
- 后台邮件功能已启用并配置有效 SMTP；
- 宿主机或容器可以连接 SMTP 服务。

证书到期提醒档位为：

- 还有 7 天；
- 还有 3 天；
- 还有 1 天；
- 已过期。

同一证书、收件人和提醒档位不会重复发送。邮件发送失败不会阻止证书状态更新，下一次检测会再次尝试。

## 监测结果与邮件提醒

### 站点状态异常

站点需在编辑页打开「是否检测」，默认关闭。只有已开启且未归档的站点会检测，上次检测后的 3 天内不再重复。站点入口返回 HTTP `200–399` 才视为正常。以下情况会记录为异常：

- DNS 查询失败或超时；
- HTTP(S) 连接失败；
- 返回 `400` 及以上状态码；
- 重定向超过 5 次；
- 目标解析到内网或保留地址；
- TLS 校验或主机名匹配失败。

排查顺序：

```bash
docker compose ps
docker compose logs --tail=200 mist-nav
docker compose exec -T mist-nav node scripts/monitor.mjs sites
```

然后在页面查看站点的最近检测时间和异常原因。

### 证书状态异常

证书监测会读取 TLS 握手中的证书信息，记录签发机构、有效期、指纹和校验错误。证书检测失败时不会使用旧的有效期发送过期提醒，避免网络失败造成误报。

手动运行：

```bash
docker compose exec -T mist-nav node scripts/monitor.mjs certificates
```

重点检查：

- URL 是否为 `https://`；
- DNS 是否解析到正确服务器；
- SMTP 配置是否启用；
- 通知邮箱是否填写；
- 容器是否能够连接外部网络。

## 9. 常见故障

### 容器启动后反复退出

```bash
docker compose logs --tail=200 mist-nav
```

重点查看：

- 数据库路径或权限错误；
- SQLite 结构不兼容；
- standalone 构建不完整；
- 端口已被占用。

### 登录后状态不保持

确认：

- HTTPS 环境是否设置了 `COOKIE_SECURE=true`；
- 反向代理是否传递 `Host` 和 `X-Forwarded-Proto`；
- 是否使用了多个 Web 副本；
- 浏览器是否阻止了 secure Cookie。

### SMTP 密码无法使用

确认数据库目录下 `keys/` 中的 `.mail-key`（旧版本在数据库同目录）是否仍然存在且为原文件。不要用空文件或新生成的密钥替换它。

### 密码恢复失败

确认数据库目录下 `keys/` 中的 `.password-reset-key`（旧版本在数据库同目录）是否存在。已有账号依赖该密钥时，应用不会静默生成新密钥，以免造成数据不可恢复。

### 容器升级

升级代码后重新构建：

```bash
git pull
docker compose up -d --build
docker compose logs -f mist-nav
```

升级前先完成 `/app/data` 备份。启动时会把阶段 1 及之后的数据库自动升级到当前结构。更早的库不会自动转换。

## 10. 日常检查清单

- [ ] `docker compose ps` 中服务处于运行状态；
- [ ] 最近一次数据库和附件备份可读取；
- [ ] `keys/` 目录中的 `.mail-key` 和 `.password-reset-key` 已纳入备份；
- [ ] 同步密钥只保存在可信位置；轮换后，旧密钥已经无法写入；
- [ ] HTTPS 生产环境已设置 `COOKIE_SECURE=true`；
- [ ] 证书和站点监测定时任务正在执行；
- [ ] 站点监测没有异常的内网目标配置；
- [ ] SMTP 测试邮件能够正常发送；
- [ ] 容器日志没有持续增长的错误；
- [ ] 没有运行多个 Web 副本。

