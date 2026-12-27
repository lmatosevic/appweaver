import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configOverrides, DatabaseType, ErrorCode } from '@appweaver/common';
import { resetContext } from '@appweaver/testing';
import { PrismaDatabase } from '../../database/prisma-database';
import {
  applySqlMigrations,
  collectSqlMigrations,
  droppedSqlObjects,
  planSqlMigrations,
  sqlCreatedObjects,
  SqlMigrationClient
} from '../../sql-migration/sql-migrations';
import { rawClientDir } from '../support/raw-client';

let root: string;

const write = (file: string, content: string) => {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
};

/** A client recording the statements and the migrations in memory. */
function createClient(failing?: string) {
  const executed: string[] = [];
  const rows = new Map<string, any>();
  const client: SqlMigrationClient & {
    executed: string[];
    rows: typeof rows;
    transactions: unknown[];
  } = {
    executed,
    rows,
    transactions: [],
    $executeRawUnsafe: async (sql: string) => {
      if (failing && sql.includes(failing)) {
        throw new Error('syntax error');
      }
      executed.push(sql);
      return 0;
    },
    $queryRawUnsafe: async (sql: string) => {
      executed.push(sql);
      return [{ locked: 1 }];
    },
    $transaction: async (fn, options) => {
      client.transactions.push(options);
      return fn(client);
    },
    sqlMigration: {
      findMany: async () =>
        [...rows.values()].map(({ name, checksum }) => ({ name, checksum })),
      upsert: async ({ where, create, update }: any) => {
        rows.set(where.name, {
          ...(rows.get(where.name) ?? create),
          ...update
        });
      }
    }
  };
  return client;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sql-migrations-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('collectSqlMigrations', () => {
  test('takes the variant of the database, else the generic file, in version order', () => {
    write('20261205_trgm.postgresql.sql', 'CREATE EXTENSION pg_trgm;');
    write('20261201_search.sql', 'SELECT 1;');
    write('20261201_search.sqlite.sql', 'SELECT 2;');
    write('9_first.sql', 'SELECT 0;');
    write('views/published.sql', 'CREATE VIEW v AS SELECT 1;');
    write('functions/f.sql', '-- appweaver:no-transaction\nSELECT 3;');
    write('notes.txt', 'ignored');

    const sqlite = collectSqlMigrations([{ dir: root }], DatabaseType.Sqlite);
    expect(sqlite.map((file) => [file.name, file.sql])).toEqual([
      ['9_first', 'SELECT 0;'],
      ['20261201_search', 'SELECT 2;'],
      ['functions/f', '-- appweaver:no-transaction\nSELECT 3;'],
      ['views/published', 'CREATE VIEW v AS SELECT 1;']
    ]);
    expect(sqlite[2]).toMatchObject({ repeatable: true, noTransaction: true });
    expect(sqlite[0]).toMatchObject({
      repeatable: false,
      noTransaction: false
    });
    expect(sqlite[0].checksum).toHaveLength(64);

    const postgres = collectSqlMigrations(
      [{ dir: root, module: 'billing' }, { dir: path.join(root, 'missing') }],
      DatabaseType.PostgreSQL
    );
    expect(postgres.map((file) => file.name)).toEqual([
      'billing/9_first',
      'billing/20261201_search',
      'billing/20261205_trgm',
      'billing/functions/f',
      'billing/views/published'
    ]);
  });

  test.each([
    ['20261201_x.oracle.sql', "has the suffix 'oracle'"],
    ['search.sql', 'is not named <version>_<name>']
  ])('rejects %s', (file, message) => {
    write(file, 'SELECT 1;');
    expect(() =>
      collectSqlMigrations([{ dir: root }], DatabaseType.Sqlite)
    ).toThrow(
      expect.objectContaining({
        code: ErrorCode.ConfigurationInvalid,
        message: expect.stringContaining(message)
      })
    );
  });
});

describe('planSqlMigrations', () => {
  test('applies the new and the changed repeatable files, refusing a changed versioned one', () => {
    write('1_a.sql', 'SELECT 1;');
    write('2_b.sql', 'SELECT 2;');
    write('views/v.sql', 'SELECT 3;');
    const files = collectSqlMigrations([{ dir: root }], DatabaseType.Sqlite);

    const plan = planSqlMigrations(files, [
      { name: '1_a', checksum: files[0].checksum },
      { name: '2_b', checksum: 'old' },
      { name: 'views/v', checksum: 'old' }
    ]);
    expect(plan.pending.map((file) => file.name)).toEqual(['views/v']);
    expect(plan.changed.map((file) => file.name)).toEqual(['2_b']);
  });
});

describe('applySqlMigrations', () => {
  test('applies the pending files once, statement by statement', async () => {
    write('1_a.sql', 'CREATE TABLE a (x INT); INSERT INTO a VALUES (1);');
    write('views/v.sql', 'CREATE VIEW v AS SELECT x FROM a;');
    const client = createClient();

    const first = await applySqlMigrations(
      client,
      [{ dir: root }],
      DatabaseType.Sqlite
    );
    expect(first.applied.map((file) => file.name)).toEqual(['1_a', 'views/v']);
    expect(client.executed).toEqual([
      'CREATE TABLE a (x INT)',
      'INSERT INTO a VALUES (1)',
      'CREATE VIEW v AS SELECT x FROM a'
    ]);
    expect(client.rows.get('1_a')).toMatchObject({
      checksum: first.applied[0].checksum,
      appliedAt: expect.any(Date),
      duration: expect.any(Number)
    });

    const again = await applySqlMigrations(
      client,
      [{ dir: root }],
      DatabaseType.MySQL
    );
    expect(again.applied).toEqual([]);
  });

  test('lists the pending files on a dry run, every one on a database without the table', async () => {
    write('1_a.sql', 'SELECT 1;');
    const client = createClient();
    client.sqlMigration.findMany = async () => {
      throw new Error('no such table');
    };

    const result = await applySqlMigrations(
      client,
      [{ dir: root }],
      DatabaseType.Sqlite,
      { dryRun: true }
    );

    expect(result.applied.map((file) => file.name)).toEqual(['1_a']);
    expect(client.executed).toEqual([]);
    await expect(
      applySqlMigrations(client, [{ dir: root }], DatabaseType.Sqlite)
    ).rejects.toThrow('no such table');
  });

  test('refuses a changed versioned file unless its checksum is fixed', async () => {
    write('1_a.sql', 'SELECT 1;');
    const client = createClient();
    await applySqlMigrations(client, [{ dir: root }], DatabaseType.Sqlite);
    write('1_a.sql', 'SELECT 2;');

    await expect(
      applySqlMigrations(client, [{ dir: root }], DatabaseType.Sqlite)
    ).rejects.toThrow('1_a changed after they were applied');

    const fixed = await applySqlMigrations(
      client,
      [{ dir: root }],
      DatabaseType.Sqlite,
      { fixChecksums: true }
    );
    expect(fixed.fixed.map((file) => file.name)).toEqual(['1_a']);
    expect(client.executed).toEqual(['SELECT 1']);
  });

  test('names the failing file', async () => {
    write('1_a.sql', 'SELEC 1;');

    await expect(
      applySqlMigrations(
        createClient('SELEC 1'),
        [{ dir: root }],
        DatabaseType.PostgreSQL
      )
    ).rejects.toThrow('The SQL migration 1_a failed: syntax error');
  });

  test('applies the files holding the lock of the database, in transactions without the default timeout', async () => {
    write('1_a.sql', 'SELECT 1;');
    const client = createClient();

    await applySqlMigrations(client, [{ dir: root }], DatabaseType.PostgreSQL);

    expect(client.executed).toEqual([
      expect.stringContaining('pg_advisory_xact_lock'),
      'SELECT 1'
    ]);
    expect(client.transactions).toEqual([
      { maxWait: 60_000, timeout: 86_400_000 },
      { maxWait: 60_000, timeout: 86_400_000 }
    ]);
  });

  test('releases the lock of MySQL, and fails when it is not granted', async () => {
    write('1_a.sql', 'SELECT 1;');
    const client = createClient();

    await applySqlMigrations(client, [{ dir: root }], DatabaseType.MySQL);
    expect(client.executed).toEqual([
      expect.stringContaining('GET_LOCK'),
      'SELECT 1',
      expect.stringContaining('RELEASE_LOCK')
    ]);

    client.$queryRawUnsafe = async () => [{ locked: 0 }];
    write('2_b.sql', 'SELECT 2;');
    await expect(
      applySqlMigrations(client, [{ dir: root }], DatabaseType.MySQL)
    ).rejects.toThrow('The lock of the SQL migrations was not granted');
  });

  test('does nothing without a file', async () => {
    expect(
      await applySqlMigrations(createClient(), [], DatabaseType.Sqlite)
    ).toEqual({ applied: [], fixed: [] });
  });
});

describe('sqlCreatedObjects and droppedSqlObjects', () => {
  test('tells the columns and the indexes of the SQL migrations a Prisma script drops', () => {
    write(
      '1_a.sql',
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "post_title_trgm" ON "Post" USING gin (title gin_trgm_ops);
       CREATE UNIQUE INDEX \`email_lower\` ON users ((lower(email)));
       ALTER TABLE "Post" ADD COLUMN "search" tsvector;
       ALTER TABLE "Post" ADD CONSTRAINT c CHECK (x > 0);`
    );
    const created = sqlCreatedObjects(
      collectSqlMigrations([{ dir: root }], DatabaseType.PostgreSQL)
    );
    expect(created).toEqual({
      columns: ['search'],
      indexes: ['post_title_trgm', 'email_lower'],
      tables: {
        'index post_title_trgm': 'Post',
        'index email_lower': 'users',
        'column search': 'Post'
      }
    });

    expect(
      droppedSqlObjects(
        'ALTER TABLE "Post" DROP COLUMN "search";\nDROP INDEX "public"."post_title_trgm";',
        created
      )
    ).toEqual(['column search', 'index post_title_trgm']);
    expect(
      droppedSqlObjects('ALTER TABLE "Post" ADD COLUMN "x" TEXT;', created)
    ).toEqual([]);
  });

  test('tells the objects of the SQL migrations a redefinition of their table drops on SQLite', () => {
    write(
      '1_a.sql',
      `CREATE INDEX IF NOT EXISTS "Post_lower_title_idx" ON "Post" (lower("title"));
       CREATE INDEX "Tag_name_idx" ON Tag (name);
       CREATE TRIGGER "post_touch" AFTER UPDATE OF "title" ON "Post" BEGIN SELECT 1; END;`
    );
    const created = sqlCreatedObjects(
      collectSqlMigrations([{ dir: root }], DatabaseType.Sqlite)
    );
    // The script of prisma migrate diff adding a required column to Post
    const redefine = `-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Post" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "title" TEXT NOT NULL, "slug" TEXT NOT NULL);
INSERT INTO "new_Post" ("id", "title") SELECT "id", "title" FROM "Post";
DROP TABLE "Post";
ALTER TABLE "new_Post" RENAME TO "Post";
CREATE UNIQUE INDEX "Post_slug_key" ON "Post"("slug");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;`;

    expect(droppedSqlObjects(redefine, created)).toEqual([
      'index Post_lower_title_idx of the redefined table Post',
      'trigger post_touch of the redefined table Post'
    ]);
    expect(
      droppedSqlObjects('ALTER TABLE "Post" ADD COLUMN "slug" TEXT;', created)
    ).toEqual([]);
  });
});

const SLEEPS: Record<string, string> = {
  [DatabaseType.PostgreSQL]: 'SELECT pg_sleep(0.5);',
  [DatabaseType.MySQL]: 'DO SLEEP(0.5);',
  [DatabaseType.SQLServer]: "WAITFOR DELAY '00:00:00.500';"
};

/**
 * Runs two `applySqlMigrations` at once on a database, when its URL is set (`SQL_MIGRATION_TEST_POSTGRES_URL`,
 * `SQL_MIGRATION_TEST_MYSQL_URL`, `SQL_MIGRATION_TEST_SQLSERVER_URL`), the migrations recorded in a table of the test.
 */
function testConcurrentRuns(type: DatabaseType, url: string | undefined): void {
  (url ? describe : describe.skip)(`applySqlMigrations on ${type}`, () => {
    const dir = path.join(
      process.cwd(),
      'temp',
      `sql-migrations-${process.pid}`
    );
    const quote =
      type === DatabaseType.MySQL
        ? (name: string) => `\`${name}\``
        : type === DatabaseType.SQLServer
          ? (name: string) => `[${name}]`
          : (name: string) => `"${name}"`;
    const records = quote(`SqlMigrationRun${process.pid}`);
    const created = quote(`SqlMigrationTable${process.pid}`);
    let db: PrismaDatabase;

    /** A migration client over the raw queries of a Prisma client or transaction. */
    const migrationClient = (prisma: any): SqlMigrationClient => ({
      $executeRawUnsafe: (sql) => prisma.$executeRawUnsafe(sql),
      $queryRawUnsafe: (sql) => prisma.$queryRawUnsafe(sql),
      $transaction: (fn, options) =>
        prisma.$transaction((tx: any) => fn(migrationClient(tx)), options),
      sqlMigration: {
        findMany: () =>
          prisma.$queryRawUnsafe(`SELECT name, checksum FROM ${records}`),
        upsert: async ({ create }: any) => {
          await prisma.$executeRawUnsafe(
            `INSERT INTO ${records} (name, checksum) VALUES ('${create.name}', '${create.checksum}')`
          );
        }
      }
    });

    beforeAll(async () => {
      configOverrides.DATABASE_TYPE = type;
      configOverrides.DATABASE_URL = url!;
      configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH = path.relative(
        process.cwd(),
        rawClientDir(dir, type)
      );
      resetContext();
      db = new PrismaDatabase();
      for (const table of [records, created]) {
        await db
          .client<any>()
          .$executeRawUnsafe(`DROP TABLE IF EXISTS ${table}`);
      }
      await db
        .client<any>()
        .$executeRawUnsafe(
          `CREATE TABLE ${records} (name VARCHAR(255) PRIMARY KEY, checksum VARCHAR(64))`
        );
    }, 120_000);

    afterAll(async () => {
      for (const table of [records, created]) {
        await db
          .client<any>()
          .$executeRawUnsafe(`DROP TABLE IF EXISTS ${table}`);
      }
      await db.disconnect();
      delete configOverrides.DATABASE_TYPE;
      delete configOverrides.DATABASE_URL;
      delete configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH;
      resetContext();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    test('applies a file once when two runs start together', async () => {
      write(
        `1_a.${type}.sql`,
        `${SLEEPS[type]}\nCREATE TABLE ${created} (x INT);`
      );
      const client = migrationClient(db.client<any>());

      const runs = await Promise.all([
        applySqlMigrations(client, [{ dir: root }], type),
        applySqlMigrations(client, [{ dir: root }], type)
      ]);

      expect(runs.map((run) => run.applied.length).sort()).toEqual([0, 1]);
    }, 60_000);

    test('keeps the files applied before a failing one', async () => {
      write(`2_kept.${type}.sql`, `CREATE INDEX kept ON ${created} (x);`);
      write(`3_fails.${type}.sql`, 'SELECT * FROM missing_table;');
      const client = migrationClient(db.client<any>());

      await expect(
        applySqlMigrations(client, [{ dir: root }], type)
      ).rejects.toThrow('3_fails');

      const names = (await client.sqlMigration.findMany()).map(
        ({ name }) => name
      );
      expect(names).toContain('2_kept');
      expect(names).not.toContain('3_fails');
    });

    if (type === DatabaseType.PostgreSQL) {
      test('runs a file outside of any transaction', async () => {
        write(
          `4_index.${type}.sql`,
          `-- appweaver:no-transaction\nCREATE INDEX CONCURRENTLY beside ON ${created} (x);`
        );

        const { applied } = await applySqlMigrations(
          migrationClient(db.client<any>()),
          [{ dir: root }],
          type
        );

        expect(applied.map(({ name }) => name)).toEqual(['4_index']);
      });
    }
  });
}

testConcurrentRuns(
  DatabaseType.PostgreSQL,
  process.env.SQL_MIGRATION_TEST_POSTGRES_URL
);
testConcurrentRuns(
  DatabaseType.MySQL,
  process.env.SQL_MIGRATION_TEST_MYSQL_URL
);
testConcurrentRuns(
  DatabaseType.SQLServer,
  process.env.SQL_MIGRATION_TEST_SQLSERVER_URL
);
