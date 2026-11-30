# Mist operations guide

[简体中文](operations.md) | English

This guide covers production deployment, the data directory, backup and restore, reverse proxies, background checks, and common failures. Mist is designed as a **single-instance self-hosted** app: one web process uses one SQLite database. Several web replicas cannot share sessions.

## 1. Checks before deployment

### Runtime requirements

- Node.js 24, when running from source.
- Docker Engine and Docker Compose. A Docker deployment needs only Docker.
- A persistent data directory that the process can read and write.
- If certificate mail reminders are enabled, the container or the host must be able to reach the SMTP server.
- If external sites are checked, the server must be able to resolve DNS and reach HTTP(S) targets.

### Recommended production layout

```text
Browser -- HTTPS --> Nginx / Caddy -- http://127.0.0.1:3000 --> Mist web container
                                                              |
                                                              +--> SQLite + attachments (/app/data)
```

Do not expose the SQLite file or the attachments directory to the public internet. The application port binds to the host loopback address by default, which fits a reverse proxy.

## 2. Docker Compose deployment

From the project root:

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f mist
```

The current Compose configuration:

- Builds a Node.js 24 production image.
- Starts the Next.js standalone server as a non-root user.
- Forwards the host's `127.0.0.1:3000` to port `3000` in the container.
- Mounts the host directory `~/mist-data` at `/app/data`. `MIST_DATA_PATH` changes the host data directory.
- Restarts the service after the container stops or the host reboots, unless it was stopped by hand.

For the first setup, open the app only on the machine itself or inside a controlled network:

```text
http://127.0.0.1:3000/admin
```

Create the administrator, then configure the domain and the public reverse proxy.

### HTTPS

Set this in the project directory's `.env`:

```env
COOKIE_SECURE=true
```

Then recreate the container:

```bash
docker compose up -d --force-recreate
```

`compose.yaml` defaults `COOKIE_SECURE` to `false`, which fits local HTTP. A production HTTPS deployment must set it to `true`.

### Compose environment variables

The image uses these paths:

```text
DATABASE_PATH=/app/data/mist.db
ATTACHMENTS_PATH=/app/data/attachments
```

Compose currently passes `COOKIE_SECURE` explicitly. To change the database or attachments directory, or to allow checks of private-network targets, pass the variables in `compose.yaml`:

```yaml
services:
  mist:
    environment:
      COOKIE_SECURE: ${COOKIE_SECURE:-false}
      DATABASE_PATH: ${DATABASE_PATH:-/app/data/mist.db}
      ATTACHMENTS_PATH: ${ATTACHMENTS_PATH:-/app/data/attachments}
      MONITOR_ALLOW_PRIVATE_NETWORK: ${MONITOR_ALLOW_PRIVATE_NETWORK:-false}
```

Setting `DATABASE_PATH` or `MONITOR_ALLOW_PRIVATE_NETWORK` only in the host `.env` does not pass them into the container, unless Compose `environment` declares the variable.

## Reverse proxy

The app listens on `0.0.0.0:3000` inside the container. Compose publishes that port only as `127.0.0.1:3000` on the host. A minimal Nginx config:

```nginx
server {
    listen 443 ssl;
    server_name nav.example.com;
    # Note sync uploads each body and attachment as its own request. One request stays within 32MB.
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

Also do all of the following:

1. Point the domain at the server in DNS.
2. Open only the necessary ports 80 and 443 on the firewall.
3. Renew the certificate automatically.
4. Set `COOKIE_SECURE=true` in `.env`.
5. After a proxy change, check `docker compose logs -f mist`.

To publish the application port directly, without a reverse proxy, change the Compose ports to:

```yaml
ports:
  - "3000:3000"
```

That is only for a controlled private network. Do not use it on the public internet.

## 4. Data directory, backup, and restore

### What is persisted

`/app/data` contains, by default:

```text
mist.db                 SQLite database
mist.db-wal             SQLite WAL file (may exist while the process is running)
mist.db-shm             SQLite shared-memory file (may exist while the process is running)
attachments/            Attachments for notes
keys/                   Server key directory
  .mail-key             Key that encrypts the SMTP password
  .password-reset-key   Key used for password recovery
```

`.mail-key` and `.password-reset-key` in `keys/` must be kept with the database. Older versions stored them in the database directory itself. Without those files, a saved SMTP password may be undecryptable, and administrator password recovery may be unavailable.

### Back up the host directory

The default data directory on the host is `~/mist-data`. If `.env` sets `MIST_DATA_PATH`, that directory is the one to back up. After stopping the service, archive the host directory directly:

```bash
docker compose stop
tar czf /opt/backups/mist-data-$(date +%F).tar.gz -C "$HOME/mist-data" .
docker compose start
```

If the directory is customized, replace `$HOME/mist-data` with the real `MIST_DATA_PATH`. On Windows, copy the directory with File Explorer, PowerShell, or another backup tool.

The current setup uses a bind mount. It does not create a Docker named volume called `mist-data`. Do not look for application data with `docker volume`. Do not clean the environment with the command below unless the data is no longer needed:

```bash
docker compose down -v
```

A bind-mounted directory is not deleted by `docker compose down -v`. Avoid that command anyway, so other Compose resources are not removed by mistake.

### In-app data sync

`/admin` → Site settings → **Data sync** writes the current administrator account's categories, sites, certificates, and notes into another mist instance. VPS, Docker, and Cloudflare use the same HTTPS API.

- **Receive.** Generate a sync key on the destination site. The key is shown once. After rotation the old key stops working immediately, and the key can also be disabled. Data written with that key lands in the account that generated it.
- **Send.** Enter the other site's address and its sync key. After the connection test, select data by the three modules. Categories and sites include account passwords and authenticators. Certificates include only the name, address, and notification email. Notes include the body and attachments up to 20 MB.
- **How records are stored.** The receiver assigns a new id to each record and re-encrypts passwords and authenticators for the receiving account. Existing data is left as it is. Syncing the same item again saves another copy. A note's access password is not transferred. Note attachments are written as new attachment records and files.
- **System version.** VPS, Docker, and Cloudflare share the system version built into the program. The receiver checks the version in the request before the handshake and before every write, including note attachments. A missing, invalid, or different version is rejected, and nothing is written.
- Public addresses must use HTTPS. Localhost, a LAN address, and a Docker-internal service name may use HTTP. The sending process must be able to reach the other address.
- One note-attachment request stays within 32 MB. The reverse proxy's `client_max_body_size` must cover that limit.

### Personal JSON export

After sign-in, personal export produces JSON. It fits a personal data move or an offline restore. It does not include:

- Memos.
- Notes.
- Attachments.
- Server keys.

A full-site move backs up all of `/app/data`. Personal JSON is not enough.

### JSON restore

The offline restore command is:

```bash
node scripts/restore.mjs <mist-backup.json> <new-vault.db>
```

The restore script writes a new database file. It does not overwrite an existing file. After restore, point `DATABASE_PATH` at the new file, and restore the matching server keys into the database directory. The Docker runtime image copies only the monitor scripts. Run this offline restore from a source checkout with a full Node.js dependency install. Do not assume the production standalone image contains every restore tool.

## Site administration

### First-time setup

The first visit to `/admin` creates the administrator. After that, registration is off by default. An administrator can configure:

- Site title, icon, and description.
- Whether registration is open.
- Email verification for registration.
- SMTP mail.
- Whether a user is enabled.
- Certificate-monitoring permission.
- Note permission and per-user quota.
- User password reset.

### Database schema

On startup the app creates the current schema in an empty database. Phase 1 is the schema from before the site check column. Startup runs `migrations/0002_` and later scripts to bring a phase-1 or newer database up to the current schema. Existing rows receive the defaults in those scripts. Older databases, missing tables, and other mismatches are left unchanged, and the app refuses to start.

When the schema is incompatible, work in this order:

1. Confirm that `DATABASE_PATH` points at the intended file.
2. Restore a supported JSON backup into a new database.
3. Or create a new database with the current version, then move data as needed.
4. Do not delete the production database. Copy it and keep the original.

The directories that hold the SQLite database, attachments, and keys must be readable and writable by the user that runs the process. In Docker the app runs as the `node` user inside the container. When a host directory is mounted, check that directory's permissions.

### Single-instance limit

The current session, and some short-lived authentication state, live in the web process memory. Therefore:

- Do not run more than one `mist` replica.
- Do not mount more than one container on the same SQLite data directory.
- Restarting the container invalidates existing sign-in sessions.
- Horizontal scaling needs a shared session store and a database suited to multiple instances first.

## 6. Scheduled checks

Starting the web service does not run checks. Scheduled tasks use the full check. Each run is a single round, started by an external scheduler. One round checks TLS certificates, then site status, then deletes expired note share links. A failure in one step does not stop the other two. This section applies to Node.js and Docker. A Cloudflare deployment uses Worker Cron for site checks and expired share-link cleanup. TLS certificate checks are disabled there.

### Docker Compose

Run one round by hand and confirm the log looks right:

```bash
docker compose exec -T mist node scripts/monitor.mjs
```

Linux cron example, one round every 5 minutes:

```cron
*/5 * * * * cd /opt/mist && docker compose exec -T mist node scripts/monitor.mjs >> /var/log/mist-monitor.log 2>&1
```

### Running from source

When running from source, build first:

```bash
npm run build
```

Then run:

```bash
npm run monitor
```

Tasks of the same kind take a database lock so they do not overlap. If a site is edited or archived while a task is running, the old check result is discarded so it does not overwrite the new configuration.

### Three separate checks

Add a task name after the full-check command when the tasks need different intervals, or when only one of them should run. From source the commands are `npm run monitor:certificates`, `npm run monitor:sites`, and `npm run monitor:note-links`. In Docker they are `node scripts/monitor.mjs certificates`, `sites`, and `note-links`.

### Private-network checks

Checks of private, loopback, reserved, and documentation addresses are refused by default, so the checker cannot be used as an SSRF entry. Set the following only when the target really belongs to a trusted internal network:

```env
MONITOR_ALLOW_PRIVATE_NETWORK=true
```

In Docker this variable must also be passed into the container. After it is enabled, limit admin access, and do not let untrusted users add check targets freely.

## 7. Mail reminders

Mail is configured under site settings at `/admin`. The SMTP password is not stored in plaintext. It is encrypted with `.mail-key` under `keys/` in the database directory.

Certificate expiry reminders are sent only on Node.js and Docker deployments. A Cloudflare deployment has certificate checks disabled and does not send this mail.

A certificate reminder is sent only when all of the following are true:

- The user has certificate-monitoring permission.
- The certificate has a notification email.
- Mail is enabled in the admin settings and SMTP is valid.
- The host or the container can connect to the SMTP service.

The reminder tiers are:

- 7 days left.
- 3 days left.
- 1 day left.
- Expired.

The same certificate, recipient, and tier are not sent twice. A failed send does not block the certificate status update. The next check tries again.

## Check results and mail reminders

### Site status failures

Turn on "Check this site" in the site editor. It is off by default. Only enabled, non-archived sites are checked, and a site is not checked again for 3 days after the last check. A site entry is healthy only when it returns HTTP `200–399`. These cases are recorded as failures:

- DNS lookup failed or timed out.
- The HTTP(S) connection failed.
- The status code is `400` or higher.
- More than 5 redirects.
- The target resolved to a private or reserved address.
- TLS verification or hostname matching failed.

Investigate in this order:

```bash
docker compose ps
docker compose logs --tail=200 mist
docker compose exec -T mist node scripts/monitor.mjs sites
```

Then check the site's latest check time and failure reason on the page.

### Certificate status failures

Certificate checks read the certificate from the TLS handshake and record the issuer, validity period, fingerprint, and validation errors. When a certificate check fails, an expiry reminder is not sent from an older validity period, so a network failure does not become a false alarm.

Run it by hand:

```bash
docker compose exec -T mist node scripts/monitor.mjs certificates
```

Check in particular:

- The URL is `https://`.
- DNS resolves to the right server.
- SMTP is enabled.
- The notification email is filled in.
- The container can reach the external network.

## 9. Common failures

### The container exits in a loop

```bash
docker compose logs --tail=200 mist
```

Look for:

- A wrong database path or permissions.
- An incompatible SQLite schema.
- An incomplete standalone build.
- A port already in use.

### Sign-in does not stick

Confirm:

- `COOKIE_SECURE=true` is set when the site is served over HTTPS.
- The reverse proxy forwards `Host` and `X-Forwarded-Proto`.
- More than one web replica is not in use.
- The browser is not blocking the secure cookie.

### The SMTP password cannot be used

Confirm that `.mail-key` under `keys/` in the database directory is still the original file. Older versions stored it beside the database. Do not replace it with an empty file or a newly generated key.

### Password recovery fails

Confirm that `.password-reset-key` under `keys/` in the database directory exists. Older versions stored it beside the database. When an existing account depends on that key, the app does not silently generate a new one, because the old data would then be unrecoverable.

### Upgrading the container

After pulling new code, rebuild:

```bash
git pull
docker compose up -d --build
docker compose logs -f mist
```

Back up `/app/data` before upgrading. Startup automatically upgrades a phase-1 or newer database to the current schema. Older databases are not converted.

## 10. Daily checklist

- [ ] `docker compose ps` shows the service running.
- [ ] The latest database and attachment backup can be read.
- [ ] `.mail-key` and `.password-reset-key` in `keys/` are included in the backup.
- [ ] Sync keys are stored only in a trusted place. After rotation, the old key can no longer write.
- [ ] Production HTTPS has `COOKIE_SECURE=true`.
- [ ] The certificate and site check tasks are running.
- [ ] Site checks have no unexpected private-network targets.
- [ ] An SMTP test message can be sent.
- [ ] Container logs are not accumulating errors.
- [ ] More than one web replica is not running.
