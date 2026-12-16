<div align="center">

# 雾屿 Mist

**Self-hosted multi-user navigation page and credential vault**

Manage sites, account passwords, and TOTP authenticators in one place, with site availability checks and TLS certificate expiry reminders built in. Scattered config files do not have to be maintained by hand.

[![version](https://img.shields.io/badge/version-v0.1.1-blue?style=flat)](#7-license)
[![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Docker%20%7C%20Cloudflare-lightgrey?style=flat)](#1-architecture-and-stack)
[![built with](https://img.shields.io/badge/built%20with-Next.js%2016%20%2B%20React%2019-orange?style=flat)](#1-architecture-and-stack)
[![license](https://img.shields.io/badge/license-Apache--2.0-green?style=flat)](../LICENSE)

[简体中文](../README.md) | English

[Get started](#2-install-and-start) · [Features](#6-features) · [Deploy to Cloudflare](#5-deploy-to-cloudflare) · [Operations guide](operations_en.md) · [License](#7-license)

</div>

<!--
English: docs/README_en.md
简体中文（default）: ../README.md
-->

## 1. Architecture and stack

| Layer | Technology and role |
| --- | --- |
| Language and runtime | TypeScript / TSX for the application. Start, build, and maintenance scripts are JavaScript (`.mjs`). The service runs on Node.js 24 |
| Web UI | Next.js App Router, React, Tailwind CSS, Radix UI (shadcn/ui-style components) |
| Server | Next.js Route Handlers handle sign-in, authorization, and application requests. Node.js `crypto` encrypts credentials. Nodemailer sends mail |
| Storage | Drizzle ORM + `better-sqlite3`. SQLite stores application data and check results. Attachments are stored on the server disk |
| Background checks | On Node.js / Docker, a CLI task reads SQLite, checks TLS certificates and sites, and deletes expired note share links. On Cloudflare, a Worker Cron checks sites and deletes expired share links. TLS certificate checks are disabled in that deployment |

The Node.js items in the table (Node.js 24, Nodemailer, better-sqlite3, and local disk attachments) apply to host / Docker; Cloudflare uses Workers, D1, Workers KV, and the HTTP mail API.

There are four ways to run it: Node.js directly, a local image built with Docker Compose, a [prebuilt image](#4-use-a-prebuilt-image), and Cloudflare. The first three are single-instance deployments on SQLite and a local attachments directory. Cloudflare uses Workers, D1, and Workers KV. These two setups use different configuration and storage, and they cannot share one runtime configuration. On Cloudflare, site checks and share-link cleanup run on Worker Cron. TLS certificate checks are disabled in a Cloudflare deployment.

## 2. Install and start

### Recommended machine size

Use at least 2 CPU cores and 4 GB of RAM when installing with `npm ci` and building on the machine. A prebuilt image runs on 2 CPU cores and 2 GB of RAM.

### Run Node.js directly

Install **Node.js 24 (including npm)**, then run this in the project root:

```bash
npm ci
```

If the current npm registry is a mirror, install from the official registry:

```bash
npm ci --registry=https://registry.npmjs.org
```

After the dependencies are installed, build the production files in the same directory:

```bash
npm run build
```

`npm run build` builds the web service and the check command, and writes `.next/standalone/server.js`. Later `npm start` and process-supervisor start commands load that file. Starting before the build fails because the module cannot be found. Development mode skips this step.

Copy `.env.example` to `.env.local` when you need to change settings: `cp .env.example .env.local` on Linux/macOS, `Copy-Item .env.example .env.local` in PowerShell.

```bash
# Development: hot reload
npm run dev
```

```bash
# Production: start the built web service
npm start
```

To keep the process running under Supervisor (including a process manager) or another supervisor, set the working directory to the project root and the process count to 1. Finish `npm ci` and `npm run build` from this section before starting. The start command is fixed:

```bash
node --env-file-if-exists=.env.local scripts/start.mjs
```

This command reads only `.env.local` in the project root. Put `PORT`, `BIND_HOST`, `COOKIE_SECURE`, and `DATABASE_PATH` in that file. They do not belong in the start command. If the supervisor cannot find `node`, replace `node` with the absolute path of the Node.js 24 executable. Do not also run `npm start` in a terminal at the same time.

The app is available at `http://localhost:3000` by default. The database defaults to `data/mist.db` in the project root. Set `BIND_HOST` and `PORT` in `.env.local` to change the bind address and port.

### Docker Compose

After Docker and Compose are installed, run this in the project root:

```bash
docker compose up -d --build
```

This builds an image locally from the `Dockerfile`. Node.js and npm are not required on the host. The container binds `127.0.0.1:3000` on the host by default, and mounts the host directory `~/mist-data` at `/app/data` inside the container. That directory persists the database, attachments, and server keys. Change the data directory with `MIST_DATA_PATH` in the project `.env`. When using `docker run` instead of Compose and serving over HTTPS, add `-e COOKIE_SECURE=true` to `docker run` and configure a reverse proxy as described in the operations guide. When the site is served over HTTPS with Compose, set `COOKIE_SECURE=true` in the host environment or the project `.env`, then recreate the container. A reverse-proxy example is in the [operations guide](operations_en.md#reverse-proxy). To skip building on the server, use a [prebuilt image](#4-use-a-prebuilt-image).

### First-time setup and the data directory

- On the machine itself, or inside a controlled network, open `http://localhost:3000/admin` and create an administrator before exposing the service. Enter an account, a password of at least 6 characters that includes letters and digits, a space name, and an icon. The public home page has no admin entry. Registration is off by default.
- `DATABASE_PATH` sets the SQLite file location. `ATTACHMENTS_PATH` sets the attachments directory. The default is `attachments/` beside the database. The web service and the check task both need the required read and write permissions. An existing database with an incompatible schema is not rewritten automatically. See the [operations guide](operations_en.md#site-administration).

## 3. Enable scheduled checks

**Starting the web service or the container does not start checks.** Scheduled tasks use the full check. With no task name, one round checks TLS certificates, then site status, then deletes expired note share links. A failure in one step does not stop the other two. The command runs a single round. Trigger it on a schedule with cron, a systemd timer, or Windows Task Scheduler. Run one round by hand before scheduling, and confirm that the task uses the same `DATABASE_PATH` as the web service. This section applies to Node.js and Docker. Node.js / Docker login sessions live in the Web process memory; restarting requires re-login, and do not run multiple instances simultaneously. Cloudflare scheduling is covered in [Deploy to Cloudflare](#5-deploy-to-cloudflare). TLS certificate checks are disabled there.

A source checkout must run `npm run build` first. Tasks of the same kind take a database lock so they do not overlap. Private and reserved IP addresses are refused by default. Set `MONITOR_ALLOW_PRIVATE_NETWORK=true` on both the web service and the task environment only when trusted private-network targets must be checked.

### Full check

The command is the same on Linux and Windows, and it runs from the project root. The script reads `.env` and `.env.local`. If the web service receives environment variables from a process manager, the task needs the same database path.

```bash
npm run monitor
```

**Linux: cron.** Run `crontab -e` as the deploy account. This example runs every 5 minutes. Replace `/opt/mist` with the project directory, and make sure that account can write the log and the database. cron's `PATH` often cannot find `npm`. In that case replace `npm` with its absolute path and leave `run monitor` unchanged.

```cron
*/5 * * * * cd /opt/mist && npm run monitor >> /var/log/mist-monitor.log 2>&1
```

**Windows: Task Scheduler.** Create a monitor task. On Triggers, repeat every 5 minutes. On Actions, choose Start a program:

| Field | Value |
| --- | --- |
| Program/script | Full path of `npm.cmd`. In PowerShell: `(Get-Command npm.cmd).Source` |
| Add arguments | `run monitor` |
| Start in | Full path of the project directory (not the `scripts` directory) |

After saving, right-click Run. Check the task result and the latest check time on the page. The account that runs the task must be able to open the SQLite file and its directory. Certificate mail also needs to read `.mail-key` under `keys/` in the database directory (legacy location: the same directory as the database).

### Docker Compose: scheduled from the host

The image already includes the check command, so the host does not need Node.js. The scheduled task lives on the host and calls `docker compose exec`, which runs one full check inside the already running `mist-nav` container. The container must be running. Confirm with `docker compose ps` first.

The `mist-nav` after `exec` is the Compose service name. `node scripts/monitor.mjs` with no task name runs certificate checks, site checks, and share-link cleanup inside the container. `-f` points at `compose.yaml`, so the scheduled task does not depend on the current directory. `-T` allocates no interactive TTY, which scheduled tasks require. Replace `/opt/mist/compose.yaml` below with the real path. If cron or Task Scheduler cannot find `docker`, use the absolute path of the `docker` executable.

Run it once by hand. After the output shows check results, hand it to the scheduler:

```bash
docker compose -f /opt/mist/compose.yaml exec -T mist-nav node scripts/monitor.mjs
```

The check process and the web process use the same `DATABASE_PATH` inside the container (the image default is `/app/data/mist.db`). Results are written to that same database under the host directory `~/mist-data`.

**Linux: cron.** Run `crontab -e` as an account that can use Docker. Every 5 minutes:

```cron
*/5 * * * * docker compose -f /opt/mist/compose.yaml exec -T mist-nav node scripts/monitor.mjs >> /var/log/mist-monitor.log 2>&1
```

**Windows: Task Scheduler.** Create a monitor task. Set the trigger to every 5 minutes, and choose Start a program:

| Field | Value |
| --- | --- |
| Program/script | Full path of `docker.exe`. In PowerShell: `(Get-Command docker.exe).Source` |
| Add arguments | `compose -f C:\mist\compose.yaml exec -T mist-nav node scripts/monitor.mjs` |
| Start in | Can be left empty. The Compose file path is already after `-f`. Replace it with this machine's `compose.yaml`. If that path contains spaces, wrap the path in double quotes |

After saving, right-click Run. The account that runs the task must be able to reach the Docker engine.

### Three separate checks

The full check already covers the three tasks below. Schedule them separately only when they need different intervals, or when only one of them should run. The form matches the sections above. For a source checkout, replace `npm run monitor` with the command in the table. For Docker, append the task name after `node scripts/monitor.mjs`.

| Task | Source command | Docker task name | Configuration and behavior |
| --- | --- | --- | --- |
| TLS certificates | `npm run monitor:certificates` | `certificates` | An administrator grants certificate permission on the user list. The user adds an HTTPS address and a notification email under certificate monitoring. A status check does not need SMTP. To send expiry reminders, enable and configure SMTP at `/admin` → Site settings → Mail. |
| Site status | `npm run monitor:sites` | `sites` | Turn on "Check this site" in the site editor. It is off by default. Only enabled, non-archived sites are checked, and a site is not checked again for 3 days after the last check. A site is healthy only when every entry returns HTTP 200–399. The task updates status, check time, and the failure reason. It does not send mail. |
| Share-link cleanup | `npm run monitor:note-links` | `note-links` | Deletes expired note share links. It does not contact external sites and does not send mail. |

Source examples:

```bash
npm run monitor:certificates
npm run monitor:sites
npm run monitor:note-links
```

Docker examples:

```bash
docker compose -f /opt/mist/compose.yaml exec -T mist-nav node scripts/monitor.mjs certificates
docker compose -f /opt/mist/compose.yaml exec -T mist-nav node scripts/monitor.mjs sites
docker compose -f /opt/mist/compose.yaml exec -T mist-nav node scripts/monitor.mjs note-links
```

A workable split is certificates once an hour, sites every 5 minutes, and share-link cleanup once a day. Source cron example:

```cron
0 * * * * cd /opt/mist && npm run monitor:certificates >> /var/log/mist-certificates.log 2>&1
*/5 * * * * cd /opt/mist && npm run monitor:sites >> /var/log/mist-sites.log 2>&1
0 3 * * * cd /opt/mist && npm run monitor:note-links >> /var/log/mist-note-links.log 2>&1
```

How to investigate check results and mail failures is in the [operations guide](operations_en.md#check-results-and-mail-reminders).

## 4. Use a prebuilt image

After a push to `main`, GitHub Actions publishes the production image to GitHub Container Registry. The default image for this repository is `ghcr.io/blueice0201/mist-nav:latest`. `latest` is the newest build on the default branch `main`. Pushing a Git tag such as `v1.2.3` also publishes `ghcr.io/blueice0201/mist-nav:1.2.3`. The package page is [GitHub Packages](https://github.com/blueice0201/mist-nav/pkgs/container/mist-nav).

`compose.yaml` already contains the default image address. `MIST_IMAGE` does not need to be set, and `.env` does not need an image address:

```yaml
services:
  mist-nav:
    build: .
    image: ghcr.io/blueice0201/mist-nav:latest
    restart: unless-stopped
    ports:
      - "127.0.0.1:3000:3000"
    environment:
      COOKIE_SECURE: ${COOKIE_SECURE:-false}
    volumes:
      - ${MIST_DATA_PATH:-~/mist-data}:/app/data
```

From the directory that contains `compose.yaml`, run `docker compose up -d`. Compose pulls and runs that image. The container binds `127.0.0.1:3000` on the host by default and mounts `~/mist-data` at `/app/data`, which persists the database, attachments, and server keys. To use another host directory, set `MIST_DATA_PATH` in `.env`. Keep `COOKIE_SECURE=false` for local HTTP. For a site served over HTTPS, set `COOKIE_SECURE` to `true` in `.env`, then run `docker compose up -d --force-recreate`. To update the image, run `docker compose pull && docker compose up -d`.

To pin a release, change the image tag in `compose.yaml` from `latest` to a version, for example `ghcr.io/blueice0201/mist-nav:1.2.3`.

The first visit to `http://127.0.0.1:3000/admin` creates the administrator. Reverse-proxy setup is in the [operations guide](operations_en.md#reverse-proxy). Certificate and site checks are still scheduled on the host. The commands match the Docker Compose subsection of [Enable scheduled checks](#3-enable-scheduled-checks). Point the Compose file path in those commands at this `compose.yaml`.

If `docker pull` is denied, mark the image Public on the Packages page above, or run `docker login ghcr.io` with an account that has `read:packages`.

## 5. Deploy to Cloudflare

A Cloudflare deployment uses OpenNext for Cloudflare. The Worker serves the web UI, the application API, a D1 database, Workers KV attachments, and persistent sessions. Creating resources, migrating data, configuring Secrets, deploying from the dashboard, and the go-live checks are in the [Cloudflare deployment guide](cloudflare_en.md).

### Quick deploy from the dashboard

1. In **Workers & Pages, create an application and choose GitHub / GitLab** to connect the repository. Previews can be turned off.
2. On the create page, fill in the settings below, then start the deploy:

   | Setting | Value |
   | --- | --- |
   | Build command | `npm run build:cloudflare` |
   | Deploy command | `npm run deploy:cloudflare:worker` |
   | Path | `/` |
   | `NODE_VERSION` | `24` (Node version used for the build) |
   | `D1_DATABASE_ID` | D1 database ID |
   | `KV_NAMESPACE_ID` | KV namespace ID |

3. After the deploy succeeds, open **Settings → Variables and Secrets** for that Worker and add the three runtime Secrets below. Generate each one separately. Do not reuse a value, and do not expose them.

   | Secret | Role |
   | --- | --- |
   | `PASSWORD_RESET_KEY` | Encrypts password-recovery data |
   | `SESSION_WRAP_KEY` | Encrypts sign-in sessions |
   | `MAIL_SETTINGS_KEY` | Encrypts mail settings |

   These three keys must not be changed after they are used with production data; otherwise old sessions, password-recovery information, or mail settings may become undecryptable.

4. Add the scheduled check: open **Settings → Cron Triggers** for that Worker. If no trigger is listed, add one manually. Choose a cron expression and enter `0 */6 * * *`. Once added, site checks and expired note-share cleanup run every 6 hours.

Cloudflare limits individual attachments to 20 MB. Node.js / Docker allow up to 50 MB per file, up to 10 files per upload, and 100 MB total.

## 6. Features

| Feature | What is implemented |
| --- | --- |
| Navigation | Nested categories, tags and notes, search, pinning, and a grid / list toggle. One site can store several URL entries (numbered in order) and their click history. |
| Public and archive | Sites are private by default and can be published to visitors who are not signed in. Credentials, authenticators, and click history stay private. Archiving removes a site from the front-end list, search, and monitoring. Restore it from space settings. |
| Credentials and authenticators | Several sites can reference the same account and password. Site TOTP authenticators are managed on their own. Passwords and TOTP secrets are encrypted on the server. |
| Multi-user and account security | Separate personal spaces, sign-in and lockout, optional account TOTP two-step verification, and one-time recovery codes. A site authenticator and Mist sign-in two-step verification do not affect each other. |
| Site and certificate monitoring | Node.js and Docker record site availability, plus the issuer, validity period, and failure reason of TLS certificates. After SMTP is enabled, reminders go out 7, 3, and 1 days before expiry, and again when the certificate has expired. The same tier is sent once for a given certificate and recipient. Cloudflare only checks sites and cleans up share links. TLS certificate checks are disabled there. |
| Memos and notes | Temporary memos can be saved locally, with optional cloud sync. Authorized users can use Markdown notes, archive them, attach files, set an access password, and share links. That password does not encrypt note bodies or attachments on disk. |
| Workspace tools | Open the workspace Tools menu to use browser-based JSON tools (formatting, minification, syntax validation, tree view, field search and extraction, and comparison), encode and decode URL components and form values with the option to preserve the scheme, host, and port, generate random hexadecimal characters, generate AES-256 keys, generate and export RSA key pairs, hash text, and convert between Unix timestamps (seconds or milliseconds) and dates and times in a selected time zone. |
| Admin | `/admin` sets the site title, icon, ICP filing number, registration, SMTP mail, and import/export. It lists users, sites, certificates, and notes, and can sync categories, sites, certificates, and notes to another mist instance, module by module. Accounts can be disabled, permissions and quotas can be changed, and a password can be reset when the account has password-recovery data. |
| Import and export | Under Settings → Import/Export, an administrator can export a user's site credentials and authenticators to Bitwarden-compatible JSON, or import a Bitwarden plaintext JSON into a chosen user space. Imports show a preview of new and skipped items first, with a limit of 8 MB and 5000 items per file. |
| Backup and restore | Personal JSON export and offline restore. Cross-site sync uses a rotatable sync key. The receiving side stores incoming data as new records. Personal JSON does not include memos, notes, or attachments. |
| Interface | Light and dark mode, ten theme palettes, a frosted-glass workspace and background motion (paused when the system requests reduced motion), a phone layout, a custom space profile, and a one-line quotation drawn from the local hitokoto sentence library. Appearance preferences are saved in the current browser. |

Day-to-day procedures are in the [operations guide](operations_en.md). Design tradeoffs are in the [design notes](design_en.md).

## 7. License

The source code, documentation, and configuration in this project are licensed under the [Apache License 2.0](../LICENSE). Copyright 2026 blic (https://github.com/blueice0201).

The hitokoto sentence library in `src/server/data/hitokoto/` comes from [hitokoto-osc/sentences-bundle](https://github.com/hitokoto-osc/sentences-bundle) and is covered separately by the GNU Affero General Public License v3.0. It is outside the Apache 2.0 grant. That directory includes its own `LICENSE` and `README.md`. Redistribution should also keep the `NOTICE` file at the repository root.
