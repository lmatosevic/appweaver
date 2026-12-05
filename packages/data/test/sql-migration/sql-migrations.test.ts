import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseType, ErrorCode } from '@appweaver/common';
import {
  applySqlMigrations,
  collectSqlMigrations,
  droppedSqlObjects,
  planSqlMigrations,
  sqlCreatedObjects,
  SqlMigrationClient
} from '../../sql-migration/sql-migrations';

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
  const client: SqlMigrationClient & { executed: string[]; rows: typeof rows } =
    {
      executed,
      rows,
      $executeRawUnsafe: async (sql: string) => {
        if (failing && sql.includes(failing)) {
          throw new Error('syntax error');
        }
        executed.push(sql);
        return 0;
      },
      $transaction: async (fn) => fn(client),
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
        createClient('SELEC'),
        [{ dir: root }],
        DatabaseType.PostgreSQL
      )
    ).rejects.toThrow('The SQL migration 1_a failed: syntax error');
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
      indexes: ['post_title_trgm', 'email_lower']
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
});
