# Database schema and migrations

`baseline.sql` is phase 1: the schema before the site monitor column. It stays
frozen. `schema.sql` is the latest schema used to provision a new database. It
must not contain SQLite-only pragmas or filesystem paths.

Numbered files start at `0002_` and stay consecutive. The loader rejects a
version at or below `0001` and any gap in the sequence, so a new migration is
always the next number after the highest one present.

A new database is created from `schema.sql` and records every numbered
migration as already applied. An existing phase-1 database, or a database that
already has `schema_migrations`, is upgraded by `migrations/0002_*.sql` and
later files. The VPS process does this when it opens SQLite. The Cloudflare
build does it for D1. Adding, renaming, retyping, or dropping a column needs
both the final schema and the next numbered SQL file.

## Local SQLite

Initialize a new database:

```text
npm run db:migrate -- path/to/mist.db
```

The runner creates an empty database from `schema.sql` and records version
`0001` plus every numbered migration. On an existing phase-1 database it
records version `0001`, then applies pending files such as
`0002_site_monitor.sql`. The application uses the same rules when it opens a
SQLite file. Databases older than phase 1 are not upgraded.

## Cloudflare D1

`npm run build:cloudflare` applies this directory to the remote D1 before
compiling. An empty database receives `schema.sql`, baseline version `0001`,
and a record for every numbered migration. A phase-1 database receives the
pending `0002_` files. `schema.sql` is not executed again.

To run the same remote check without compiling the application, call the
migration script directly:

```text
node scripts/migrate-d1.mjs
```

It reads `wrangler.jsonc` for the D1 binding. The binding needs a real
`database_id`, or a `D1_DATABASE_ID` environment variable when the config only
holds a placeholder. Because it talks to the remote database through Wrangler,
Wrangler credentials are required. Do not run the SQLite runner against a D1
binding.

Existing D1 databases created with the deleted historical migration files are
not supported by this migration layout. Initialize a new D1 database from
`schema.sql`.
