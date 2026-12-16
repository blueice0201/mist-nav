# Mist design notes

[简体中文](design.md) | English

This document records the architecture, data boundaries, and main design tradeoffs of the current version. It describes what is already implemented or explicitly constrained.

## 1. Product

Mist is a self-hosted, multi-user navigation page and credential vault. Around one private space it provides:

- Categories, tags, search, and URL entries.
- Credentials and site TOTP.
- Site availability checks and TLS certificate checks.
- Markdown notes, memos, and attachments.
- Multiple users, an admin area, and account security.

The first goal is that a person or a small team can run it on their own server. The operator controls the data. The app does not depend on a third-party cloud database or a browser extension.

## 2. Architecture

```text
Browser
  |
  | HTTP(S) + JSON / multipart
  v
Next.js App Router
  |
  +-- Route Handlers: sign-in, authorization, application API, file upload and download
  |
  +-- Node.js services: crypto, better-sqlite3, Nodemailer, network checks
  |
  +-- SQLite: Drizzle ORM + better-sqlite3
  |
  +-- Disk: attachments, mail key, password-recovery key
```

The UI uses React, Tailwind CSS, Radix UI, and the Next.js App Router. Server APIs live in dynamic routes and dispatch by request path to authentication, the personal space, sites, credentials, notes, admin, and monitoring.

The production build uses Next.js `output: "standalone"`. The Docker runtime carries the standalone server, static assets, public assets, and the files the check tasks need.

## 3. Why SQLite

The project uses SQLite rather than a separate database service because:

1. A single-machine self-hosted install stays simple. There is no database container to maintain.
2. SQLite is backed up together with the attachments directory, so moving the data stays cheap.
3. `better-sqlite3` is enough for this project's mostly-read administrative workload.
4. An offline restore script can work on the database file directly.

The database connection uses:

- Foreign-key constraints.
- `busy_timeout`.
- WAL journal mode.
- Database triggers that enforce quota and business constraints.
- A database lock that keeps two checks of the same kind from running at once.

SQLite also sets a clear limit. The project fits one instance. Several web replicas should not write the same database at the same time.

## 4. Data boundaries

### What lives in the database

SQLite stores:

- Users, roles, and account state.
- Categories, sites, tags, and URL entries.
- Credential ciphertext and the references to it.
- Site TOTP ciphertext.
- Site click history.
- Certificate status and check results.
- Memos, notes, and attachment metadata.
- Site settings, SMTP configuration, and check locks.

### What lives on disk

Disk stores:

- Attachment bytes.
- The `keys/` directory:
  - `.mail-key`, the key that encrypts the SMTP password.
  - `.password-reset-key`, the key used for password recovery.
- SQLite WAL and shared-memory files.

The database and these files are one set. Copying the database without the attachments or the server keys is not a complete move.

## 5. Authentication and encryption

### Sign-in and sessions

A user password and a random salt go through scrypt and produce:

- A verifier used to check the password.
- A session key used to decrypt credentials for the current session.

The sign-in session is kept in the web process memory. The cookie stores only a random session token. A session has an idle timeout and an absolute expiry. Sign-out or expiry clears the session key.

If the database leaks, this does not hand over the user's plaintext password or plaintext credentials. The cost is that a container restart clears sessions, and multiple replicas need a shared session store before they can work.

### Credentials and TOTP

Sensitive values such as site passwords and account TOTP are encrypted on the server with the current session key. The database stores ciphertext and the reference context it needs. A public site exposes only the site information that is allowed to be public. Credentials, TOTP, and click history stay private.

### SMTP password

The background check task must be able to use the SMTP password, so it cannot depend only on a signed-in user's session key. It is encrypted with `.mail-key` under `keys/` in the database directory. The server generates that key and stores it as its own file. It has to be part of the backup.

### Password recovery

Password recovery uses a separate `.password-reset-key`, stored in `keys/` under the database directory. That key is not included in a personal JSON export. It wraps the key derived from the user password. If the key is missing, the app refuses to silently generate a new one for an existing account. Otherwise recovery could look successful while the old data stays undecryptable.

## 6. Access control

There are three main permission layers:

1. **Signed-out visitors** can see only sites that are public and not archived.
2. **Ordinary users** can use their own sites, credentials, and notes, plus certificate monitoring and the notes permission an administrator has granted.
3. **Administrators** manage site settings, user permissions, account state, sites, certificates, and notes.

Sites are private by default. An archived site leaves the front-end list, search, and monitoring, and the user can restore it.

A note can have an access password. The note body and attachments are still stored as server files. The access password controls whether the application will read them. **It is not disk encryption.**

## 7. Check design

### Site checks

A site check runs one round, started by an external scheduler. It checks only non-archived sites whose monitoring switch is on (`monitor = 1`). The switch defaults to off. A site is not checked again for 3 days after its last check. Every URL entry of a selected site is checked:

- The HTTP status must be `200–399`.
- At most 5 redirects are followed.
- DNS lookup has a timeout.
- The network request has a timeout.
- Private, loopback, reserved, and documentation addresses are refused by default.

The target address is resolved and validated before the connection is pinned to that verified IP. The original Host and SNI are kept. That lowers the risk of DNS rebinding and SSRF.

### Certificate checks

A certificate check reads the peer certificate from TLS and records:

- Issuer.
- Not-before time.
- Not-after time.
- SHA-256 fingerprint.
- Hostname mismatch and certificate-chain errors.

Reminders go out 7 days, 3 days, and 1 day before expiry, and again after expiry. The same certificate, recipient, and tier are sent once. Results are stored in the database so the next task can continue from them.

Certificate checks run only on Node.js and Docker deployments. A Cloudflare deployment disables this feature. The scheduled task does not include certificates, the manual check API rejects the request, the page has no immediate-check action, and expiry reminders are not sent. Site availability checks and expired share-link cleanup still run on Worker Cron.

### Task locks

Site tasks and certificate tasks each use their own lock row in the database. A lock has a token and an expiry, and the running task renews it. That keeps two cron jobs, two manual commands, or a retry from processing the same kind of data at once.

## 8. Storage quota and attachments

Memos, notes, and attachments share a per-user quota. A database trigger maintains `storage_used_bytes` and adjusts usage by the real byte count on insert, update, and delete.

Attachments use:

- Metadata in the database.
- Bytes on the filesystem.
- A date directory and a random UUID.
- File permissions limited to the server user.
- Cleanup of temporary files when an upload fails.

The current implementation limits one note attachment to 50 MB and one upload batch to 100 MB. The quota check applies to both the body and the attachments. A production deployment needs persistent storage and backups for the attachments directory.

## 9. Deployment tradeoffs

### Docker

The Docker image uses a three-stage build: install dependencies, build Next.js, then a small runtime stage. Build tools stay in the builder, and the runtime container starts as a non-root user.

Compose binds only `127.0.0.1:3000` by default and leaves TLS and the public entry to a reverse proxy on the host. SQLite, attachments, and server keys are stored in a Docker volume.

### Single instance

There is no Redis, external database, or shared session store. That keeps self-hosting simple. The cost is:

- The web service cannot scale out.
- Sessions are not shared across processes.
- The SQLite data directory cannot be used by several independent instances at once.
- Check tasks are scheduled on the host, not by a built-in queue.

### Cloudflare

A Cloudflare deployment uses Workers, D1, and Workers KV. Worker Cron runs site availability checks and deletes expired note share links. TLS certificate checks are disabled there. A Worker cannot read peer-certificate details the way Node.js `tls` can, and the project does not call an external certificate service.

## 10. Backup and restore tradeoffs

Personal JSON export fits a per-user move. It deliberately omits notes, attachments, and server keys. A complete site move backs up all of the following together:

```text
SQLite database
attachments directory
keys/ directory (.mail-key, .password-reset-key)
```

An administrator can generate and rotate a sync key in the admin area, then push the current account's categories, sites, certificates, and notes to another mist instance, one record at a time. The receiver stores each record as new data and re-encrypts passwords and authenticators with the receiving account's key. Accounts, sessions, site settings, and server keys are outside the sync.

The restore script writes a new SQLite file. It does not overwrite an existing database. That lowers the chance of destroying the original data by mistake. After restore, the process has to point at the new database path, and the matching server keys have to be back under `keys/` in the database directory. Older versions stored those keys beside the database.

## 11. Current non-goals

This version explicitly does not include:

- A multi-replica web cluster.
- An online database migration framework.
- TLS certificate checks on a Cloudflare deployment.
- A browser extension.

## 12. Later directions

A larger deployment would need these redesigned first:

1. Shared sessions and short-lived authentication state.
2. A server database such as PostgreSQL.
3. Object storage or a separate attachment service.
4. A background job queue and central scheduling.
5. Database version migrations and rollback.
6. Health checks, metrics, and structured logs.
7. Finer tenant isolation and an audit log.

Those changes give up the simplicity of the current single-machine deploy. They should follow real scale and reliability needs, rather than adding complex dependencies only for the sake of scaling.
