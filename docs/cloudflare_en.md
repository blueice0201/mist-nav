# Cloudflare deployment guide

[简体中文](cloudflare.md) | English

This guide deploys Mist to Cloudflare Workers, with D1 for application data and Workers KV for attachment objects. A Cloudflare deployment does not use local SQLite or attachments on a server disk.

## 1. Architecture and limits

The Cloudflare Worker serves:

- The Next.js web UI and Route Handlers.
- APIs for sign-in, authorization, sites, categories, credentials, TOTP, notes, and memos.
- The D1 database.
- Workers KV upload, preview, download, and delete for attachments.
- Persistent sessions, the password-recovery key, and application encryption keys.
- Mail through an HTTP mail API.

Workers KV attachment limits:

- On Cloudflare, one attachment is at most 20 MB.
- Attachments still follow the application limits of 100 MB total and 10 files.
- KV is eventually consistent. For a short time after a write or delete, a different edge location may read the old value.
- Each attachment body and its metadata are stored as separate KV keys. The application keeps the two in step.

Worker Cron (default `0 */6 * * *`) runs, on Cloudflare:

- Site availability checks.
- Cleanup of expired note share links.

TLS certificate checks are disabled on a Cloudflare deployment. The Worker does not read the peer certificate's issuer, validity period, or fingerprint. The page has no "check now" action, and expiry reminders are not sent. The certificate name, address, and notification email can still be saved. Use a Node.js or Docker deployment when certificate expiry reminders are required.

## 2. Prerequisites

1. A Cloudflare account with access to Workers, D1, and Workers KV.
2. A GitHub or GitLab repository, for dashboard deployment.
3. Node.js 24 and npm on the machine used for local work.
4. `npm ci` already run in the project root.
5. A D1 database and a KV namespace ready.

Do not commit `.env.local`, database files, the attachments directory, or Workers Secrets.

## 3. Create Cloudflare resources

### 3.1 Create D1

In the Dashboard, open **Workers & Pages → D1 SQL Database → Create database**. `mist-nav` is a good database name. Record the Database ID.

Or, from the project root:

```bash
npx wrangler d1 create mist-nav
```

### 3.2 Create a Workers KV namespace

Run:

```bash
npx wrangler kv namespace create ATTACHMENTS_KV
```

Record the namespace ID from the command output. Production uses that ID. Do not use a preview namespace ID as the production ID.

## 4. Prepare the Wrangler config

The repository commits `wrangler.example.jsonc`, which has no real resource IDs. The real `wrangler.jsonc` is in `.gitignore`. If that file is already in the project root, the build uses it. If it is absent, the build script writes a temporary config from `D1_DATABASE_ID` and `KV_NAMESPACE_ID`, and deletes it after deploy.

For a dashboard deployment, set the build variables, the Node.js version, and the three runtime secrets in Cloudflare together. Where to enter them, how to generate them, and what each one does are in section 7.3. The build script reads only:

```text
D1_DATABASE_ID=<your D1 database ID>
KV_NAMESPACE_ID=<your KV namespace ID>
```

Before the first local deploy, the template can also be copied.

PowerShell:

```powershell
Copy-Item wrangler.example.jsonc wrangler.jsonc
```

Linux and macOS:

```bash
cp wrangler.example.jsonc wrangler.jsonc
```

Then edit the local `wrangler.jsonc` and replace the placeholders with the real D1 Database ID and the production KV Namespace ID:

```json
"d1_databases": [
  {
    "binding": "DB",
    "database_name": "mist-nav",
    "database_id": "<your D1 database ID>"
  }
],
"kv_namespaces": [
  {
    "binding": "ATTACHMENTS_KV",
    "id": "<your KV namespace ID>"
  }
]
```

Keep these binding names:

```text
DB
ATTACHMENTS_KV
```

Keep these Cloudflare variables:

```json
"DEPLOY_TARGET": "cloudflare",
"DATABASE_DRIVER": "d1",
"STORAGE_DRIVER": "kv",
"KEY_DRIVER": "cloudflare",
"MAIL_DRIVER": "cloudflare"
```

## 5. Initialize D1

`npm run build:cloudflare` checks the remote D1 before compiling. A separate `wrangler d1 execute` is not required.

- An empty database imports `migrations/schema.sql` and records the baseline plus the migrations already included in that schema.
- A phase-1 database, and a database that already has migration records, runs `migrations/0002_*.sql` files that have not been applied.
- An older table layout stops the build. Create a new D1 database, then deploy.

Phase 1 is frozen in `migrations/baseline.sql`. It is the schema from before the site check column. `migrations/schema.sql` is the latest schema used for a new database. Each later column addition, change, or removal updates the final schema and adds the next `migrations/0002_*.sql`. The next build runs those scripts on the existing D1 database. A D1 database created with the old split migrations is no longer compatible and needs a new database.

The build environment must be able to reach the Cloudflare API. A dashboard build uses the credentials Cloudflare injects. A local build uses a signed-in Wrangler. Those credentials need edit access to the target D1 database.

## 6. Configure Workers Secrets

`PASSWORD_RESET_KEY`, `SESSION_WRAP_KEY`, and `MAIL_SETTINGS_KEY` are Worker runtime Secrets. The "variable name / variable value" fields on the create-application page exist only while the build command runs. Incoming requests cannot read them. The generate commands and where to enter the values are in section 7.3.

Do not replace the three encryption keys once they have been used for production data. Old sessions, password-recovery data, or mail settings may then be undecryptable.

## 7. Deploy from the Cloudflare dashboard

### 7.1 Push the code

Confirm these paths are committed:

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

Do not commit:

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

Commit `wrangler.example.jsonc`, `scripts/ensure-wrangler-config.mjs`, and `scripts/deploy-cloudflare.mjs`. Do not commit a local or build-generated `wrangler.jsonc` that contains real resource IDs, and do not commit secrets from `.dev.vars`. For a Git deployment from the Cloudflare Dashboard, set the build variables, the Node.js version, and the three runtime Secrets as in section 7.3, and add D1 and KV bindings of the same names under the Worker's Settings → Bindings. The build script writes a temporary config when it needs one.

### 7.2 Connect the Git repository

In the Cloudflare Dashboard:

1. Open **Workers & Pages**.
2. Click **Create application**.
3. Choose **GitHub** or **GitLab**.
4. Authorize Cloudflare.
5. Choose the repository and the deploy branch.
6. Set the Worker name to `mist-nav`.
7. Set the project root to `/`.

Choose a Worker build triggered by the Git repository. Do not choose a static-export flow.

### 7.3 Configure build variables, the Node.js version, and runtime secrets

The create-application page has one pair of "variable name / variable value" fields. Those are build variables. They exist only while the build command runs. Checking "encrypt" only hides the value from the build log. It does not turn the value into a Worker runtime secret.

Fill in this page as follows:

| Setting | Where in the UI | Value |
| --- | --- | --- |
| Path | Advanced settings | `/` |
| Build command | Create and deploy | `npm run build:cloudflare` |
| Deploy command | Create and deploy | `npm run deploy:cloudflare:worker` |
| Preview command | Create and deploy | `npx wrangler preview` |
| Node.js version, or the build variable `NODE_VERSION` | The version next to the build command, or the variable fields below | `24` |
| `D1_DATABASE_ID` | Variable name / variable value | The D1 Database ID from section 3.1 |
| `KV_NAMESPACE_ID` | Variable name / variable value | The production KV Namespace ID from section 3.2 |

`.node-version` and `.nvmrc` in the repository root both contain `24`, and Cloudflare installs that Node.js version. Without those files, the build system reads `"node": "4.x || >=6.0.0"` from `node-fetch` in `package-lock.json` and resolves `4.x` to the newest Node 4 release, `4.9.1`. That release ships npm 2.15.11, which does not implement the automatic `npm clean-install`. The log stops at npm's usage text and reports `Failed: error occurred while installing tools or dependencies`.

The `NODE_VERSION` build variable overrides the version files. If the log still shows `nodejs@4.9.1`, set `NODE_VERSION` to `24` under **Settings → Build → Build variables**, or delete that variable.

Do not put `PASSWORD_RESET_KEY`, `SESSION_WRAP_KEY`, or `MAIL_SETTINGS_KEY` in those variable fields. Creating an administrator and signing in read the Worker runtime environment. They cannot read build variables. If `PASSWORD_RESET_KEY` is missing, the user row may already be written while `password_reset_key` is still an empty string, and later requests return 500.

If the UI has only one command field:

```bash
npm run build:cloudflare && npm run deploy:cloudflare:worker
```

Do not use `npm run build` or `npm start`. A normal build produces the Node.js standalone output, not a Worker.

Enter the three runtime secrets after the Worker has been created. Open **Workers & Pages → mist-nav → Settings → Variables and Secrets**, click **Add**, and choose the type **Secret**. Do not choose a plaintext Variable.

Generate a fresh 32-byte key for each Secret. Do not reuse the three outputs, and do not commit them.

PowerShell:

```powershell
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
[Convert]::ToHexString($bytes).ToLower()
```

Linux and macOS:

```bash
openssl rand -hex 32
```

Paste each of the three outputs into the matching Secret:

| Secret | Role |
| --- | --- |
| `PASSWORD_RESET_KEY` | Encrypts password-recovery data. Read when the administrator is created |
| `SESSION_WRAP_KEY` | Encrypts the sign-in session. Read when signing in after the administrator is created |
| `MAIL_SETTINGS_KEY` | Encrypts mail settings |

After saving, Cloudflare publishes the Worker with the new Secrets. `PASSWORD_RESET_KEY` and `SESSION_WRAP_KEY` must already be saved before an administrator is created. If mail is enabled, add these on the same page:

```text
MAIL_API_URL
MAIL_API_TOKEN
MAIL_FROM
```

Without the Dashboard, Wrangler can write the same keys from the project root. The command waits for a paste. Press Enter after pasting:

```powershell
npx wrangler secret put PASSWORD_RESET_KEY
npx wrangler secret put SESSION_WRAP_KEY
npx wrangler secret put MAIL_SETTINGS_KEY
```

Local `wrangler dev` does not read the live Secrets. For a preview, put the same three lines in `.dev.vars` in the project root. See section 9.

Do not replace the three encryption keys once they have been used for production data. Old sessions, password-recovery data, or mail settings may then be undecryptable.

### 7.4 Confirm the bindings

Confirm the Worker has:

```text
D1 binding: DB
KV binding: ATTACHMENTS_KV
```

The binding names must match the local `wrangler.jsonc` or the Dashboard configuration exactly.

### 7.5 First deploy

Click **Save and Deploy**. Cloudflare installs dependencies, runs `npm run build:cloudflare`, builds the OpenNext Worker, and publishes it.

Check the following in order after deploy. Do not create an administrator before the three Secrets from section 7.3 are saved:

1. The home page and static assets.
2. `/api/session`.
3. The first administrator at `/admin`.
4. Sign-in, and the session after a refresh.
5. A new note with an attachment under 20 MB.
6. An attachment over 20 MB, which should return 413.
7. Attachment preview, download, Range requests, and delete.
8. A memo attachment upload.
9. Password recovery and mail, if they are configured.

## 8. Later updates

For an ordinary code update:

```bash
git add .
git commit -m "update"
git push
```

Once Git is connected, a push to the configured branch starts a deploy.

Later schema changes go in the next `migrations/0002_*.sql` and also update `migrations/schema.sql` plus the VPS table definition. After the push, the next build runs scripts that have not yet been applied to the existing D1 database.

## 9. Local Cloudflare build and preview

```bash
npm ci
npm run build:cloudflare
npm run preview:cloudflare
```

A successful build produces:

```text
.open-next/worker.js
.open-next/assets/
```

If there is no local `wrangler.jsonc` before preview, set `D1_DATABASE_ID` and `KV_NAMESPACE_ID`. The build script writes a temporary config. If `wrangler.jsonc` is already present, that file is used.

A local preview does not read Secrets stored on Cloudflare. Put the three keys from section 7.3 into `.dev.vars` in the project root, one per line, with the same names as production:

```text
PASSWORD_RESET_KEY=<generated 64-character hex key>
SESSION_WRAP_KEY=<a second generated 64-character hex key>
MAIL_SETTINGS_KEY=<a third generated 64-character hex key>
```

`.dev.vars` is in `.gitignore`. Do not commit it.

## 10. Common questions

### Missing `ATTACHMENTS_KV`

Check:

- `kv_namespaces` exists in the local `wrangler.jsonc`.
- The binding is named `ATTACHMENTS_KV`.
- The namespace ID is the real production ID.
- The Dashboard has a KV binding of the same name.

### Uploads over 20 MB

This limit is expected in Cloudflare mode. After the form is parsed, the application returns 413 and does not write the oversized file to KV.

### An attachment cannot be read immediately after upload

Workers KV is eventually consistent. On delete, the application removes both the body key and the metadata key. If an edge location briefly reads the old state, retry a little later.

### Site checks are not updating

Site checks run on Worker Cron, one round every 6 hours by default. A separate Node.js task is not required. If the status stays pending for a long time, confirm in the Dashboard Cron Triggers that `0 */6 * * *` is published, and read that `scheduled` invocation in the Worker logs.

TLS certificate checks are disabled on a Cloudflare deployment. The certificate page does not show "check now". The check API returns “Cloudflare 部署已禁用证书检测” (certificate checks are disabled on this deployment). That string is the application response, not a missing scheduled task.
