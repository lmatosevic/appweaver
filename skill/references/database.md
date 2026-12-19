# Database

The database module exposes a thin abstraction over the underlying database client. The default implementation
wraps [Prisma](https://www.prisma.io/) and is registered under the abstract `Database` class. The framework connects on
startup and disconnects on shutdown automatically. An unreachable database never fails the startup: the connection is
checked with a `SELECT 1`, the failure is logged as an error, and the next query connects again with a new client.

## Injecting the client

A project scaffolded with the `data` module exports the typed client from `database/client.ts`, imported as
`@db/client`:

```ts
import { injectDatabaseClient } from '@appweaver/core';
import { PrismaClient } from '@db/client/client';

export const db = injectDatabaseClient<PrismaClient>();

export default db;
```

#### `injectDatabaseClient<T>()`

Returns the client of the `Database` definition, typed by `T` (the generated `PrismaClient`). The client is resolved
from the application context on every member access rather than when `injectDatabaseClient` is called, so it can be
created at the top level of a module that is imported before the application is created, i.e. by a test file, and it
always reaches the database of the current application. Accessing a member before the application is created throws,
as `inject(Database)` does.

```ts
import db from '@db/client';

const users = await db.user.findMany({ where: { enabled: true } });
```

#### `db.client<T>()`

Returns the underlying database client cast to type `T`. For the default Prisma provider `T` is `PrismaClient`. The
client runs its queries in the current transaction, so a client resolved once at startup still joins one.

```ts
const users = await client.user.findMany({ where: { active: true } });
```

#### `db.connect()`

Opens the database connection, throwing when it fails. Called by the framework during `onInit`, which logs the failure
instead of throwing.

#### `db.disconnect()`

Closes the database connection. Called automatically by the framework during `onDestroy`.

#### `db.checkHealth()`

Returns a `HealthCheckResult`. Executes a lightweight `SELECT 1` query to verify the connection.

## Transactions

`runTransaction` runs a function in one transaction. Every resource service call and client query made inside it
commits together when it resolves, and an error thrown out of it rolls everything back and is rethrown unchanged. An
error caught inside the function does not roll back.

```ts
import { afterCommit, injectService } from '@appweaver/core';
import { runTransaction } from '@appweaver/data';
import { Prisma } from '@db/client/client';

const orders = injectService('Order');

// The parameter type gives the transaction client the models of the application
const order = await runTransaction(async (tx: Prisma.TransactionClient) => {
  const order = await orders.create({ customer: customerId, total });
  await tx.product.updateMany({
    where: { id: productId, stock: { gte: 1 } },
    data: { stock: { decrement: 1 } }
  });
  afterCommit(() => sendOrderEmail(order)); // runs only once committed
  return order;
});

await runTransaction('Serializable', async () => {
  // Database calls...
});
await runTransaction(
  {
    isolationLevel: 'Serializable',
    timeout: 10_000,
    maxWait: 2_000,
    retries: 3
  },
  async () => {
    // Database calls...
  }
);
```

| Option           | Default                                           | Description                                                                       |
| ---------------- | ------------------------------------------------- | --------------------------------------------------------------------------------- |
| `isolationLevel` | database default, always `Serializable` on SQLite | `ReadUncommitted`, `ReadCommitted`, `RepeatableRead`, `Serializable`, `Snapshot`. |
| `timeout`        | `DATABASE_TRANSACTION_TIMEOUT`                    | Maximum run time in milliseconds.                                                 |
| `maxWait`        | `DATABASE_TRANSACTION_MAX_WAIT`                   | Maximum wait for a connection in milliseconds.                                    |
| `retries`        | `0`                                               | Reruns the whole function after a write conflict (Prisma `P2034`).                |

- The resource events, the cache invalidation, and the removal of stored files run after the commit and are dropped on
  rollback. A file stored inside a rolled back transaction is removed. Wrap other side effects (emails, jobs) in
  `afterCommit(fn)`, which runs right away outside a transaction.
- A `runTransaction` (or `$transaction`) inside another one joins it. Asking it for another isolation level throws.
- On PostgreSQL a failed query aborts the whole transaction, so only catch the errors thrown before a write fails (i.e.
  a `RESOURCE_NOT_FOUND` or `RESOURCE_FORBIDDEN` of a service).
- A failed database operation of a resource service throws a `DatabaseError` describing it, i.e.
  `DATABASE_UNIQUE_VIOLATION` with the violated `fields` in its details. Translate the errors of a direct Prisma call
  the same way with `toDatabaseError(e, 'Model')` (see [errors.md](./errors.md#throwing-errors-in-the-application)).

---

## Schema and migrations

By convention the Prisma schema lives at `./database/schema.prisma` and migrations at `./database/migrations/`. These
paths are configurable.

**schema.prisma example:**

```prisma
datasource db {
  provider = env("DATABASE_TYPE")
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

model User {
  id    Int    @id @default(autoincrement())
  email String @unique
  name  String
}
```

Generate the Prisma schema and client after resource models change:

```bash
weaver generate
```

Check whether the models need a new migration, then create it:

```bash
weaver migration check                  # exit code 1 and the SQL when one is needed
weaver migration new <migration_name>
weaver migration new <migration_name> --create-only   # to edit its migration.sql before applying it
```

Both leave the FTS5 tables of the full-text indexes of SQLite out (as the `tables.external` of a config written beside
`prisma.config.ts` while Prisma runs), so Prisma neither drops them nor reports them as a drift. The `FULLTEXT` index of
MySQL is an index of the table Prisma compares: drop it before `weaver migration new` in development (the application
creates it again when it starts), and remove its `DROP INDEX` from a migration `weaver migration check` prints.

Run pending migrations, or print them with their SQL first:

```bash
weaver migrate --dry-run
weaver migrate
```

The options of these commands are in [cli.md](./cli.md#weaver-generate).

## SQL migrations

The SQL Prisma does not generate (an expression, trigram or partial index, a trigger, a function, a view, a check
constraint, an extension) goes into the SQL migrations of `database.sqlDirPath` (`./database/sql`), plain SQL files
`weaver migrate` applies after the Prisma migrations, once, recorded in the `SqlMigration` framework model (the
`_sql_migrations` table, in the Prisma schema only while the directory exists):

```
database/sql/
  20261201_post_search.sql               # any database
  20261201_post_search.postgresql.sql    # replaces the generic file on PostgreSQL
  20261205_post_trgm.postgresql.sql      # PostgreSQL only, skipped on the others
  functions/slugify.sql                  # repeatable: applied again whenever it changes
  views/published_posts.sql
  triggers/post_search.sql
```

```bash
weaver migration new post_trgm --sql --database postgresql   # creates database/sql/<timestamp>_post_trgm.postgresql.sql
weaver migrate --dry-run                                      # lists the pending Prisma and SQL migrations
weaver migrate                                                # Prisma migrations, SQL migrations, database setup
```

- A versioned file is `<version>_<name>[.<database>].sql`, the database one of `sqlite`, `postgresql`, `mysql` or
  `sqlserver` (any other suffix fails). For one version, the file of the current database is applied if there is
  one, else the generic file, else nothing. Files run in version order, then the repeatable files of `functions/`,
  `views/` and `triggers/` (write them with `CREATE OR REPLACE`, or `DROP ... IF EXISTS` first).
- A file runs in a transaction (except on MySQL, which commits every DDL statement), unless its first line is
  `-- appweaver:no-transaction` (`CREATE INDEX CONCURRENTLY`), without the 5 s timeout of `database.transactionTimeout`
  (a day). It is split into statements at the semicolons outside of the strings (with the backslash escapes of MySQL
  and of the `E'...'` strings of PostgreSQL), the comments, the dollar quotes of PostgreSQL and the `BEGIN ... END`
  bodies (`END IF`, `END CASE`, `END LOOP` included), and into batches at the `GO` lines on SQL Server. The
  `DELIMITER` command of the MySQL client is not supported.
- A run takes a lock of the database first (an advisory lock on PostgreSQL, `GET_LOCK` on MySQL, `sp_getapplock` on
  SQL Server), held by a transaction of its own while the files run on the other connections of the pool, so two
  `weaver migrate` started together (two instances of a deployment) apply a file once. SQLite has no such lock: run
  one migration at a time.
- A versioned file changed after it was applied fails `weaver migrate`: add a new file instead, or record the new
  checksum with `weaver migrate --fix-checksums`.
- They run after every Prisma migration, on a new database too, so a file relies on the tables as they are today,
  not as they were when it was written; the data of a schema change goes into the `migration.sql` of its Prisma
  migration (`weaver migration new <name> --create-only`). `weaver migration verify` applies the Prisma migrations,
  these files and the seeders to an empty scratch database, checking that a fresh deployment still works
  ([cli.md](./cli.md#weaver-migration-verify)).
- `weaver test setup`, `weaver test reset` and `weaver migration reset` apply them after the reset, so the tests run
  with them. They connect with the Prisma client of the build, so build before migrating, like the database setup.
  `weaver migration reset` skips them while the project has no Prisma migration, since the Prisma migrations create
  the tables they need: run `weaver migrate` after the first `weaver migration new`.
- A module ships its own in the `sql` directory of its manifest (`path.join(__dirname, 'sql')`), applied before the
  application's, recorded under the module name (`billing/20261201_plans`).
- Prisma does not know these objects: `weaver migration new` and `weaver migration check` fail when the next Prisma
  migration would drop a column or an index a SQL file creates (`CREATE INDEX`, `ADD COLUMN`), or on SQLite when it
  redefines (copies) a table holding a column, an index or a trigger of a SQL file, which the copy loses. Declare such
  an object in the model, or keep it out of the tables Prisma manages. `weaver migration new --create-only` only
  warns, so the migration can be created, then a SQL migration creating the lost objects again
  (`CREATE INDEX IF NOT EXISTS`), applied after it by `weaver migrate`; the repeatable `indexes/generated.sql` is
  applied again only once it changes.
- The generated columns of `columns/generated.sql` are the exception, since Prisma sees a column: `weaver migration
  new` records them in a Prisma migration of their own first ([resources.md](./resources.md#generated-columns)).
- `weaver generate` writes the repeatable `columns/generated.sql` and `indexes/generated.sql` from the generated
  columns and the expression indexes of the models ([resources.md](./resources.md#generated-columns)); leave them to it.
- A Docker image copies `database/sql` beside `database/migrations`.

---

## Configuration

| Key                             | Type     | Default                      | Description                                     |
| ------------------------------- | -------- | ---------------------------- | ----------------------------------------------- |
| `DATABASE_TYPE`                 | `enum`   | —                            | `sqlite`, `postgresql`, `mysql`, or `sqlserver` |
| `DATABASE_URL`                  | `string` | —                            | Connection string / DSN of the application      |
| `DATABASE_MIGRATION_URL`        | `string` | `DATABASE_URL`               | Connection string / DSN of the migrations       |
| `DATABASE_SCHEMA_PATH`          | `string` | `'./database/schema.prisma'` | Path to the Prisma schema file                  |
| `DATABASE_MIGRATIONS_DIR_PATH`  | `string` | `'./database/migrations'`    | Path to the migrations directory                |
| `DATABASE_TRANSACTION_MAX_WAIT` | `int`    | `2000`                       | Max time (ms) to wait to acquire a transaction  |
| `DATABASE_TRANSACTION_TIMEOUT`  | `int`    | `5000`                       | Max time (ms) a transaction may run             |
| `DATABASE_PROVIDER`             | `string` | `'auto'`                     | `auto`/`prisma`, or `none` for no database      |

Configure the URL in `appweaver.json`, referencing the password of the gitignored `.env` (`DB_PASSWORD=myapp`), a
`DB_HOST` a docker-compose container sets to the database service name, and a `DB_NAME` and `DB_USER` to rename the
database or change its user. The type is resolved from the URL scheme when not set:

```json
{
  "config": {
    "database": {
      "url": "postgresql://${DB_USER:-myapp}:${DB_PASSWORD}@${DB_HOST:-localhost}:5432/${DB_NAME:-myapp}"
    }
  }
}
```

The test database URL goes to the `environments.test` section of `appweaver.json` (i.e. the `${DB_NAME:-myapp}-test`
database of the same server).

PostgreSQL uses the `public` schema unless the URL selects another one with `?schema=` (i.e.
`...:5432/myapp?schema=webshop`). Prisma Migrate creates the schema and its tables there, and the framework passes it on
to the PostgreSQL adapter, so the queries use it as well. Existing tables are not moved from `public`. Prefer a name
without hyphens (`my_app`), which raw SQL would otherwise have to double-quote.

### Separate migration and application users

The application connects with `database.url`, the migrations with `database.migrationUrl` (`database.url` when not
set). The application user then only reads and writes the rows, while the migrations run as the owner of the tables,
or through a direct connection beside a pooler. Both URLs must point to the same database, so set both in an
environment that changes it.

```json
{
  "config": {
    "database": {
      "url": "postgresql://${DB_USER:-myapp}:${DB_PASSWORD}@${DB_HOST:-localhost}:5432/${DB_NAME:-myapp}",
      "migrationUrl": "postgresql://${DB_MIGRATION_USER:-myapp-owner}:${DB_MIGRATION_PASSWORD}@${DB_HOST:-localhost}:5432/${DB_NAME:-myapp}"
    }
  }
}
```

- `prisma.config.ts` sets `url: migrationUrl()` (of `@appweaver/data/config`); a project created before it has
  `databaseConfig.URL` there, which ignores the migration URL.
- `weaver migrate` also sets up the TimescaleDB hypertables, the PostGIS geometry triggers and the full-text indexes
  (on every database), which need the owner.
  Build first, since it reads the built models. A start finding them out of date asks to run `weaver migrate`.
- The owner keeps the right to create databases in development, for the shadow database of `weaver migration new`.

The application user, granted by the owner:

```sql
-- PostgreSQL
CREATE ROLE "myapp" LOGIN PASSWORD '...';
GRANT CONNECT ON DATABASE "myapp" TO "myapp";
GRANT USAGE ON SCHEMA public TO "myapp";
ALTER DEFAULT PRIVILEGES FOR ROLE "myapp-owner" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "myapp";
ALTER DEFAULT PRIVILEGES FOR ROLE "myapp-owner" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "myapp";

-- MySQL / MariaDB
CREATE USER 'myapp'@'%' IDENTIFIED BY '...';
GRANT SELECT, INSERT, UPDATE, DELETE ON `myapp`.* TO 'myapp'@'%';

-- SQL Server
CREATE LOGIN [myapp] WITH PASSWORD = '...';
CREATE USER [myapp] FOR LOGIN [myapp];
ALTER ROLE db_datareader ADD MEMBER [myapp];
ALTER ROLE db_datawriter ADD MEMBER [myapp];
```

See `samples/vehicle-tracking-api` and its `database/postgres-init.sh`.
SQLite has no users, so it needs neither URL.

---

## SQLite in production

SQLite (`better-sqlite3`, or `libsql` on Bun) suits one instance with a moderate load. Its driver runs every statement
synchronously on the event loop, so measured on `cms-api` at 100k posts:

- **One slow query stalls every request**: the throughput does not grow with the connections, and a text search
  (`contains` on three columns, ~150 ms) or an exact count holds every other request behind it.
- **`server.requestTimeout` answers the client, not the database**: the query runs to its end. Keep the queries
  bounded instead: `totalCount` stays off unless a page needs it (the count stops at `resource.countLimit`, along the
  index of the sort), the cursor instead of deep offset pages (`resource.maxOffset`), `from`/`to` on `aggregate`.
- **Index what the policies filter and sort on**: the `readRestrictions` of a public listing run on every request; an
  index on `(status, createdAt, id)` took the anonymous listing of `cms-api` from 7 to 296 requests a second.
- **One instance**: the database is a file of the instance; for several instances, heavy writes, or a text search over
  large tables, use PostgreSQL, MySQL or SQL Server.

## Real-world example

```ts
import { inject } from '@appweaver/core';
import db from '@db/client';

export class UserRepository {
  async findById(id: number) {
    return db.user.findUnique({ where: { id } });
  }

  async create(data: { email: string; name: string }) {
    return db.user.create({ data });
  }

  async runInTransaction<T>(fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
    return db.$transaction(fn);
  }
}
```
